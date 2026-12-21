//! 이슈 보드 (S7): 일을 바로 시키지 않고 이슈(TSK-1)로 정리해 쌓아 두고, 나중에 골라서 시작한다.
//!
//! - 등록: 사장이 대충 적으면 PM이 한 번 호출로 초안을 만든다(읽기 전용, 실행 없음). 사장이 고쳐서 등록하면 대기.
//!   PM 없이 적은 그대로 바로 등록할 수도 있다(첫 줄 = 제목).
//! - 시작: 담당 팀원에게 맡기거나, 사장이 이슈 브랜치에서 대화하며 직접 작업한다.
//! - 상태: draft → backlog → in_progress → in_review(작업 끝, 확인 대기) → done | canceled
//! - 진행 상태는 연결된 작업의 실행·적용 상태에서 읽을 때 맞춘다(sync). 이벤트에 끼어들지 않아 앱이 꺼졌다 켜져도 어긋나지 않는다.
//!   대화 작업은 사장이 "작업 끝"을 눌러야 확인 대기가 된다.
//! - 완료: 작업이 기본 브랜치(main)에 병합되면 "완료로 바꿀까요?"라고 묻고, 사장이 정한다(자동으로 완료하지 않음).
//! - 브랜치: 이슈로 시작한 작업은 `mefice/TSK-1`.
//! - 예상 시간 보정: 완료된 이슈의 예상 vs 실제 시간을 다음 정리 때 PM에게 짧게 넘긴다.

use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::agent;
use crate::db::now_ms;
use crate::error::{AppError, AppResult};
use crate::pm::{self, DelegateSpec};
use crate::project::Project;
use crate::settings;
use crate::task::{self, Run, RunStatus, Task};

pub const MAX_DRAFTS: usize = 8;
const KEY_PREFIX: &str = "issue_prefix";
const DEFAULT_PREFIX: &str = "TSK";

pub const SIZES: [&str; 3] = ["small", "medium", "large"];

pub const ISSUE_SCHEMA: &str = r#"{
  "type": "object",
  "properties": {
    "reply": {"type": "string", "description": "사장에게 보여 줄 한두 문장"},
    "issues": {
      "type": "array",
      "maxItems": 8,
      "items": {
        "type": "object",
        "properties": {
          "title": {"type": "string", "description": "짧은 제목 (30자 이내)"},
          "body": {"type": "string", "description": "무엇을 왜 하는지. 사장이 이해할 쉬운 말"},
          "approach": {"type": "string", "description": "작업 방향 2~4줄"},
          "doneCriteria": {"type": "string", "description": "검증 가능한 완료 조건"},
          "paths": {"type": "array", "items": {"type": "string"}, "description": "수정할 파일·폴더 (프로젝트 기준 상대 경로)"},
          "size": {"type": "string", "enum": ["small", "medium", "large"]},
          "estimateMin": {"type": "integer", "description": "팀원이 실행하는 데 걸릴 최소 분"},
          "estimateMax": {"type": "integer", "description": "최대 분"},
          "agentId": {"type": "integer", "description": "팀원 목록의 agentId. 맞는 팀원이 없으면 0"},
          "assignReason": {"type": "string", "description": "이 팀원에게 맡기는 이유 한 줄"}
        },
        "required": ["title", "body", "approach", "doneCriteria", "size", "estimateMin", "estimateMax", "agentId", "assignReason"]
      }
    }
  },
  "required": ["reply", "issues"]
}"#;

const ISSUE_SYSTEM: &str = "당신은 Mefice 팀의 PM입니다. 지금은 사장의 요청을 '이슈'로 정리만 합니다. 작업은 하지 않고 파일도 수정하지 않습니다.

## 정리 방법
- 규모와 작업 방향을 판단하는 데 필요한 만큼만 파일을 살펴봅니다. 구현 세부까지 파고들지 않습니다.
- 요청이 크면 각각 따로 시작할 수 있는 단위로 나눕니다(최대 8개). 작으면 이슈 1개로 둡니다. 쪼갤수록 관리 비용이 늘어납니다.
- body는 사장이 이해할 쉬운 말로 무엇을 왜 하는지 적습니다. approach는 어떻게 할지 2~4줄, doneCriteria는 확인 가능한 조건입니다.
- size: small(몇 줄 수정·짧은 문서), medium(파일 몇 개, 한 기능), large(여러 기능·많은 파일).
- estimateMin~estimateMax는 팀원(AI)이 실행하는 데 걸릴 분 단위 범위입니다. '최근 예상 vs 실제' 기록이 있으면 참고해 보정합니다.
- agentId는 팀원 목록의 [팀] 표시와 역할을 보고 고릅니다. 맞는 팀원이 없으면 0으로 두고 assignReason에 필요한 역할을 적습니다.";

// ---------- 모델 ----------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Issue {
    pub id: i64,
    pub project_id: i64,
    pub number: Option<i64>,
    /// "TSK-1" (등록 전 초안이면 None)
    pub key: Option<String>,
    pub title: String,
    pub body: String,
    pub approach: String,
    pub done_criteria: String,
    pub paths: Vec<String>,
    pub size: String,
    pub estimate_min: Option<i64>,
    pub estimate_max: Option<i64>,
    pub agent_id: Option<i64>,
    pub agent_name: Option<String>,
    pub agent_color: Option<String>,
    pub agent_avatar: Option<String>,
    pub assign_reason: String,
    pub status: String,
    pub draft_task_id: Option<i64>,
    pub task_id: Option<i64>,
    pub created_at: i64,
    pub updated_at: i64,
    pub started_at: Option<i64>,
    pub done_at: Option<i64>,
    /// 작업 브랜치 (따로 작업일 때)
    pub branch: Option<String>,
    /// 연결된 작업의 마지막 실행 상태
    pub run_status: Option<String>,
    /// 실제 작업 시간 (실행 시작~끝 합)
    pub actual_ms: Option<i64>,
    /// 연결된 작업의 방식 (`chat`이면 사장이 대화로 작업)
    pub task_mode: Option<String>,
    /// 진행 중·확인 대기인데 작업이 기본 브랜치(main)에 병합됨 → 완료로 바꿀지 묻는다
    pub merged_to_main: bool,
}

