//! 반복 업무 (S6): "매주 월요일 지난주 보고서" 같은 정기 업무.
//!
//! - 일정: 매일 · 평일 · 매주(요일) · 매월(1~28일) + 시각. 계산은 사용자 컴퓨터의 현지 시간 기준.
//! - 실행: 팀에게(PM 목표) 또는 특정 팀원에게(직접 작업). 결과는 결과 보고서(S1)·팀원 작업 화면으로 보고된다.
//! - 앱이 꺼져 있던 동안 지난 회차는 다음 실행 때 **한 번만** 돌린다 (밀린 회차를 몰아서 돌리지 않음).
//! - 이전 회차가 아직 진행 중이면 이번 회차는 건너뛴다 (쌓이지 않게).
//! - 사람이 없는 시간에 돌기 때문에 중간 확인(S3)은 적용하지 않는다.

use chrono::{DateTime, Datelike, Duration, Local, NaiveDate, TimeZone};
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};

use crate::agent;
use crate::db::now_ms;
use crate::error::{AppError, AppResult};
use crate::pm;
use crate::project::{self, Project};
use crate::task;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Schedule {
    /// daily | weekdays | weekly | monthly
    pub kind: String,
    /// 0=월 … 6=일 (weekly)
    #[serde(default)]
    pub weekday: u32,
    /// 1~28 (monthly)
    #[serde(default = "one")]
    pub day: u32,
    pub hour: u32,
    pub minute: u32,
}

fn one() -> u32 {
    1
}

impl Schedule {
    fn validate(&self) -> AppResult<()> {
        let ok = matches!(
            self.kind.as_str(),
            "daily" | "weekdays" | "weekly" | "monthly"
        ) && self.weekday < 7
            && (1..=28).contains(&self.day)
            && self.hour < 24
            && self.minute < 60;
        if ok {
            Ok(())
        } else {
            Err(AppError::InvalidInput(
                "반복 일정을 다시 확인해 주세요".into(),
            ))
        }
    }

    fn matches(&self, d: NaiveDate) -> bool {
        let wd = d.weekday().num_days_from_monday();
        match self.kind.as_str() {
            "daily" => true,
            "weekdays" => wd < 5,
            "weekly" => wd == self.weekday,
            "monthly" => d.day() == self.day,
            _ => false,
        }
    }

