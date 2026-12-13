//! 사무실 화면용 상태 (스펙 4.5).
//!
//! 실행 상태 → 캐릭터 표현에 필요한 사실만 DB에서 계산한다. 이동 경로·휴식·표정은 프론트엔드
//! 로컬 로직이 정하며, 어떤 경우에도 모델을 호출하지 않는다.

use rusqlite::{Connection, params};
use serde::Serialize;

use crate::agent::{self, Agent};
use crate::error::AppResult;
use crate::task::{self, RunStatus, TaskSummary};
use crate::usage::{self, UsageTotals};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunRef {
    pub run_id: i64,
    pub task_id: i64,
    pub task_title: String,
    pub status: RunStatus,
    pub ended_at: Option<i64>,
}

/// 캐릭터 상태. 시간에 따른 표현(완료 알림 후 휴식 등)은 프론트엔드가 `last.ended_at`으로 정한다.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum OfficeState {
    /// 작업 없음 → 산책·휴식·자리 이동
    Idle,
    /// 실행 대기 → 대기 또는 휴식
    Queued,
    /// 작업 중 → 자리에서 작업
    Working,
    /// 사용자 입력·승인 필요 → 질문·승인 아이콘
    NeedsInput,
    /// 마지막 실행이 실패·중단 확인 → 오류 표시
    Error,
    /// 마지막 실행 완료 → 완료 알림 후 휴식
    Done,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OfficeAgent {
    pub agent: Agent,
    pub state: OfficeState,
    /// 진행 중인 실행 (같은 에이전트가 여러 작업을 동시에 맡을 수 있음)
    pub active: Vec<RunRef>,
    /// 마지막으로 끝난 실행
    pub last: Option<RunRef>,
}

fn run_refs(conn: &Connection, sql: &str, agent_id: i64) -> AppResult<Vec<RunRef>> {
    let mut stmt = conn.prepare(sql)?;
    let rows = stmt.query_map(params![agent_id], |r| {
        Ok(RunRef {
            run_id: r.get(0)?,
            task_id: r.get(1)?,
            task_title: r.get(2)?,
            status: RunStatus::from_db(&r.get::<_, String>(3)?),
            ended_at: r.get(4)?,
        })
    })?;
    Ok(rows.collect::<Result<_, _>>()?)
}

pub fn state_of(active: &[RunRef], last: Option<&RunRef>) -> OfficeState {
    use RunStatus::*;
    if active
        .iter()
        .any(|r| matches!(r.status, WaitingForApproval | WaitingForInput))
    {
        OfficeState::NeedsInput
    } else if active
        .iter()
        .any(|r| matches!(r.status, Running | Cancelling))
    {
        OfficeState::Working
    } else if !active.is_empty() {
        OfficeState::Queued
    } else {
        match last.map(|r| r.status) {
            Some(Failed | Interrupted) => OfficeState::Error,
            Some(Succeeded) => OfficeState::Done,
            _ => OfficeState::Idle,
        }
    }
}

pub fn office_state(conn: &Connection) -> AppResult<Vec<OfficeAgent>> {
    let mut out = Vec::new();
    // 대화용 어시스턴트는 사무실 캐릭터가 아니다
    for a in agent::list(conn)?
        .into_iter()
        .filter(|a| a.kind != agent::KIND_ASSISTANT)
    {
        let active = run_refs(
            conn,
            "SELECT r.id, r.task_id, t.title, r.status, r.ended_at FROM runs r JOIN tasks t ON t.id = r.task_id
             WHERE r.agent_id = ?1 AND r.status IN ('queued','running','waiting_for_input','waiting_for_approval','cancelling')
             ORDER BY r.id",
            a.id,
        )?;
        let last = run_refs(
            conn,
            "SELECT r.id, r.task_id, t.title, r.status, r.ended_at FROM runs r JOIN tasks t ON t.id = r.task_id
             WHERE r.agent_id = ?1 AND r.ended_at IS NOT NULL ORDER BY r.ended_at DESC LIMIT 1",
            a.id,
        )?
        .pop();
        let state = state_of(&active, last.as_ref());
        out.push(OfficeAgent {
            agent: a,
            state,
            active,
            last,
        });
    }
    Ok(out)
}