/// 사장이 고치는 항목 (초안·대기 이슈만)
#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct IssueInput {
    pub title: String,
    pub body: String,
    pub approach: String,
    pub done_criteria: String,
    pub paths: Vec<String>,
    pub size: String,
    pub estimate_min: Option<i64>,
    pub estimate_max: Option<i64>,
    pub agent_id: Option<i64>,
    pub assign_reason: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DraftState {
    pub task_id: i64,
    pub text: String,
    /// 정리 실행 상태 (queued, running, succeeded, failed …)
    pub status: Option<String>,
    pub error: Option<String>,
    /// 만들어진 초안 수
    pub produced: i64,
    /// PM이 남긴 한마디
    pub reply: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IssueBoard {
    pub prefix: String,
    pub issues: Vec<Issue>,
    /// 가장 최근 정리 요청
    pub last_draft: Option<DraftState>,
}

/// 프로젝트마다 따로 둔다 (Linear의 팀 키처럼): `issue_prefix:<프로젝트 id>`.
/// 정하지 않은 프로젝트는 예전 전체 설정(`issue_prefix`), 그것도 없으면 TSK.
fn prefix_key(project_id: i64) -> String {
    format!("{KEY_PREFIX}:{project_id}")
}

pub fn prefix(conn: &Connection, project_id: i64) -> AppResult<String> {
    let stored = |key: &str| -> AppResult<Option<String>> {
        Ok(settings::get_raw(conn, key)?.filter(|p| !p.trim().is_empty()))
    };
    Ok(match stored(&prefix_key(project_id))? {
        Some(p) => p,
        None => stored(KEY_PREFIX)?.unwrap_or_else(|| DEFAULT_PREFIX.into()),
    })
}

pub fn set_prefix(conn: &Connection, project_id: i64, p: &str) -> AppResult<String> {
    let p = p.trim().to_uppercase();
    if p.is_empty() || p.len() > 8 || !p.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Err(AppError::InvalidInput(
            "이슈 번호 앞글자는 영문·숫자 1~8자로 정해 주세요 (예: TSK)".into(),
        ));
    }
    settings::set_raw(conn, &prefix_key(project_id), &p)?;
    Ok(p)
}

fn issue_from_row(r: &Row) -> rusqlite::Result<Issue> {
    Ok(Issue {
        id: r.get("id")?,
        project_id: r.get("project_id")?,
        number: r.get("number")?,
        key: None,
        title: r.get("title")?,
        body: r.get("body")?,
        approach: r.get("approach")?,
        done_criteria: r.get("done_criteria")?,
        paths: serde_json::from_str(&r.get::<_, String>("paths")?).unwrap_or_default(),
        size: r.get("size")?,
        estimate_min: r.get("estimate_min")?,
        estimate_max: r.get("estimate_max")?,
        agent_id: r.get("agent_id")?,
        agent_name: None,
        agent_color: None,
        agent_avatar: None,
        assign_reason: r.get("assign_reason")?,
        status: r.get("status")?,
        draft_task_id: r.get("draft_task_id")?,
        task_id: r.get("task_id")?,
        created_at: r.get("created_at")?,
        updated_at: r.get("updated_at")?,
        started_at: r.get("started_at")?,
        done_at: r.get("done_at")?,
        branch: None,
        run_status: None,
        actual_ms: None,
        task_mode: None,
        merged_to_main: false,
    })
}

fn work_ms(conn: &Connection, task_id: i64) -> AppResult<i64> {
    Ok(conn.query_row(
        "SELECT COALESCE(SUM(ended_at - started_at), 0) FROM runs
         WHERE task_id = ?1 AND started_at IS NOT NULL AND ended_at IS NOT NULL",
        [task_id],
        |r| r.get(0),
    )?)
}

/// 화면용 정보(번호·담당자·브랜치·실행 상태·실제 시간)를 채운다
fn enrich(conn: &Connection, prefix: &str, mut i: Issue) -> AppResult<Issue> {
    i.key = i.number.map(|n| format!("{prefix}-{n}"));
    if let Some(aid) = i.agent_id
        && let Ok(a) = agent::get(conn, aid)
    {
        i.agent_name = Some(a.name);
        i.agent_color = Some(a.color);
        i.agent_avatar = Some(a.profile.avatar);
    }
    if let Some(tid) = i.task_id {
        i.run_status = task::latest_run(conn, tid)?.map(|r| r.status.as_str().to_string());
        i.branch = crate::workspace::get(conn, tid)?.map(|w| w.branch);
        let ms = work_ms(conn, tid)?;
        i.actual_ms = (ms > 0).then_some(ms);
        i.task_mode = Some(task::get_task(conn, tid)?.mode);
    }
    if i.status == "in_progress" || i.status == "in_review" {
        i.merged_to_main = merged_to_main(conn, &i)?;
    }
    Ok(i)
}

/// 이슈 작업이 기본 브랜치(main)에 들어갔는지.
/// 작업 브랜치의 결과가 main에 있거나, main에 `[TSK-1]`로 시작하는 커밋이 있으면 (Mefice 밖에서 작업·병합한 경우).
/// 커밋 제목은 이슈가 생긴 뒤의 것만 본다: 번호가 다시 1부터 시작하는 곳(개발 모드, 다른 컴퓨터)에서
/// 예전 `[TSK-1]` 커밋을 새 TSK-1의 작업으로 착각하지 않게.
fn merged_to_main(conn: &Connection, i: &Issue) -> AppResult<bool> {
    let Some(key) = &i.key else {
        return Ok(false);
    };
    let Some(p) = crate::project::get(conn, i.project_id)? else {
        return Ok(false);
    };
    let repo = std::path::Path::new(&p.path);
    let Some(main) = crate::git::main_branch(repo) else {
        return Ok(false);
    };
    if let Some(tid) = i.task_id
        && let Some(ws) = crate::workspace::get(conn, tid)?
        && let Some(head) = &ws.head_commit
        && *head != ws.base_commit
        && crate::git::is_ancestor(repo, head, &main)
    {
        return Ok(true);
    }
    let tag = format!("[{key}]");
    Ok(crate::git::subjects_since(repo, &main, i.created_at, 300)
        .iter()
        .any(|s| s.starts_with(&tag)))
}

/// 이 작업(대화 등)으로 진행 중인 이슈
pub fn for_task(conn: &Connection, task_id: i64) -> AppResult<Option<Issue>> {
    let id: Option<i64> = conn
        .query_row(
            "SELECT id FROM issues WHERE task_id = ?1",
            [task_id],
            |r| r.get(0),
        )
        .optional()?;
    id.map(|id| get(conn, id)).transpose()
}