    /// `after`보다 뒤의 첫 실행 시각 (현지 시간). 일광 절약 시간으로 없는 시각이면 그날은 건너뛴다.
    pub fn next_after(&self, after: DateTime<Local>) -> Option<DateTime<Local>> {
        let start = after.date_naive();
        (0..400).find_map(|i| {
            let d = start + Duration::days(i);
            if !self.matches(d) {
                return None;
            }
            let t = Local
                .from_local_datetime(&d.and_hms_opt(self.hour, self.minute, 0)?)
                .earliest()?;
            (t > after).then_some(t)
        })
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Routine {
    pub id: i64,
    pub project_id: i64,
    pub title: String,
    pub prompt: String,
    /// None이면 팀에게(PM이 나눠 맡김)
    pub agent_id: Option<i64>,
    pub agent_name: Option<String>,
    pub schedule: Schedule,
    pub enabled: bool,
    pub next_run_at: Option<i64>,
    pub last_run_at: Option<i64>,
    pub last_task_id: Option<i64>,
    /// 마지막 회차가 PM 목표면 "goal", 팀원 작업이면 "task"
    pub last_kind: Option<String>,
    /// 마지막 회차의 실행 상태
    pub last_status: Option<String>,
    pub created_at: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoutineInput {
    pub title: String,
    pub prompt: String,
    pub agent_id: Option<i64>,
    pub schedule: Schedule,
    #[serde(default = "yes")]
    pub enabled: bool,
}

fn yes() -> bool {
    true
}

fn from_row(r: &Row) -> rusqlite::Result<Routine> {
    let schedule: String = r.get("schedule")?;
    Ok(Routine {
        id: r.get("id")?,
        project_id: r.get("project_id")?,
        title: r.get("title")?,
        prompt: r.get("prompt")?,
        agent_id: r.get("agent_id")?,
        agent_name: None,
        schedule: serde_json::from_str(&schedule).unwrap_or(Schedule {
            kind: "daily".into(),
            weekday: 0,
            day: 1,
            hour: 9,
            minute: 0,
        }),
        enabled: r.get::<_, i64>("enabled")? != 0,
        next_run_at: r.get("next_run_at")?,
        last_run_at: r.get("last_run_at")?,
        last_task_id: r.get("last_task_id")?,
        last_kind: None,
        last_status: None,
        created_at: r.get("created_at")?,
    })
}

fn enrich(conn: &Connection, mut r: Routine) -> AppResult<Routine> {
    if let Some(a) = r.agent_id {
        r.agent_name = agent::get(conn, a).ok().map(|a| a.name);
    }
    if let Some(tid) = r.last_task_id
        && let Ok(t) = task::get_task(conn, tid)
    {
        r.last_kind = Some(
            if t.mode == task::MODE_PM {
                "goal"
            } else {
                "task"
            }
            .into(),
        );
        // PM 목표는 하위 작업까지 끝나야 끝난 것으로 본다
        let mut ids = vec![tid];
        if t.mode == task::MODE_PM {
            ids.extend(task::list_children(conn, tid)?.iter().map(|c| c.id));
        }
        let runs: Vec<_> = ids
            .iter()
            .filter_map(|id| task::latest_run(conn, *id).ok().flatten())
            .collect();
        r.last_status = if runs.iter().any(|x| !x.status.is_terminal()) {
            Some("running".into())
        } else {
            task::latest_run(conn, tid)?.map(|x| x.status.as_str().to_string())
        };
    }
    Ok(r)
}

pub fn get(conn: &Connection, id: i64) -> AppResult<Routine> {
    let r = conn
        .query_row("SELECT * FROM routines WHERE id = ?1", [id], from_row)
        .optional()?
        .ok_or_else(|| AppError::NotFound(format!("반복 업무 #{id}")))?;
    enrich(conn, r)
}

pub fn list(conn: &Connection, project_id: i64) -> AppResult<Vec<Routine>> {
    let rows: Vec<Routine> = conn
        .prepare("SELECT * FROM routines WHERE project_id = ?1 ORDER BY id")?
        .query_map([project_id], from_row)?
        .collect::<Result<_, _>>()?;
    rows.into_iter().map(|r| enrich(conn, r)).collect()
}

fn check_input(conn: &Connection, i: &RoutineInput) -> AppResult<()> {
    if i.title.trim().is_empty() || i.prompt.trim().is_empty() {
        return Err(AppError::InvalidInput("제목과 할 일을 적어 주세요".into()));
    }
    i.schedule.validate()?;
    if let Some(a) = i.agent_id
        && !agent::list_workers(conn)?.iter().any(|w| w.id == a)
    {
        return Err(AppError::InvalidInput(
            "맡길 팀원을 다시 골라 주세요".into(),
        ));
    }
    Ok(())
}

fn next_ms(s: &Schedule, after_ms: i64) -> Option<i64> {
    let after = Local.timestamp_millis_opt(after_ms).single()?;
    s.next_after(after).map(|t| t.timestamp_millis())
}

pub fn create(conn: &Connection, project_id: i64, i: &RoutineInput) -> AppResult<Routine> {
    check_input(conn, i)?;
    let now = now_ms();
    conn.execute(
        "INSERT INTO routines (project_id, title, prompt, agent_id, schedule, enabled, next_run_at, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)",
        params![
            project_id,
            i.title.trim(),
            i.prompt.trim(),
            i.agent_id,
            serde_json::to_string(&i.schedule)?,
            i.enabled as i64,
            next_ms(&i.schedule, now),
            now
        ],
    )?;
    get(conn, conn.last_insert_rowid())
}

pub fn update(conn: &Connection, id: i64, i: &RoutineInput) -> AppResult<Routine> {
    check_input(conn, i)?;
    get(conn, id)?;
    let now = now_ms();
    conn.execute(
        "UPDATE routines SET title = ?1, prompt = ?2, agent_id = ?3, schedule = ?4, enabled = ?5,
           next_run_at = ?6, updated_at = ?7 WHERE id = ?8",
        params![
            i.title.trim(),
            i.prompt.trim(),
            i.agent_id,
            serde_json::to_string(&i.schedule)?,
            i.enabled as i64,
            next_ms(&i.schedule, now),
            now,
            id
        ],
    )?;
    get(conn, id)
}

pub fn delete(conn: &Connection, id: i64) -> AppResult<()> {
    conn.execute("DELETE FROM routines WHERE id = ?1", [id])?;
    Ok(())
}

/// 회차 프롬프트: 오늘 날짜를 넣어 "지난주" 같은 말을 해석할 수 있게 한다
fn occurrence_prompt(r: &Routine, now: DateTime<Local>) -> String {
    const WD: [&str; 7] = ["월", "화", "수", "목", "금", "토", "일"];
    format!(
        "[반복 업무] {}\n\n{}\n\n(정기 실행 회차: {} ({}) {:02}:{:02})",
        r.title,
        r.prompt,
        now.format("%Y-%m-%d"),
        WD[now.weekday().num_days_from_monday() as usize],
        r.schedule.hour,
        r.schedule.minute
    )
}

/// 한 회차를 시작한다 (예정 시각이든 "지금 실행"이든). 시작한 작업(목표) id를 돌려준다.
/// 이전 회차가 아직 진행 중이면 시작하지 않고 None.
pub fn run_once(conn: &Connection, id: i64) -> AppResult<Option<i64>> {
    let r = get(conn, id)?;
    let now = Local::now();
    let next = r.schedule.next_after(now).map(|t| t.timestamp_millis());
    if r.last_status.as_deref() == Some("running") {
        conn.execute(
            "UPDATE routines SET next_run_at = ?1 WHERE id = ?2",
            params![next, id],
        )?;
        return Ok(None);
    }
    let project: Project = project::get(conn, r.project_id)?
        .ok_or_else(|| AppError::NotFound(format!("프로젝트 #{}", r.project_id)))?;
    let prompt = occurrence_prompt(&r, now);
    let task_id = match r.agent_id {
        None => pm::start_goal(conn, &project, &prompt)?.0.id,
        Some(aid) => {
            let worker = agent::list_workers(conn)?
                .into_iter()
                .find(|a| a.id == aid)
                .ok_or_else(|| AppError::InvalidInput("맡길 팀원이 팀에 없어요".into()))?;
            let t = task::create_task(conn, project.id, aid, &prompt)?;
            if worker.can_write() && crate::git::can_isolate(std::path::Path::new(&project.path)) {
                task::set_isolation(conn, t.id, task::ISOLATION_WORKTREE)?;
            }
            task::create_run_with_role(
                conn,
                task::NewRun {
                    task_id: t.id,
                    agent_id: aid,
                    prompt: &prompt,
                    resume_session_id: None,
                    config: &pm::run_config(&project, &worker),
                    cwd: &project.path,
                },
                worker.usage_role(),
            )?;
            t.id
        }
    };
    conn.execute(
        "UPDATE routines SET last_run_at = ?1, last_task_id = ?2, next_run_at = ?3 WHERE id = ?4",
        params![now.timestamp_millis(), task_id, next, id],
    )?;
    Ok(Some(task_id))
}

/// 예정 시각이 지난 켜진 반복 업무 (모든 프로젝트). 폴더가 사라진 프로젝트는 건너뛴다.
pub fn due(conn: &Connection, now: i64) -> AppResult<Vec<i64>> {
    let ids: Vec<(i64, i64)> = conn
        .prepare(
            "SELECT r.id, r.project_id FROM routines r JOIN projects p ON p.id = r.project_id
             WHERE r.enabled = 1 AND r.next_run_at IS NOT NULL AND r.next_run_at <= ?1
               AND p.hidden_at IS NULL
             ORDER BY r.next_run_at",
        )?
        .query_map([now], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<Result<_, _>>()?;
    Ok(ids
        .into_iter()
        .filter(|(_, pid)| {
            project::get(conn, *pid)
                .ok()
                .flatten()
                .is_some_and(|p| std::path::Path::new(&p.path).is_dir())
        })
        .map(|(id, _)| id)
        .collect())
}

#[derive(Debug, Default)]
pub struct Tick {
    /// 시작한 회차가 있으면 true (실행 관리자 pump 필요)
    pub started: bool,
    /// 시작하지 못한 반복 업무 (이름, 프로젝트, 사유) — 사장에게 알린다
    pub failed: Vec<(String, i64, String)>,
}

/// 예정된 회차를 모두 시작한다.
pub fn tick(conn: &Connection) -> Tick {
    let mut out = Tick::default();
    let Ok(ids) = due(conn, now_ms()) else {
        return out;
    };
    for id in ids {
        match run_once(conn, id) {
            Ok(Some(_)) => out.started = true,
            Ok(None) => {}
            Err(e) => {
                eprintln!("[routines] 반복 업무 #{id} 실행 실패: {e}");
                if let Ok(r) = get(conn, id) {
                    out.failed.push((r.title.clone(), r.project_id, e.to_string()));
                }
                // 같은 오류로 매번 다시 시도하지 않게 다음 회차로 넘긴다
                if let Ok(r) = get(conn, id) {
                    let next = r
                        .schedule
                        .next_after(Local::now())
                        .map(|t| t.timestamp_millis());
                    let _ = conn.execute(
                        "UPDATE routines SET next_run_at = ?1 WHERE id = ?2",
                        params![next, id],
                    );
                }
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Db;
    use chrono::{Timelike, Weekday};

    fn sched(kind: &str, weekday: u32, day: u32, hour: u32) -> Schedule {
        Schedule {
            kind: kind.into(),
            weekday,
            day,
            hour,
            minute: 0,
        }
    }

    fn local(y: i32, m: u32, d: u32, h: u32) -> DateTime<Local> {
        Local.with_ymd_and_hms(y, m, d, h, 0, 0).earliest().unwrap()
    }

    #[test]
    fn 다음_실행_시각_계산() {
        // 2026-12-16은 수요일
        let wed10 = local(2026, 12, 16, 10);
        let n = sched("weekly", 0, 1, 9).next_after(wed10).unwrap();
        assert_eq!((n.day(), n.hour(), n.weekday()), (21, 9, Weekday::Mon));
        // 매일 9시: 이미 지났으면 다음 날
        assert_eq!(sched("daily", 0, 1, 9).next_after(wed10).unwrap().day(), 17);
        // 매일 11시: 오늘
        assert_eq!(
            sched("daily", 0, 1, 11).next_after(wed10).unwrap().day(),
            16
        );
        // 평일: 금요일 10시 이후 → 월요일
        let fri = local(2026, 12, 18, 10);
        assert_eq!(
            sched("weekdays", 0, 1, 9).next_after(fri).unwrap().day(),
            21
        );
        // 매월 1일
        let n = sched("monthly", 0, 1, 9).next_after(wed10).unwrap();
        assert_eq!((n.year(), n.month(), n.day()), (2027, 1, 1));
        // 정확히 그 시각이면 다음 회차 (같은 회차 두 번 실행 방지)
        let mon9 = local(2026, 12, 21, 9);
        assert_eq!(sched("weekly", 0, 1, 9).next_after(mon9).unwrap().day(), 28);
        assert!(sched("monthly", 0, 31, 9).validate().is_err());
    }

    #[test]
    fn 예정이_지나면_한_번_실행하고_진행_중이면_건너뛴다() {
        let db = Db::open_in_memory().unwrap();
        let conn = db.conn().unwrap();
        let dir = tempfile::tempdir().unwrap();
        let p = project::upsert(&conn, dir.path()).unwrap();
        let r = create(
            &conn,
            p.id,
            &RoutineInput {
                title: "주간 보고".into(),
                prompt: "지난주 한 일을 정리해 줘".into(),
                agent_id: None,
                schedule: sched("weekly", 0, 1, 9),
                enabled: true,
            },
        )
        .unwrap();
        assert!(r.next_run_at.unwrap() > now_ms());
        assert!(due(&conn, now_ms()).unwrap().is_empty());

        // 앱이 꺼진 사이 세 번 지났어도 한 번만
        conn.execute("UPDATE routines SET next_run_at = 1 WHERE id = ?1", [r.id])
            .unwrap();
        assert_eq!(due(&conn, now_ms()).unwrap(), vec![r.id]);
        assert!(tick(&conn).started);
        assert!(
            due(&conn, now_ms()).unwrap().is_empty(),
            "다음 회차로 넘어감"
        );
        let r = get(&conn, r.id).unwrap();
        assert_eq!(r.last_kind.as_deref(), Some("goal"));
        assert_eq!(r.last_status.as_deref(), Some("running"), "PM 실행 대기 중");
        let goal = task::get_task(&conn, r.last_task_id.unwrap()).unwrap();
        assert!(
            goal.prompt.starts_with("[반복 업무] 주간 보고")
                && goal.prompt.contains("정기 실행 회차")
        );

        // 이전 회차가 진행 중이면 이번 회차는 건너뛴다
        assert_eq!(run_once(&conn, r.id).unwrap(), None);
        // 꺼 두면 예정이 와도 돌지 않는다
        let mut input = RoutineInput {
            title: r.title.clone(),
            prompt: r.prompt.clone(),
            agent_id: None,
            schedule: r.schedule.clone(),
            enabled: false,
        };
        update(&conn, r.id, &input).unwrap();
        conn.execute("UPDATE routines SET next_run_at = 1 WHERE id = ?1", [r.id])
            .unwrap();
        assert!(due(&conn, now_ms()).unwrap().is_empty());
        input.agent_id = Some(9999);
        assert!(update(&conn, r.id, &input).is_err(), "없는 팀원");
    }
}