/// 사장이 답해야 하는 요청 (권한·질문·계획)
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingRequest {
    pub approval_id: i64,
    pub tool_name: String,
    pub task_id: i64,
    pub task_title: String,
    /// chat | pm | delegated | direct — 화면 이동에 쓴다
    pub task_mode: String,
    pub agent_name: String,
}

/// 이 프로젝트에서 사장이 답해야 하는 요청 (다른 프로젝트 것은 프로젝트 전환 메뉴에서 숫자로 보여 준다)
pub fn pending_requests(conn: &Connection, project_id: i64) -> AppResult<Vec<PendingRequest>> {
    let mut stmt = conn.prepare(
        "SELECT ap.id, ap.tool_name, t.id, t.title, t.mode, a.name
         FROM approvals ap JOIN runs r ON r.id = ap.run_id JOIN tasks t ON t.id = r.task_id JOIN agents a ON a.id = r.agent_id
         WHERE ap.status = 'pending' AND t.project_id = ?1 ORDER BY ap.id",
    )?;
    let rows = stmt.query_map([project_id], |r| {
        Ok(PendingRequest {
            approval_id: r.get(0)?,
            tool_name: r.get(1)?,
            task_id: r.get(2)?,
            task_title: r.get(3)?,
            task_mode: r.get(4)?,
            agent_name: r.get(5)?,
        })
    })?;
    Ok(rows.collect::<Result<_, _>>()?)
}

// ---------- 사장 대시보드 (S4) ----------

/// 팀원별 이번 주 성과
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MemberWeek {
    pub agent_id: i64,
    pub done: i64,
    /// 이번 주 작업한 시간 (실행 시작~끝 합, ms)
    pub work_ms: i64,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Dashboard {
    /// 팀원이 끝낸 일 (위임·직접 작업, 성공한 실행 기준)
    pub done_today: i64,
    pub done_week: i64,
    /// 이번 주 대화 수
    pub chats_week: i64,
    /// 따로 작업이 끝나서 사장이 확인 후 적용하면 되는 일
    pub awaiting_apply: i64,
    pub members: Vec<MemberWeek>,
}

/// 따로 작업이 끝나 사장이 확인 후 적용하면 되는 일 수
pub fn awaiting_apply(conn: &Connection, project_id: i64) -> AppResult<i64> {
    Ok(conn.query_row(
        "SELECT COUNT(*) FROM tasks t JOIN workspaces w ON w.task_id = t.id
         WHERE t.project_id = ?1 AND t.integration = 'none'
           AND w.removed_at IS NULL AND w.head_commit IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM runs r WHERE r.task_id = t.id
                           AND r.status IN ('queued', 'running', 'waiting_for_approval', 'waiting_for_input'))",
        params![project_id],
        |r| r.get(0),
    )?)
}

