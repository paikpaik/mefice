use std::path::{Path, PathBuf};

use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::Serialize;

use crate::db::now_ms;
use crate::error::{AppError, AppResult};
use crate::sysproc::{resolve_binary, run_capture};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub id: i64,
    pub path: String,
    pub name: String,
    pub instructions: String,
    pub created_at: i64,
    pub updated_at: i64,
    pub last_opened_at: i64,
}

impl Project {
    fn from_row(r: &Row) -> rusqlite::Result<Self> {
        Ok(Self {
            id: r.get("id")?,
            path: r.get("path")?,
            name: r.get("name")?,
            instructions: r.get("instructions")?,
            created_at: r.get("created_at")?,
            updated_at: r.get("updated_at")?,
            last_opened_at: r.get("last_opened_at")?,
        })
    }
}

/// 프로젝트 전환 메뉴용 요약 (다른 프로젝트에서 일어나는 일을 놓치지 않게)
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSummary {
    pub id: i64,
    pub name: String,
    pub path: String,
    pub exists: bool,
    pub last_opened_at: i64,
    pub current: bool,
    /// 사장이 답해야 하는 요청
    pub pending: i64,
    /// 진행 중인 일 (대화 제외)
    pub running: i64,
    /// 따로 작업이 끝나 적용을 기다리는 일
    pub awaiting_apply: i64,
}

/// 목록에서 빼지 않은 프로젝트 (최근에 연 순서)
pub fn list_summaries(conn: &Connection, current: Option<i64>) -> AppResult<Vec<ProjectSummary>> {
    let rows: Vec<(i64, String, String, i64)> = conn
        .prepare(
            "SELECT id, name, path, last_opened_at FROM projects
             WHERE hidden_at IS NULL ORDER BY last_opened_at DESC",
        )?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?
        .collect::<Result<_, _>>()?;
    rows.into_iter()
        .map(|(id, name, path, last_opened_at)| {
            let pending = conn.query_row(
                "SELECT COUNT(*) FROM approvals ap JOIN runs r ON r.id = ap.run_id
                 JOIN tasks t ON t.id = r.task_id
                 WHERE ap.status = 'pending' AND t.project_id = ?1",
                [id],
                |r| r.get(0),
            )?;
            let running = conn.query_row(
                "SELECT COUNT(DISTINCT r.task_id) FROM runs r JOIN tasks t ON t.id = r.task_id
                 WHERE t.project_id = ?1 AND t.mode != 'chat'
                   AND r.status IN ('queued', 'running', 'waiting_for_approval', 'waiting_for_input')",
                [id],
                |r| r.get(0),
            )?;
            Ok(ProjectSummary {
                exists: Path::new(&path).is_dir(),
                id,
                name,
                path,
                last_opened_at,
                current: current == Some(id),
                pending,
                running,
                awaiting_apply: crate::office::awaiting_apply(conn, id)?,
            })
        })
        .collect()
}

/// 저장된 프로젝트로 전환할 때: 마지막으로 연 시각을 갱신하고 숨김을 푼다
pub fn touch(conn: &Connection, id: i64) -> AppResult<Project> {
    conn.execute(
        "UPDATE projects SET last_opened_at = ?1, hidden_at = NULL WHERE id = ?2",
        params![now_ms(), id],
    )?;
    get(conn, id)?.ok_or_else(|| AppError::NotFound(format!("프로젝트 #{id}")))
}

pub fn rename(conn: &Connection, id: i64, name: &str) -> AppResult<Project> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 60 {
        return Err(AppError::InvalidInput("이름은 1~60자로 적어 주세요".into()));
    }
    conn.execute(
        "UPDATE projects SET name = ?1, updated_at = ?2 WHERE id = ?3",
        params![name, now_ms(), id],
    )?;
    get(conn, id)?.ok_or_else(|| AppError::NotFound(format!("프로젝트 #{id}")))
}

/// 목록에서 뺀다 (기록은 남는다). 숨긴 프로젝트의 반복 업무는 돌지 않는다.
pub fn hide(conn: &Connection, id: i64) -> AppResult<()> {
    conn.execute(
        "UPDATE projects SET hidden_at = ?1 WHERE id = ?2",
        params![now_ms(), id],
    )?;
    Ok(())
}