pub fn get(conn: &Connection, id: i64) -> AppResult<Issue> {
    let i = conn
        .query_row("SELECT * FROM issues WHERE id = ?1", [id], issue_from_row)
        .optional()?
        .ok_or_else(|| AppError::NotFound(format!("이슈 #{id}")))?;
    enrich(conn, &prefix(conn, i.project_id)?, i)
}

/// 이슈로 시작한 작업의 브랜치 이름 (작업 공간 준비 때 사용)
/// 이슈로 시작한 작업이면 그 이슈 번호 (`TSK-1`)
pub fn key_for_task(conn: &Connection, task_id: i64) -> AppResult<Option<String>> {
    let row: Option<(i64, i64)> = conn
        .query_row(
            "SELECT project_id, number FROM issues WHERE task_id = ?1 AND number IS NOT NULL",
            [task_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    Ok(match row {
        Some((project_id, n)) => Some(format!("{}-{n}", prefix(conn, project_id)?)),
        None => None,
    })
}

pub fn branch_for_task(conn: &Connection, task_id: i64) -> AppResult<Option<String>> {
    Ok(key_for_task(conn, task_id)?.map(|k| format!("mefice/{k}")))
}

// ---------- 정리 (PM 한 번) ----------

/// (번호, 담당자, 예상 최소, 예상 최대, 작업)
type CalibRow = (i64, Option<String>, Option<i64>, i64, i64);

/// 완료된 이슈의 예상 vs 실제 (최근 10개). 다음 추정 보정용
fn calibration(conn: &Connection, project_id: i64) -> AppResult<String> {
    let p = prefix(conn, project_id)?;
    let mut stmt = conn.prepare(
        "SELECT i.number, a.name, i.estimate_min, i.estimate_max, i.task_id FROM issues i
         LEFT JOIN agents a ON a.id = i.agent_id
         WHERE i.project_id = ?1 AND i.status = 'done' AND i.task_id IS NOT NULL
           AND i.estimate_max IS NOT NULL
         ORDER BY i.done_at DESC LIMIT 10",
    )?;
    let rows: Vec<CalibRow> = stmt
        .query_map([project_id], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
        })?
        .collect::<Result<_, _>>()?;
    let mut lines = Vec::new();
    for (n, name, min, max, tid) in rows {
        let actual = work_ms(conn, tid)? / 60_000;
        lines.push(format!(
            "- {p}-{n} ({}): 예상 {}~{max}분, 실제 {actual}분",
            name.unwrap_or_else(|| "미배정".into()),
            min.unwrap_or(max)
        ));
    }
    Ok(lines.join("\n"))
}

/// 사장의 요청을 이슈 초안으로 정리해 달라고 PM에게 맡긴다 (읽기 전용 실행 1회). 정리 작업을 돌려준다.
pub fn request_drafts(conn: &Connection, project: &Project, text: &str) -> AppResult<Task> {
    if text.trim().is_empty() {
        return Err(AppError::InvalidInput(
            "무엇을 해야 하는지 적어 주세요".into(),
        ));
    }
    let pm_agent = agent::ensure_pm(conn)?;
    let t = task::create_issue_draft(conn, project.id, pm_agent.id, text.trim())?;
    let calib = calibration(conn, project.id)?;
    let mut prompt = format!("## 팀원\n{}\n", pm::team_summary(conn)?);
    if !calib.is_empty() {
        prompt.push_str(&format!("\n## 최근 예상 vs 실제\n{calib}\n"));
    }
    prompt.push_str(&format!("\n## 사장의 요청\n{}", text.trim()));
    let mut cfg = pm::run_config(project, &pm_agent);
    cfg.system_append = cfg.system_append.replacen(pm::PM_SYSTEM, ISSUE_SYSTEM, 1);
    cfg.json_schema = Some(ISSUE_SCHEMA.to_string());
    // 정리는 살펴보기만: 승인이 필요 없는 읽기 도구만 준다 (사장을 기다리게 하지 않음)
    cfg.tools = ["Read", "Glob", "Grep"].map(String::from).to_vec();
    task::create_run_with_role(
        conn,
        task::NewRun {
            task_id: t.id,
            agent_id: pm_agent.id,
            prompt: &prompt,
            resume_session_id: None,
            config: &cfg,
            cwd: &project.path,
        },
        "pm",
    )?;
    Ok(t)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DraftOut {
    #[serde(default)]
    reply: String,
    #[serde(default)]
    issues: Vec<IssueInput>,
}

fn clean_size(s: &str) -> &'static str {
    SIZES.iter().find(|x| **x == s).copied().unwrap_or("medium")
}

/// PM 정리 결과를 초안으로 저장한다. 없는 팀원은 미배정으로 둔다.
pub fn save_drafts(
    conn: &Connection,
    draft: &Task,
    structured: Option<&Value>,
) -> AppResult<usize> {
    let Some(out) = structured.and_then(|v| serde_json::from_value::<DraftOut>(v.clone()).ok())
    else {
        return Ok(0);
    };
    let workers: Vec<i64> = agent::list_workers(conn)?
        .into_iter()
        .map(|a| a.id)
        .collect();
    let now = now_ms();
    let mut n = 0;
    for it in out.issues.iter().take(MAX_DRAFTS) {
        if it.title.trim().is_empty() {
            continue;
        }
        let agent_id = it.agent_id.filter(|id| workers.contains(id));
        let (min, max) = match (it.estimate_min, it.estimate_max) {
            (Some(a), Some(b)) if a > b => (Some(b), Some(a)),
            other => other,
        };
        conn.execute(
            "INSERT INTO issues (project_id, title, body, approach, done_criteria, paths, size,
               estimate_min, estimate_max, agent_id, assign_reason, status, draft_task_id, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, 'draft', ?12, ?13, ?13)",
            params![
                draft.project_id,
                it.title.trim(),
                it.body.trim(),
                it.approach.trim(),
                it.done_criteria.trim(),
                serde_json::to_string(&it.paths)?,
                clean_size(&it.size),
                min.map(|v| v.max(1)),
                max.map(|v| v.max(1)),
                agent_id,
                it.assign_reason.trim(),
                draft.id,
                now
            ],
        )?;
        n += 1;
    }
    // PM의 한마디는 정리 작업 결과로 남긴다 (화면 표시용)
    if !out.reply.trim().is_empty() {
        conn.execute(
            "UPDATE tasks SET spec = ?1 WHERE id = ?2",
            params![
                serde_json::json!({"reply": out.reply.trim()}).to_string(),
                draft.id
            ],
        )?;
    }
    Ok(n)
}

// ---------- 상태 ----------

