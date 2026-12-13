//! 결과 보고서 (S1): 팀에게 맡긴 일이 끝났을 때 "무엇을 했는지 · 바뀐 파일 · 사장이 확인할 것"을 한 장으로.
//!
//! PM의 report 결정(한 일·확인할 것)은 메시지 payload에 있고, 여기서는 로컬에서 계산하는 부분만 맡는다.
//! - 보고 대상 작업: 목표의 가장 최근 계획(plan_run_id)에 속한 작업들
//! - 작업별 바뀐 파일: 격리 작업이면 git 기준, 아니면 도구 기록 기준
//! - 파일 미리보기: 격리 작업은 작업 스냅샷 커밋에서, 아니면 프로젝트 폴더에서 읽는다 (모델 호출 없음)

use std::path::{Component, Path, PathBuf};

use rusqlite::Connection;
use serde::Serialize;

use crate::agent;
use crate::error::{AppError, AppResult};
use crate::git::{self, FileChange};
use crate::project;
use crate::task::{self, Task};
use crate::workspace;

/// 미리보기 최대 크기 (UI 표시용)
const PREVIEW_MAX_BYTES: usize = 200_000;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReportTask {
    pub task_id: i64,
    pub title: String,
    pub agent_name: String,
    /// 마지막 실행 상태 (succeeded, failed …)
    pub status: Option<String>,
    /// none | merged | discarded
    pub integration: String,
    /// 따로 작업했는지 (적용 전 확인 필요)
    pub isolated: bool,
    pub files: Vec<FileChange>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FilePreview {
    pub path: String,
    pub content: String,
    pub truncated: bool,
}

/// 보고 대상 작업: 목표의 하위 작업 중 가장 최근 계획에 속한 것. 계획 정보가 없으면 마지막 하위 작업.
pub fn latest_plan_task_ids(conn: &Connection, goal_id: i64) -> AppResult<Vec<i64>> {
    let children = task::list_children(conn, goal_id)?;
    let latest_plan = children.iter().filter_map(|t| t.plan_run_id).max();
    let ids: Vec<i64> = match latest_plan {
        Some(p) => children
            .iter()
            .filter(|t| t.plan_run_id == Some(p))
            .map(|t| t.id)
            .collect(),
        None => children.iter().map(|t| t.id).max().into_iter().collect(),
    };
    Ok(ids)
}

fn project_root(conn: &Connection, t: &Task) -> AppResult<PathBuf> {
    let p = project::get(conn, t.project_id)?
        .ok_or_else(|| AppError::NotFound(format!("프로젝트 #{}", t.project_id)))?;
    Ok(PathBuf::from(p.path))
}

/// 도구 기록의 경로(절대 또는 상대)를 프로젝트 기준 상대 경로로
fn relative_to(root: &Path, p: &str) -> String {
    Path::new(p)
        .strip_prefix(root)
        .map(|r| r.to_string_lossy().into_owned())
        .unwrap_or_else(|_| p.to_string())
}

fn task_files(conn: &Connection, t: &Task) -> AppResult<(bool, Vec<FileChange>)> {
    let root = project_root(conn, t)?;
    let isolated = t.isolation == task::ISOLATION_WORKTREE;
    if let Some(ws) = workspace::get(conn, t.id)? {
        let files = match &ws.head_commit {
            // 작업 공간을 정리했어도 커밋은 저장소에 남아 있다 (병합됐거나 아직 gc 전)
            Some(head) => git::changed_files(&root, &ws.base_commit, head).unwrap_or_default(),
            None => vec![],
        };
        return Ok((isolated, files));
    }
    let mut files = Vec::new();
    for run in task::list_runs(conn, t.id)? {
        for p in task::changed_files(conn, run.id)? {
            let path = relative_to(&root, &p);
            if !files.iter().any(|f: &FileChange| f.path == path) {
                files.push(FileChange {
                    path,
                    status: "M".into(),
                    additions: None,
                    deletions: None,
                });
            }
        }
    }
    Ok((isolated, files))
}

pub fn tasks(conn: &Connection, task_ids: &[i64]) -> AppResult<Vec<ReportTask>> {
    task_ids
        .iter()
        .map(|&id| {
            let t = task::get_task(conn, id)?;
            let agent_name = agent::get(conn, t.agent_id)
                .map(|a| a.name)
                .unwrap_or_default();
            let status = task::latest_run(conn, id)?.map(|r| r.status.as_str().to_string());
            let (isolated, files) = task_files(conn, &t)?;
            Ok(ReportTask {
                task_id: id,
                title: t.title.clone(),
                agent_name,
                status,
                integration: t.integration.clone(),
                isolated,
                files,
            })
        })
        .collect()
}

/// 프로젝트 기준 상대 경로만 허용 (절대 경로·상위 폴더 이동 금지)
fn safe_relative(path: &str) -> AppResult<&Path> {
    let p = Path::new(path);
    let ok = !path.is_empty()
        && p.components()
            .all(|c| matches!(c, Component::Normal(_) | Component::CurDir));
    if ok {
        Ok(p)
    } else {
        Err(AppError::InvalidInput(format!(
            "열 수 없는 경로입니다: {path}"
        )))
    }
}

fn to_preview(path: &str, bytes: &[u8]) -> AppResult<FilePreview> {
    if bytes.contains(&0) {
        return Err(AppError::InvalidInput(
            "미리볼 수 없는 파일 형식입니다".into(),
        ));
    }
    let truncated = bytes.len() > PREVIEW_MAX_BYTES;
    let mut end = bytes.len().min(PREVIEW_MAX_BYTES);
    // 글자 중간에서 자르지 않는다
    while end > 0 && end < bytes.len() && (bytes[end] & 0xC0) == 0x80 {
        end -= 1;
    }
    Ok(FilePreview {
        path: path.to_string(),
        content: String::from_utf8_lossy(&bytes[..end]).into_owned(),
        truncated,
    })
}

/// 작업 결과 파일 내용. 따로 작업한 경우 작업 결과(스냅샷 커밋) 기준이라 적용 전에도 볼 수 있다.
pub fn read_file(conn: &Connection, task_id: i64, path: &str) -> AppResult<FilePreview> {
    let rel = safe_relative(path)?;
    let t = task::get_task(conn, task_id)?;
    let root = project_root(conn, &t)?;
    if let Some(ws) = workspace::get(conn, task_id)?
        && let Some(head) = &ws.head_commit
    {
        let spec = format!("{head}:{}", rel.to_string_lossy());
        let out = git::exec(&root, &["show", &spec])?;
        if out.code != 0 {
            return Err(AppError::InvalidInput(
                "이 파일은 지워졌거나 더 이상 볼 수 없습니다".into(),
            ));
        }
        return to_preview(path, out.stdout.as_bytes());
    }
    let full = root.join(rel);
    let bytes = std::fs::read(&full)
        .map_err(|_| AppError::InvalidInput("파일을 찾을 수 없습니다".into()))?;
    to_preview(path, &bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 상위_폴더나_절대_경로는_막는다() {
        assert!(safe_relative("docs/a.md").is_ok());
        assert!(safe_relative("./a.md").is_ok());
        assert!(safe_relative("../a.md").is_err());
        assert!(safe_relative("docs/../../a.md").is_err());
        assert!(safe_relative("/etc/passwd").is_err());
        assert!(safe_relative("").is_err());
    }

    #[test]
    fn 미리보기는_바이너리를_거절하고_글자_경계에서_자른다() {
        assert!(to_preview("a.bin", b"ab\0cd").is_err());
        let text = "가".repeat(PREVIEW_MAX_BYTES); // 3바이트 글자
        let p = to_preview("a.md", text.as_bytes()).unwrap();
        assert!(p.truncated);
        assert!(!p.content.contains('\u{FFFD}'));
        assert!(p.content.len() <= PREVIEW_MAX_BYTES);
    }

    #[test]
    fn 프로젝트_경로를_상대_경로로() {
        let root = Path::new("/u/proj");
        assert_eq!(relative_to(root, "/u/proj/docs/a.md"), "docs/a.md");
        assert_eq!(relative_to(root, "docs/a.md"), "docs/a.md");
    }
}