/// 프로젝트 폴더의 Git 상태. 저장하지 않고 열 때마다 새로 읽는다 (읽기 전용 명령만 사용).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitInfo {
    pub is_repo: bool,
    pub root: Option<String>,
    pub branch: Option<String>,
    pub head: Option<String>,
    /// 커밋되지 않은 변경(추적·미추적 포함) 파일 수. 사용자 기존 작업 보존 경고에 사용.
    pub dirty_files: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectView {
    #[serde(flatten)]
    pub project: Project,
    pub exists: bool,
    pub git: GitInfo,
}

const SELECT_COLS: &str = "id, path, name, instructions, created_at, updated_at, last_opened_at";

/// 경로를 정규화하고 유효한 디렉토리인지 확인한다.
pub fn normalize_path(raw: &str) -> AppResult<PathBuf> {
    let p = PathBuf::from(raw.trim());
    if !p.is_absolute() {
        return Err(AppError::InvalidInput("절대 경로가 필요합니다".into()));
    }
    let canon = p
        .canonicalize()
        .map_err(|_| AppError::InvalidInput(format!("폴더를 찾을 수 없습니다: {raw}")))?;
    if !canon.is_dir() {
        return Err(AppError::InvalidInput(format!("폴더가 아닙니다: {raw}")));
    }
    Ok(canon)
}

/// 폴더를 프로젝트로 등록(이미 있으면 last_opened_at만 갱신)하고 반환한다.
pub fn upsert(conn: &Connection, path: &Path) -> AppResult<Project> {
    let path_str = path.to_string_lossy().to_string();
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| path_str.clone());
    let now = now_ms();
    conn.execute(
        "INSERT INTO projects (path, name, instructions, created_at, updated_at, last_opened_at)
         VALUES (?1, ?2, '', ?3, ?3, ?3)
         ON CONFLICT(path) DO UPDATE SET last_opened_at = excluded.last_opened_at, hidden_at = NULL",
        params![path_str, name, now],
    )?;
    conn.query_row(
        &format!("SELECT {SELECT_COLS} FROM projects WHERE path = ?1"),
        [&path_str],
        Project::from_row,
    )
    .map_err(Into::into)
}

pub fn get(conn: &Connection, id: i64) -> AppResult<Option<Project>> {
    Ok(conn
        .query_row(
            &format!("SELECT {SELECT_COLS} FROM projects WHERE id = ?1"),
            [id],
            Project::from_row,
        )
        .optional()?)
}

pub fn update_instructions(conn: &Connection, id: i64, instructions: &str) -> AppResult<Project> {
    let changed = conn.execute(
        "UPDATE projects SET instructions = ?1, updated_at = ?2 WHERE id = ?3",
        params![instructions, now_ms(), id],
    )?;
    if changed == 0 {
        return Err(AppError::NotFound(format!("프로젝트 #{id}")));
    }
    get(conn, id)?.ok_or_else(|| AppError::NotFound(format!("프로젝트 #{id}")))
}

pub fn inspect_git(path: &Path) -> GitInfo {
    let not_repo = GitInfo {
        is_repo: false,
        root: None,
        branch: None,
        head: None,
        dirty_files: 0,
    };
    let Some(git) = resolve_binary("git") else {
        return not_repo;
    };

    let inside = run_capture(&git, &["rev-parse", "--is-inside-work-tree"], Some(path));
    if inside.as_deref() != Some("true") {
        return not_repo;
    }
    let root = run_capture(&git, &["rev-parse", "--show-toplevel"], Some(path));
    let branch =
        run_capture(&git, &["branch", "--show-current"], Some(path)).filter(|b| !b.is_empty());
    // 커밋이 없는 새 저장소면 실패하므로 Option 그대로 둔다.
    let head = run_capture(&git, &["rev-parse", "--short", "HEAD"], Some(path));
    let dirty_files = run_capture(&git, &["status", "--porcelain"], Some(path))
        .map(|s| s.lines().filter(|l| !l.is_empty()).count())
        .unwrap_or(0);

    GitInfo {
        is_repo: true,
        root,
        branch,
        head,
        dirty_files,
    }
}