fn set_status_raw(conn: &Connection, id: i64, status: &str) -> AppResult<()> {
    let now = now_ms();
    conn.execute(
        "UPDATE issues SET status = ?1, updated_at = ?2,
           done_at = CASE WHEN ?1 = 'done' THEN ?2 ELSE NULL END
         WHERE id = ?3",
        params![status, now, id],
    )?;
    Ok(())
}

fn run_active(run: Option<&Run>) -> bool {
    run.is_some_and(|r| !r.status.is_terminal())
}

/// 진행 중·확인 대기 이슈를 연결된 작업 상태에 맞춘다
/// - 적용(병합)됨 → 확인 대기 (완료는 main 병합을 확인한 뒤 사장이 정한다), 버려짐 → 대기(다시 시작 가능)
/// - 대화 작업: 사장이 "작업 끝"을 눌러 확인 대기로 넘긴다 (실행 상태로 바꾸지 않음)
/// - 실행 성공: 따로 작업이면 확인 대기, 바로 반영이면 완료
/// - 그 외(실행 중·실패·중단) → 진행 중 (실패는 실행 상태로 보여 준다)
pub fn sync(conn: &Connection, project_id: i64) -> AppResult<()> {
    let rows: Vec<(i64, String, i64)> = conn
        .prepare(
            "SELECT id, status, task_id FROM issues
             WHERE project_id = ?1 AND status IN ('in_progress', 'in_review') AND task_id IS NOT NULL",
        )?
        .query_map([project_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
        .collect::<Result<_, _>>()?;
    for (id, status, tid) in rows {
        let t = task::get_task(conn, tid)?;
        let run = task::latest_run(conn, tid)?;
        let next = if t.integration == "merged" {
            "in_review"
        } else if t.integration == "discarded" {
            "backlog"
        } else if t.mode == crate::chat::MODE_CHAT {
            status.as_str()
        } else if !run_active(run.as_ref())
            && run
                .as_ref()
                .is_some_and(|r| r.status == RunStatus::Succeeded)
        {
            if t.isolation == task::ISOLATION_WORKTREE {
                "in_review"
            } else {
                "done"
            }
        } else {
            "in_progress"
        };
        if next != status {
            set_status_raw(conn, id, next)?;
            if next == "backlog" {
                conn.execute(
                    "UPDATE issues SET task_id = NULL, started_at = NULL WHERE id = ?1",
                    [id],
                )?;
            }
        }
    }
    Ok(())
}

pub fn board(conn: &Connection, project_id: i64) -> AppResult<IssueBoard> {
    sync(conn, project_id)?;
    let p = prefix(conn, project_id)?;
    let raw: Vec<Issue> = conn
        .prepare(
            "SELECT * FROM issues WHERE project_id = ?1
             ORDER BY CASE WHEN number IS NULL THEN 0 ELSE 1 END, number DESC, id DESC",
        )?
        .query_map([project_id], issue_from_row)?
        .collect::<Result<_, _>>()?;
    let issues = raw
        .into_iter()
        .map(|i| enrich(conn, &p, i))
        .collect::<AppResult<Vec<_>>>()?;

    let last: Option<Task> = conn
        .query_row(
            "SELECT id FROM tasks WHERE project_id = ?1 AND mode = ?2 ORDER BY id DESC LIMIT 1",
            params![project_id, task::MODE_ISSUE_DRAFT],
            |r| r.get::<_, i64>(0),
        )
        .optional()?
        .map(|id| task::get_task(conn, id))
        .transpose()?;
    let last_draft = match last {
        Some(t) => {
            let run = task::latest_run(conn, t.id)?;
            let produced = conn.query_row(
                "SELECT COUNT(*) FROM issues WHERE draft_task_id = ?1",
                [t.id],
                |r| r.get(0),
            )?;
            Some(DraftState {
                task_id: t.id,
                text: t.prompt.clone(),
                status: run.as_ref().map(|r| r.status.as_str().to_string()),
                error: run.and_then(|r| r.error),
                produced,
                reply: t
                    .spec
                    .as_ref()
                    .and_then(|s| s["reply"].as_str().map(str::to_string)),
            })
        }
        None => None,
    };
    Ok(IssueBoard {
        prefix: p,
        issues,
        last_draft,
    })
}

fn editable(i: &Issue) -> AppResult<()> {
    if i.status == "draft" || i.status == "backlog" {
        Ok(())
    } else {
        Err(AppError::InvalidInput(
            "시작한 이슈는 고칠 수 없어요. 대기로 되돌린 뒤 고쳐 주세요".into(),
        ))
    }
}

pub fn update(conn: &Connection, id: i64, input: &IssueInput) -> AppResult<Issue> {
    let i = get(conn, id)?;
    editable(&i)?;
    if input.title.trim().is_empty() {
        return Err(AppError::InvalidInput("제목을 적어 주세요".into()));
    }
    if let Some(aid) = input.agent_id
        && !agent::list_workers(conn)?.iter().any(|a| a.id == aid)
    {
        return Err(AppError::InvalidInput("팀원을 다시 골라 주세요".into()));
    }
    conn.execute(
        "UPDATE issues SET title = ?1, body = ?2, approach = ?3, done_criteria = ?4, paths = ?5, size = ?6,
           estimate_min = ?7, estimate_max = ?8, agent_id = ?9, assign_reason = ?10, updated_at = ?11
         WHERE id = ?12",
        params![
            input.title.trim(),
            input.body.trim(),
            input.approach.trim(),
            input.done_criteria.trim(),
            serde_json::to_string(&input.paths)?,
            clean_size(&input.size),
            input.estimate_min,
            input.estimate_max,
            input.agent_id,
            input.assign_reason.trim(),
            now_ms(),
            id
        ],
    )?;
    get(conn, id)
}

/// 초안을 대기(Backlog)로 등록하고 번호를 매긴다
pub fn register(conn: &Connection, ids: &[i64]) -> AppResult<Vec<Issue>> {
    let mut out = Vec::new();
    for &id in ids {
        let i = get(conn, id)?;
        if i.status != "draft" {
            continue;
        }
        let next: i64 = conn.query_row(
            "SELECT COALESCE(MAX(number), 0) + 1 FROM issues WHERE project_id = ?1",
            [i.project_id],
            |r| r.get(0),
        )?;
        conn.execute(
            "UPDATE issues SET number = ?1, status = 'backlog', updated_at = ?2 WHERE id = ?3",
            params![next, now_ms(), id],
        )?;
        out.push(get(conn, id)?);
    }
    Ok(out)
}

/// PM 정리 없이 적은 그대로 대기로 등록한다 (첫 줄 = 제목, 나머지 = 내용). 모델 호출 없음
pub fn create_direct(conn: &Connection, project_id: i64, text: &str) -> AppResult<Issue> {
    let mut lines = text.trim().lines();
    let title = lines.next().unwrap_or("").trim();
    if title.is_empty() {
        return Err(AppError::InvalidInput(
            "무엇을 해야 하는지 적어 주세요".into(),
        ));
    }
    let body = lines.collect::<Vec<_>>().join("\n");
    let now = now_ms();
    conn.execute(
        "INSERT INTO issues (project_id, title, body, status, created_at, updated_at)
         VALUES (?1, ?2, ?3, 'draft', ?4, ?4)",
        params![project_id, title, body.trim(), now],
    )?;
    register(conn, &[conn.last_insert_rowid()])?
        .pop()
        .ok_or_else(|| AppError::Internal("이슈를 등록하지 못했어요".into()))
}

/// 초안·대기 이슈를 지운다 (시작한 이슈는 취소로)
pub fn delete(conn: &Connection, id: i64) -> AppResult<()> {
    let i = get(conn, id)?;
    // 시작한 적 없이 취소한 이슈도 지울 수 있다 (대기 → 이슈 취소 → 완전히 지우기)
    let never_started = i.status == "canceled" && i.task_id.is_none();
    if !never_started {
        editable(&i)?;
    }
    conn.execute("DELETE FROM issues WHERE id = ?1", [id])?;
    Ok(())
}

/// 대기 이슈를 담당 팀원에게 맡겨 시작한다. 파일을 고치는 팀원이고 Git 격리가 되면 이슈 브랜치에서 따로 작업.
pub fn start(conn: &Connection, project: &Project, id: i64) -> AppResult<Issue> {
    let i = get(conn, id)?;
    if i.status != "backlog" {
        return Err(AppError::InvalidInput(
            "대기 중인 이슈만 시작할 수 있어요".into(),
        ));
    }
    let aid = i.agent_id.ok_or_else(|| {
        AppError::InvalidInput(format!(
            "{}: 담당 팀원을 먼저 정해 주세요",
            i.key.clone().unwrap_or_default()
        ))
    })?;
    let worker = agent::list_workers(conn)?
        .into_iter()
        .find(|a| a.id == aid)
        .ok_or_else(|| {
            AppError::InvalidInput("담당 팀원이 팀에 없어요. 다시 골라 주세요".into())
        })?;
    let key = i.key.clone().unwrap_or_default();
    let spec = DelegateSpec {
        key: key.clone(),
        agent_id: aid,
        paths: i.paths.clone(),
        depends_on: vec![],
        title: i.title.clone(),
        goal: format!("[{key}] {}\n\n{}", i.title, i.body),
        scope: if i.paths.is_empty() {
            String::new()
        } else {
            i.paths.join(", ")
        },
        inputs: if i.approach.is_empty() {
            String::new()
        } else {
            format!("작업 방향:\n{}", i.approach)
        },
        done_criteria: i.done_criteria.clone(),
        size: Some(i.size.clone()),
    };
    let prompt = pm::compose_worker_prompt(&spec);
    let t = task::create_issue_task(
        conn,
        project.id,
        aid,
        &format!("{key} {}", i.title),
        &prompt,
    )?;
    if worker.can_write() && crate::git::can_isolate(std::path::Path::new(&project.path)) {
        task::set_isolation(conn, t.id, task::ISOLATION_WORKTREE)?;
    }
    // 브랜치 이름이 이슈 번호를 따르도록 먼저 연결한 뒤 실행을 만든다
    let now = now_ms();
    conn.execute(
        "UPDATE issues SET status = 'in_progress', task_id = ?1, started_at = ?2, updated_at = ?2 WHERE id = ?3",
        params![t.id, now, id],
    )?;
    let mut cfg = pm::run_config(project, &worker);
    pm::apply_check_in(conn, &mut cfg, &worker, Some(&i.size))?;
    task::create_run_with_role(
        conn,
        task::NewRun {
            task_id: t.id,
            agent_id: aid,
            prompt: &prompt,
            resume_session_id: None,
            config: &cfg,
            cwd: &project.path,
        },
        worker.usage_role(),
    )?;
    get(conn, id)
}

/// 대기 이슈를 사장이 대화로 직접 작업한다. Git 격리가 되면 이슈 브랜치(`mefice/TSK-1`)의 따로 작업 공간에서.
/// 첫 메시지는 이슈 내용이다. 대화 id를 돌려준다.
pub fn start_chat(conn: &Connection, project: &Project, id: i64) -> AppResult<i64> {
    let i = get(conn, id)?;
    if i.status != "backlog" {
        return Err(AppError::InvalidInput(
            "대기 중인 이슈만 시작할 수 있어요".into(),
        ));
    }
    let key = i.key.clone().unwrap_or_default();
    let mut prompt = format!("[{key}] {}", i.title);
    for (label, text) in [
        ("", &i.body),
        ("작업 방향:\n", &i.approach),
        ("완료 조건:\n", &i.done_criteria),
    ] {
        if !text.trim().is_empty() {
            prompt.push_str(&format!("\n\n{label}{}", text.trim()));
        }
    }
    let isolate = crate::git::can_isolate(std::path::Path::new(&project.path));
    let opts = crate::chat::ChatOptions {
        for_issue: true,
        // 따로 작업 공간이라 내 폴더는 그대로다: 파일 수정은 묻지 않고, 명령 실행만 확인한다
        permission_mode: if isolate {
            agent::PermissionMode::AcceptEdits
        } else {
            agent::PermissionMode::Default
        },
        ..Default::default()
    };
    let (t, _) = crate::chat::start(conn, project, &prompt, &opts, &[])?;
    if isolate {
        task::set_isolation(conn, t.id, task::ISOLATION_WORKTREE)?;
    }
    // 실행이 시작되기 전에 연결해야 작업 공간 브랜치가 이슈 번호를 따른다
    let now = now_ms();
    conn.execute(
        "UPDATE issues SET status = 'in_progress', task_id = ?1, started_at = ?2, updated_at = ?2 WHERE id = ?3",
        params![t.id, now, id],
    )?;
    Ok(t.id)
}

/// 대화로 작업하던 이슈를 확인 대기로 넘긴다 ("작업 끝"). 확인 대기에서 다시 누르면 그 뒤 변경까지 다시 고정한다.
/// 쉬고 있는 대화 프로세스가 있으면 그 Run id를 돌려준다: 닫아야 변경이 브랜치에 고정되고(스냅샷) 적용할 수 있다.
pub fn submit_review(conn: &Connection, id: i64) -> AppResult<(Issue, Option<i64>)> {
    let i = get(conn, id)?;
    if i.status != "in_progress" && i.status != "in_review" {
        return Err(AppError::InvalidInput(
            "진행 중인 이슈만 확인 대기로 넘길 수 있어요".into(),
        ));
    }
    let tid = i
        .task_id
        .ok_or_else(|| AppError::InvalidInput("연결된 작업이 없어요".into()))?;
    let run = task::latest_run(conn, tid)?;
    let idle = match &run {
        Some(r) if r.status == RunStatus::WaitingForInput => Some(r.id),
        Some(r) if !r.status.is_terminal() => {
            return Err(AppError::InvalidInput(
                "아직 답하는 중이에요. 답이 끝난 뒤 눌러 주세요".into(),
            ));
        }
        _ => None,
    };
    set_status_raw(conn, id, "in_review")?;
    Ok((get(conn, id)?, idle))
}

/// 사장이 직접 바꾸는 상태: 완료 표시, 대기로 되돌리기, 취소
pub fn set_status(conn: &Connection, id: i64, status: &str) -> AppResult<Issue> {
    let i = get(conn, id)?;
    let run = match i.task_id {
        Some(t) => task::latest_run(conn, t)?,
        None => None,
    };
    // 완료 표시는 작업 공간을 건드리지 않으므로 쉬고 있는 대화(입력 대기)는 막지 않는다
    let blocking = match status {
        "done" => run
            .as_ref()
            .is_some_and(|r| !r.status.is_terminal() && r.status != RunStatus::WaitingForInput),
        _ => run_active(run.as_ref()),
    };
    if blocking && status != "in_progress" {
        return Err(AppError::InvalidInput(
            "팀원이 작업 중이에요. 먼저 중단해 주세요".into(),
        ));
    }
    match (i.status.as_str(), status) {
        ("in_progress" | "in_review", "done") => set_status_raw(conn, id, "done")?,
        ("in_progress" | "in_review" | "canceled", "backlog")
        | ("backlog" | "in_progress" | "in_review", "canceled") => {
            // 적용하지 않은 따로 작업 결과는 정리한다 (다시 시작하면 새로 만든다)
            if let Some(tid) = i.task_id
                && crate::workspace::get(conn, tid)?.is_some_and(|w| w.removed_at.is_none())
            {
                let _ = crate::workspace::discard(conn, tid);
            }
            set_status_raw(conn, id, status)?;
            conn.execute(
                "UPDATE issues SET task_id = NULL, started_at = NULL WHERE id = ?1",
                [id],
            )?;
        }
        _ => {
            return Err(AppError::InvalidInput(format!(
                "이 이슈는 지금 그 상태로 바꿀 수 없어요 ({} → {status})",
                i.status
            )));
        }
    }
    get(conn, id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent::{AgentInput, PermissionMode};
    use crate::db::Db;
    use serde_json::json;

    fn worker(conn: &Connection) -> agent::Agent {
        agent::create(
            conn,
            &AgentInput {
                name: "지은".into(),
                role: "문서".into(),
                instructions: String::new(),
                model: None,
                effort: None,
                permission_mode: PermissionMode::AcceptEdits,
                tools: vec!["Read".into(), "Edit".into(), "Write".into()],
                color: None,
                profile: Default::default(),
            },
        )
        .unwrap()
    }

    #[test]
    fn 정리_등록_시작_완료_흐름() {
        let db = Db::open_in_memory().unwrap();
        let conn = db.conn().unwrap();
        let dir = tempfile::tempdir().unwrap();
        let p = crate::project::upsert(&conn, dir.path()).unwrap();
        let w = worker(&conn);

        // 정리 요청: PM 읽기 전용 실행 1개, 이슈 스키마
        let draft = request_drafts(&conn, &p, "약관 페이지 만들고 가격표도 정리").unwrap();
        let run = task::latest_run(&conn, draft.id).unwrap().unwrap();
        assert_eq!(run.role, "pm");
        assert!(
            run.config
                .json_schema
                .as_deref()
                .unwrap()
                .contains("estimateMin")
        );
        assert!(
            run.config.system_append.contains("정리만 합니다")
                && !run.config.system_append.contains("실행 방식 (mode)")
        );
        assert!(run.prompt.contains(&format!("agentId {}", w.id)));
        assert_eq!(run.config.tools, vec!["Read", "Glob", "Grep"]);

        // PM 결과 → 초안 2개 (없는 팀원은 미배정, 뒤집힌 추정은 바로잡음)
        let out = json!({"reply": "두 개로 나눴어요", "issues": [
            {"title": "약관 페이지", "body": "b", "approach": "a", "doneCriteria": "d", "size": "small",
             "estimateMin": 10, "estimateMax": 20, "agentId": w.id, "assignReason": "문서 담당", "paths": ["docs/terms.md"]},
            {"title": "가격표", "body": "b", "approach": "a", "doneCriteria": "d", "size": "huge",
             "estimateMin": 40, "estimateMax": 30, "agentId": 999, "assignReason": "?"}]});
        let fx = pm::on_pm_turn(&conn, &run, Some(&out), None, false).unwrap();
        assert!(
            fx.messages.is_empty() && !fx.queued,
            "정리는 실행·메시지를 만들지 않는다"
        );
        let b = board(&conn, p.id).unwrap();
        assert_eq!(b.issues.len(), 2);
        let ld = b.last_draft.unwrap();
        assert_eq!(
            (ld.produced, ld.reply.as_deref()),
            (2, Some("두 개로 나눴어요"))
        );
        let price = b.issues.iter().find(|i| i.title == "가격표").unwrap();
        assert_eq!((price.agent_id, price.size.as_str()), (None, "medium"));
        assert_eq!(
            (price.estimate_min, price.estimate_max),
            (Some(30), Some(40))
        );
        let terms = b
            .issues
            .iter()
            .find(|i| i.title == "약관 페이지")
            .unwrap()
            .clone();

        // 등록 → 번호, 대기
        let reg = register(&conn, &[terms.id, price.id]).unwrap();
        assert_eq!(reg[0].key.as_deref(), Some("TSK-1"));
        assert_eq!(reg[1].key.as_deref(), Some("TSK-2"));
        assert!(
            start(&conn, &p, price.id).is_err(),
            "담당자 없으면 시작 불가"
        );

        // 시작 → 진행 중, 작업·실행 생성 (git 저장소가 아니라 바로 반영)
        let started = start(&conn, &p, terms.id).unwrap();
        assert_eq!(started.status, "in_progress");
        let tid = started.task_id.unwrap();
        let t = task::get_task(&conn, tid).unwrap();
        assert_eq!(t.title, "TSK-1 약관 페이지");
        assert!(t.prompt.contains("[TSK-1]") && t.prompt.contains("docs/terms.md"));
        assert_eq!(
            branch_for_task(&conn, tid).unwrap().as_deref(),
            Some("mefice/TSK-1")
        );
        assert!(
            update(
                &conn,
                terms.id,
                &IssueInput {
                    title: "x".into(),
                    ..Default::default()
                }
            )
            .is_err()
        );

        // 실행 성공 → (격리 아님) 완료
        let r = task::latest_run(&conn, tid).unwrap().unwrap();
        task::finish_run(&conn, r.id, RunStatus::Succeeded, Some(0), None).unwrap();
        let done = board(&conn, p.id)
            .unwrap()
            .issues
            .into_iter()
            .find(|i| i.id == terms.id)
            .unwrap();
        assert_eq!(done.status, "done");
        assert!(done.done_at.is_some());

        // 대기 이슈 취소 → 다시 대기
        set_status(&conn, price.id, "canceled").unwrap();
        assert_eq!(
            set_status(&conn, price.id, "backlog").unwrap().status,
            "backlog"
        );
        delete(&conn, price.id).unwrap();
        assert_eq!(board(&conn, p.id).unwrap().issues.len(), 1);
    }

    #[test]
    fn 격리_작업은_확인_대기를_거쳐_적용되면_완료() {
        let db = Db::open_in_memory().unwrap();
        let conn = db.conn().unwrap();
        let dir = tempfile::tempdir().unwrap();
        let p = crate::project::upsert(&conn, dir.path()).unwrap();
        let w = worker(&conn);
        let now = now_ms();
        conn.execute(
            "INSERT INTO issues (project_id, number, title, status, agent_id, created_at, updated_at)
             VALUES (?1, 1, 't', 'backlog', ?2, ?3, ?3)",
            params![p.id, w.id, now],
        )
        .unwrap();
        let id = conn.last_insert_rowid();
        let i = start(&conn, &p, id).unwrap();
        let tid = i.task_id.unwrap();
        task::set_isolation(&conn, tid, task::ISOLATION_WORKTREE).unwrap();
        let r = task::latest_run(&conn, tid).unwrap().unwrap();
        task::finish_run(&conn, r.id, RunStatus::Succeeded, Some(0), None).unwrap();
        assert_eq!(get(&conn, id).unwrap().status, "in_progress", "sync 전");
        sync(&conn, p.id).unwrap();
        assert_eq!(get(&conn, id).unwrap().status, "in_review");
        task::set_integration(&conn, tid, "merged").unwrap();
        sync(&conn, p.id).unwrap();
        assert_eq!(
            get(&conn, id).unwrap().status,
            "in_review",
            "적용해도 완료는 사장이 정한다"
        );
        assert_eq!(set_status(&conn, id, "done").unwrap().status, "done");
    }

    #[test]
    fn 바로_등록은_첫_줄이_제목() {
        let db = Db::open_in_memory().unwrap();
        let conn = db.conn().unwrap();
        let dir = tempfile::tempdir().unwrap();
        let p = crate::project::upsert(&conn, dir.path()).unwrap();
        assert!(create_direct(&conn, p.id, "  \n ").is_err());
        let a = create_direct(&conn, p.id, " 로그인 고치기 \n비밀번호 틀리면 멈춤\n두 번째 줄").unwrap();
        assert_eq!(
            (a.key.as_deref(), a.title.as_str(), a.status.as_str()),
            (Some("TSK-1"), "로그인 고치기", "backlog")
        );
        assert_eq!(a.body, "비밀번호 틀리면 멈춤\n두 번째 줄");
        let b = create_direct(&conn, p.id, "제목만").unwrap();
        assert_eq!((b.key.as_deref(), b.body.as_str()), (Some("TSK-2"), ""));
        assert!(
            task::list_tasks(&conn, p.id).unwrap().is_empty(),
            "모델 호출(실행) 없음"
        );
    }

    #[test]
    fn 대화_작업은_이슈_브랜치에서_하고_작업_끝을_눌러야_확인_대기() {
        let db = Db::open_in_memory().unwrap();
        let conn = db.conn().unwrap();
        let repo = crate::git::test_repo::init();
        let p = crate::project::upsert(&conn, repo.path()).unwrap();
        let i = create_direct(&conn, p.id, "약관 페이지\n법률 문구 정리").unwrap();

        let chat_id = start_chat(&conn, &p, i.id).unwrap();
        let t = task::get_task(&conn, chat_id).unwrap();
        assert_eq!(t.mode, crate::chat::MODE_CHAT);
        assert_eq!(t.isolation, task::ISOLATION_WORKTREE);
        assert_eq!(
            branch_for_task(&conn, chat_id).unwrap().as_deref(),
            Some("mefice/TSK-1")
        );
        let run = task::latest_run(&conn, chat_id).unwrap().unwrap();
        assert!(run.prompt.starts_with("[TSK-1] 약관 페이지") && run.prompt.contains("법률 문구 정리"));
        assert_eq!(run.config.permission_mode, agent::PermissionMode::AcceptEdits);
        assert!(!run.config.system_append.contains(crate::chat::HANDOFF_MARK));
        let linked = crate::chat::detail(&conn, chat_id).unwrap().issue.unwrap();
        assert_eq!((linked.id, linked.status.as_str()), (i.id, "in_progress"));
        assert!(start_chat(&conn, &p, i.id).is_err(), "이미 시작한 이슈");

        // 답하는 중에는 넘길 수 없다
        task::set_run_status(&conn, run.id, RunStatus::Running).unwrap();
        assert!(submit_review(&conn, i.id).is_err());

        // 대화가 쉬고 있어도(입력 대기) 실행 상태로는 확인 대기가 되지 않는다
        task::set_run_status(&conn, run.id, RunStatus::WaitingForInput).unwrap();
        sync(&conn, p.id).unwrap();
        assert_eq!(get(&conn, i.id).unwrap().status, "in_progress");

        // 작업 끝 → 확인 대기, 쉬는 프로세스는 닫도록 알려 준다
        let (rev, idle) = submit_review(&conn, i.id).unwrap();
        assert_eq!((rev.status.as_str(), idle), ("in_review", Some(run.id)));
        task::finish_run(&conn, run.id, RunStatus::Succeeded, Some(0), None).unwrap();
        sync(&conn, p.id).unwrap();
        assert_eq!(get(&conn, i.id).unwrap().status, "in_review");
        assert!(!get(&conn, i.id).unwrap().merged_to_main);
    }

    #[test]
    fn main에_이슈_커밋이_들어가면_완료를_묻는다() {
        let db = Db::open_in_memory().unwrap();
        let conn = db.conn().unwrap();
        let repo = crate::git::test_repo::init();
        let p = crate::project::upsert(&conn, repo.path()).unwrap();
        let i = create_direct(&conn, p.id, "시작 가이드 다시 보기").unwrap();
        conn.execute(
            "UPDATE issues SET status = 'in_review' WHERE id = ?1",
            [i.id],
        )
        .unwrap();
        assert!(!get(&conn, i.id).unwrap().merged_to_main);

        // 다른 이슈 번호(TSK-10)는 TSK-1로 보지 않는다
        std::fs::write(repo.path().join("c.txt"), "c\n").unwrap();
        crate::git::snapshot_commit(repo.path(), "[TSK-10] - 다른 일").unwrap();
        assert!(!get(&conn, i.id).unwrap().merged_to_main);

        std::fs::write(repo.path().join("d.txt"), "d\n").unwrap();
        crate::git::snapshot_commit(repo.path(), "[TSK-1] - 시작 가이드 다시 보기").unwrap();
        let after = get(&conn, i.id).unwrap();
        assert!(after.merged_to_main, "Mefice 밖에서 병합해도 알아챈다");
        assert_eq!(after.status, "in_review", "묻기만 하고 바꾸지 않는다");
        assert_eq!(set_status(&conn, i.id, "done").unwrap().status, "done");
        assert!(!get(&conn, i.id).unwrap().merged_to_main, "완료된 이슈는 묻지 않는다");
    }

    #[test]
    fn 이슈가_생기기_전의_같은_번호_커밋은_보지_않는다() {
        let db = Db::open_in_memory().unwrap();
        let conn = db.conn().unwrap();
        let repo = crate::git::test_repo::init();
        // 예전에 다른 곳(운영 앱 등)에서 TSK-1로 작업해 main에 남은 커밋
        std::fs::write(repo.path().join("old.txt"), "old\n").unwrap();
        crate::git::snapshot_commit(repo.path(), "[TSK-1] - 예전 일").unwrap();

        // 번호가 다시 1부터 시작하는 곳에서 새 TSK-1을 만든다 (커밋보다 나중에 생김)
        let p = crate::project::upsert(&conn, repo.path()).unwrap();
        let i = create_direct(&conn, p.id, "새 일").unwrap();
        assert_eq!(i.key.as_deref(), Some("TSK-1"));
        conn.execute(
            "UPDATE issues SET status = 'in_progress', created_at = created_at + 5000 WHERE id = ?1",
            [i.id],
        )
        .unwrap();
        assert!(
            !get(&conn, i.id).unwrap().merged_to_main,
            "예전 [TSK-1] 커밋을 새 이슈의 작업으로 보면 안 된다"
        );
    }

    #[test]
    fn 시작하지_않고_취소한_이슈는_지울_수_있다() {
        let db = Db::open_in_memory().unwrap();
        let conn = db.conn().unwrap();
        let dir = tempfile::tempdir().unwrap();
        let p = crate::project::upsert(&conn, dir.path()).unwrap();
        let a = create_direct(&conn, p.id, "안 할 일").unwrap();
        set_status(&conn, a.id, "canceled").unwrap();
        delete(&conn, a.id).unwrap();
        assert!(get(&conn, a.id).is_err());

        // 작업 기록이 있는(시작했던) 취소 이슈는 지우지 않는다
        let b = create_direct(&conn, p.id, "하다 만 일").unwrap();
        let t = task::create_task(&conn, p.id, worker(&conn).id, "하다 만 일").unwrap();
        conn.execute(
            "UPDATE issues SET status = 'canceled', task_id = ?1 WHERE id = ?2",
            params![t.id, b.id],
        )
        .unwrap();
        assert!(delete(&conn, b.id).is_err());
    }

    #[test]
    fn 접두어는_영문_숫자만() {
        let db = Db::open_in_memory().unwrap();
        let conn = db.conn().unwrap();
        assert_eq!(prefix(&conn, 1).unwrap(), "TSK");
        assert_eq!(set_prefix(&conn, 1, " web ").unwrap(), "WEB");
        assert!(set_prefix(&conn, 1, "한글").is_err());
        assert!(set_prefix(&conn, 1, "").is_err());
        assert!(set_prefix(&conn, 1, "TOOLONG12").is_err(), "8자까지");
        assert_eq!(prefix(&conn, 1).unwrap(), "WEB", "실패한 값은 저장하지 않는다");
    }

    #[test]
    fn 접두어는_프로젝트마다_따로() {
        let db = Db::open_in_memory().unwrap();
        let conn = db.conn().unwrap();
        let (d1, d2) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let p1 = crate::project::upsert(&conn, d1.path()).unwrap();
        let p2 = crate::project::upsert(&conn, d2.path()).unwrap();
        let a = create_direct(&conn, p1.id, "가").unwrap();
        let b = create_direct(&conn, p2.id, "나").unwrap();

        set_prefix(&conn, p1.id, "web").unwrap();
        assert_eq!(get(&conn, a.id).unwrap().key.as_deref(), Some("WEB-1"), "이미 있는 이슈도 새 앞글자로");
        assert_eq!(get(&conn, b.id).unwrap().key.as_deref(), Some("TSK-1"), "다른 프로젝트는 그대로");
        assert_eq!(board(&conn, p1.id).unwrap().prefix, "WEB");
        assert_eq!(board(&conn, p2.id).unwrap().prefix, "TSK");

        // 예전 전체 설정은 따로 정하지 않은 프로젝트의 기본값으로 남는다
        settings::set_raw(&conn, KEY_PREFIX, "OLD").unwrap();
        assert_eq!(prefix(&conn, p2.id).unwrap(), "OLD");
        assert_eq!(prefix(&conn, p1.id).unwrap(), "WEB");
    }
}