/// 현재 프로젝트 기준 요약. 기준 시각(오늘 0시·이번 주 월요일 0시)은 사용자 시간대를 아는 화면이 넘긴다.
pub fn dashboard(
    conn: &Connection,
    project_id: i64,
    today_ms: i64,
    week_ms: i64,
) -> AppResult<Dashboard> {
    const DONE: &str = "FROM runs r JOIN tasks t ON t.id = r.task_id
         WHERE t.project_id = ?1 AND t.mode IN ('delegated', 'direct')
           AND r.status = 'succeeded' AND r.ended_at >= ?2";
    let count = |since: i64| -> rusqlite::Result<i64> {
        conn.query_row(
            &format!("SELECT COUNT(DISTINCT r.task_id) {DONE}"),
            params![project_id, since],
            |r| r.get(0),
        )
    };
    let chats_week = conn.query_row(
        "SELECT COUNT(DISTINCT t.id) FROM tasks t JOIN runs r ON r.task_id = t.id
         WHERE t.project_id = ?1 AND t.mode = 'chat' AND r.created_at >= ?2",
        params![project_id, week_ms],
        |r| r.get(0),
    )?;
    let awaiting_apply = awaiting_apply(conn, project_id)?;
    let mut stmt = conn.prepare(
        "SELECT a.id,
           (SELECT COUNT(DISTINCT r.task_id) FROM runs r JOIN tasks t ON t.id = r.task_id
             WHERE t.project_id = ?1 AND t.agent_id = a.id AND t.mode IN ('delegated', 'direct')
               AND r.status = 'succeeded' AND r.ended_at >= ?2),
           (SELECT COALESCE(SUM(r.ended_at - r.started_at), 0) FROM runs r JOIN tasks t ON t.id = r.task_id
             WHERE t.project_id = ?1 AND r.agent_id = a.id AND r.started_at IS NOT NULL AND r.ended_at >= ?2)
         FROM agents a WHERE a.kind = 'worker' AND a.archived_at IS NULL ORDER BY a.id",
    )?;
    let members = stmt
        .query_map(params![project_id, week_ms], |r| {
            Ok(MemberWeek {
                agent_id: r.get(0)?,
                done: r.get(1)?,
                work_ms: r.get(2)?,
            })
        })?
        .collect::<Result<_, _>>()?;
    Ok(Dashboard {
        done_today: count(today_ms)?,
        done_week: count(week_ms)?,
        chats_week,
        awaiting_apply,
        members,
    })
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentOverview {
    pub agent: Agent,
    /// 최근 맡은 작업 (최신순)
    pub recent: Vec<TaskSummary>,
    pub usage: UsageTotals,
}

pub fn agent_overview(conn: &Connection, agent_id: i64) -> AppResult<AgentOverview> {
    let agent = agent::get(conn, agent_id)?;
    let ids: Vec<i64> = conn
        .prepare("SELECT id FROM tasks WHERE agent_id = ?1 ORDER BY id DESC LIMIT 10")?
        .query_map([agent_id], |r| r.get(0))?
        .collect::<Result<_, _>>()?;
    let mut recent = Vec::new();
    for id in ids {
        let t = task::get_task(conn, id)?;
        recent.push(TaskSummary {
            latest_run: task::latest_run(conn, t.id)?,
            depends_on: task::dependencies(conn, t.id)?,
            agent_name: agent.name.clone(),
            task: t,
        });
    }
    Ok(AgentOverview {
        usage: usage::agent_usage(conn, agent_id)?,
        agent,
        recent,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 사장_대기요청_목록과_사장_저장() {
        let db = crate::db::Db::open_in_memory().unwrap();
        let conn = db.conn().unwrap();
        let dir = tempfile::tempdir().unwrap();
        let p = crate::project::upsert(&conn, dir.path()).unwrap();
        let pm = crate::agent::ensure_pm(&conn).unwrap();
        let t = crate::task::create_task(&conn, p.id, pm.id, "보고서 정리").unwrap();
        let cfg = crate::pm::run_config(&p, &pm);
        let run = crate::task::create_run(
            &conn,
            crate::task::NewRun {
                task_id: t.id,
                agent_id: pm.id,
                prompt: "x",
                resume_session_id: None,
                config: &cfg,
                cwd: "/tmp",
            },
        )
        .unwrap();
        assert!(pending_requests(&conn, p.id).unwrap().is_empty());
        let ap = crate::task::create_approval(
            &conn,
            run.id,
            "r1",
            "Bash",
            &serde_json::json!({}),
            None,
            &serde_json::Value::Null,
        )
        .unwrap();
        let list = pending_requests(&conn, p.id).unwrap();
        assert!(pending_requests(&conn, p.id + 1).unwrap().is_empty(), "다른 프로젝트 요청은 섞이지 않는다");
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].approval_id, ap.id);
        assert_eq!(list[0].task_id, t.id);
        assert_eq!(list[0].task_mode, "direct");

        let b = crate::settings::load_boss(&conn).unwrap();
        assert_eq!(b.name, "사장");
        let saved = crate::settings::save_boss(
            &conn,
            &crate::settings::Boss {
                name: "  ".into(),
                ..b
            },
        )
        .unwrap();
        assert_eq!(saved.name, "사장", "빈 이름은 기본값");
        let saved = crate::settings::save_boss(
            &conn,
            &crate::settings::Boss {
                name: " 지영 ".into(),
                ..saved
            },
        )
        .unwrap();
        assert_eq!(crate::settings::load_boss(&conn).unwrap(), saved);
        assert_eq!(saved.name, "지영");
    }

    fn r(status: RunStatus) -> RunRef {
        RunRef {
            run_id: 1,
            task_id: 1,
            task_title: "t".into(),
            status,
            ended_at: Some(1),
        }
    }

    #[test]
    fn 실행_상태를_캐릭터_상태로_매핑한다() {
        use RunStatus::*;
        assert_eq!(state_of(&[], None), OfficeState::Idle);
        assert_eq!(state_of(&[r(Queued)], None), OfficeState::Queued);
        assert_eq!(
            state_of(&[r(Queued), r(Running)], None),
            OfficeState::Working
        );
        assert_eq!(
            state_of(&[r(Running), r(WaitingForApproval)], None),
            OfficeState::NeedsInput,
            "입력 필요가 가장 우선"
        );
        assert_eq!(state_of(&[], Some(&r(Failed))), OfficeState::Error);
        assert_eq!(state_of(&[], Some(&r(Interrupted))), OfficeState::Error);
        assert_eq!(state_of(&[], Some(&r(Succeeded))), OfficeState::Done);
        assert_eq!(
            state_of(&[], Some(&r(Cancelled))),
            OfficeState::Idle,
            "사용자 중단은 오류가 아님"
        );
    }

    #[test]
    fn 대시보드는_기간별로_끝낸_일과_팀원_시간을_센다() {
        let db = crate::db::Db::open_in_memory().unwrap();
        let conn = db.conn().unwrap();
        let dir = tempfile::tempdir().unwrap();
        let p = crate::project::upsert(&conn, dir.path()).unwrap();
        let w = crate::agent::create(
            &conn,
            &crate::agent::AgentInput {
                name: "지은".into(),
                role: "문서".into(),
                instructions: String::new(),
                model: None,
                effort: None,
                permission_mode: crate::agent::PermissionMode::AcceptEdits,
                tools: vec!["Read".into()],
                color: None,
                profile: Default::default(),
            },
        )
        .unwrap();
        let cfg = crate::pm::run_config(&p, &w);
        // (끝난 시각, 상태): 어제 성공 1, 오늘 성공 1, 오늘 실패 1
        for (ended, status) in [(1_000, "succeeded"), (5_000, "succeeded"), (6_000, "failed")] {
            let t = crate::task::create_task(&conn, p.id, w.id, "일").unwrap();
            let run = crate::task::create_run(
                &conn,
                crate::task::NewRun {
                    task_id: t.id,
                    agent_id: w.id,
                    prompt: "x",
                    resume_session_id: None,
                    config: &cfg,
                    cwd: "/tmp",
                },
            )
            .unwrap();
            conn.execute(
                "UPDATE runs SET status = ?1, started_at = ?2, ended_at = ?3 WHERE id = ?4",
                params![status, ended - 500, ended, run.id],
            )
            .unwrap();
        }
        let d = dashboard(&conn, p.id, 4_000, 0).unwrap();
        assert_eq!((d.done_today, d.done_week, d.awaiting_apply), (1, 2, 0));
        assert_eq!(
            d.members,
            vec![MemberWeek {
                agent_id: w.id,
                done: 2,
                work_ms: 1_500
            }]
        );
    }
}