pub fn to_view(project: Project) -> ProjectView {
    let p = PathBuf::from(&project.path);
    let exists = p.is_dir();
    let git = if exists {
        inspect_git(&p)
    } else {
        GitInfo {
            is_repo: false,
            root: None,
            branch: None,
            head: None,
            dirty_files: 0,
        }
    };
    ProjectView {
        project,
        exists,
        git,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Db;

    #[test]
    fn 프로젝트_등록_중복없이_갱신() {
        let db = Db::open_in_memory().unwrap();
        let conn = db.conn().unwrap();
        let dir = tempfile::tempdir().unwrap();
        let path = normalize_path(dir.path().to_str().unwrap()).unwrap();

        let a = upsert(&conn, &path).unwrap();
        let b = upsert(&conn, &path).unwrap();
        assert_eq!(a.id, b.id);
        assert!(b.last_opened_at >= a.last_opened_at);

        let updated = update_instructions(&conn, a.id, "테스트는 pnpm test").unwrap();
        assert_eq!(updated.instructions, "테스트는 pnpm test");
        // 재등록해도 지침은 보존
        assert_eq!(
            upsert(&conn, &path).unwrap().instructions,
            "테스트는 pnpm test"
        );
    }

    #[test]
    fn 상대경로와_없는경로는_거부() {
        assert!(normalize_path("relative/dir").is_err());
        assert!(normalize_path("/definitely/not/here/mefice").is_err());
    }

    #[test]
    fn git_아닌_폴더() {
        let dir = tempfile::tempdir().unwrap();
        assert!(!inspect_git(dir.path()).is_repo);
    }

    #[test]
    fn 프로젝트_목록은_프로젝트별로_세고_뺀_것은_다시_열면_돌아온다() {
        let db = Db::open_in_memory().unwrap();
        let conn = db.conn().unwrap();
        let d1 = tempfile::tempdir().unwrap();
        let d2 = tempfile::tempdir().unwrap();
        let a = upsert(&conn, d1.path()).unwrap();
        let b = upsert(&conn, d2.path()).unwrap();

        // b에 사장 확인 요청 1개
        let pm = crate::agent::ensure_pm(&conn).unwrap();
        let t = crate::task::create_task(&conn, b.id, pm.id, "보고서").unwrap();
        let run = crate::task::create_run(
            &conn,
            crate::task::NewRun {
                task_id: t.id,
                agent_id: pm.id,
                prompt: "x",
                resume_session_id: None,
                config: &crate::pm::run_config(&b, &pm),
                cwd: &b.path,
            },
        )
        .unwrap();
        crate::task::create_approval(&conn, run.id, "r", "Bash", &serde_json::json!({}), None, &serde_json::Value::Null)
            .unwrap();

        let list = list_summaries(&conn, Some(a.id)).unwrap();
        assert_eq!(list.len(), 2);
        let sa = list.iter().find(|x| x.id == a.id).unwrap();
        let sb = list.iter().find(|x| x.id == b.id).unwrap();
        assert!(sa.current && !sb.current);
        assert_eq!((sa.pending, sb.pending, sb.running), (0, 1, 1));

        assert_eq!(rename(&conn, b.id, "  고객사 사이트 ").unwrap().name, "고객사 사이트");
        assert!(rename(&conn, b.id, " ").is_err());

        hide(&conn, b.id).unwrap();
        assert_eq!(list_summaries(&conn, Some(a.id)).unwrap().len(), 1);
        // 숨긴 프로젝트의 반복 업무는 돌지 않는다
        conn.execute(
            "INSERT INTO routines (project_id, title, prompt, schedule, enabled, next_run_at, created_at, updated_at)
             VALUES (?1, 't', 'p', '{\"kind\":\"daily\",\"hour\":9,\"minute\":0}', 1, 1, 0, 0)",
            [b.id],
        )
        .unwrap();
        assert!(crate::routines::due(&conn, now_ms()).unwrap().is_empty());
        // 같은 폴더를 다시 열면 목록에 돌아온다 (이름·기록 유지)
        upsert(&conn, d2.path()).unwrap();
        let back = list_summaries(&conn, None).unwrap();
        assert_eq!(back.len(), 2);
        assert_eq!(back[0].name, "고객사 사이트", "최근에 연 순서");
        assert_eq!(crate::routines::due(&conn, now_ms()).unwrap().len(), 1);
    }
}
