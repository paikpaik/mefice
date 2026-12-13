//! 팀원 업무 기억 (스펙 v0.2 4.3, A단계 5번, 최소 범위).
//!
//! - 팀원마다 짧은 요약 노트 하나. 작업할 때 시스템 프롬프트에 넣는다 (크기 상한 = 매 실행 비용 상한).
//! - 팀원이 작업 보고 끝에 적은 "기억할 점"만 모델 호출 없이 골라 노트에 붙인다.
//! - 사장(사용자)이 노트를 보고 고칠 수 있다. 틀린 노트는 틀린 작업으로 이어지므로.
//! - S2: 새로 기억한 항목은 알림(memory_notes)으로 남겨 사장이 확인·수정한다.
//! - S2: 회사 지침은 모든 팀원(PM·대화 포함)의 실행에 공통으로 붙는다.

use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;

use crate::db::now_ms;
use crate::error::{AppError, AppResult};
use crate::runtime::RunConfig;
use crate::settings;

/// 노트 최대 길이 (넘으면 오래된 줄부터 지운다)
pub const MAX_MEMORY_CHARS: usize = 2000;

/// 팀원에게 주는 안내 (시스템 프롬프트에 덧붙임)
pub const MEMORY_GUIDE: &str = "작업을 마칠 때 다음 작업에 도움이 될 내용(결정 사항, 사장의 선호, 주의할 점)이 있으면 \
마지막에 '## 기억할 점' 제목 아래 짧은 목록으로 적으세요. 없으면 적지 않습니다.";

/// 보고에서 "기억할 점" 목록을 뽑는다. 제목(## 기억할 점) 아래 목록 또는 `- 기억할 점: 내용` 한 줄 형식.
pub fn extract(report: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut in_section = false;
    for line in report.lines() {
        let t = line.trim();
        let heading = t.trim_start_matches('#').trim();
        if t.starts_with('#') {
            in_section = heading.starts_with("기억할 점");
            continue;
        }
        let bullet = t
            .strip_prefix("- ")
            .or_else(|| t.strip_prefix("* "))
            .or_else(|| t.strip_prefix("• "));
        if in_section {
            match bullet {
                Some(b) if !b.trim().is_empty() => out.push(b.trim().to_string()),
                None if !t.is_empty() => in_section = false,
                _ => {}
            }
        } else if let Some(b) = bullet
            && let Some(v) = b
                .strip_prefix("기억할 점:")
                .or_else(|| b.strip_prefix("기억할 점 :"))
        {
            let v = v.trim();
            if !v.is_empty() {
                out.push(v.to_string());
            }
        }
    }
    out.retain(|x| !matches!(x.trim_end_matches('.'), "없음" | "없습니다" | "해당 없음"));
    out
}

/// 기존 노트에 새 항목을 붙인다 (중복 제외). 길면 오래된 줄부터 지운다.
pub fn merge(existing: &str, items: &[String]) -> String {
    let mut lines: Vec<String> = existing
        .lines()
        .map(str::to_string)
        .filter(|l| !l.trim().is_empty())
        .collect();
    for it in items {
        let line = format!("- {it}");
        if !lines.iter().any(|l| l.trim() == line.trim()) {
            lines.push(line);
        }
    }
    while lines.join("\n").chars().count() > MAX_MEMORY_CHARS && lines.len() > 1 {
        lines.remove(0);
    }
    lines.join("\n")
}

pub fn get(conn: &Connection, agent_id: i64) -> AppResult<String> {
    Ok(
        conn.query_row("SELECT memory FROM agents WHERE id = ?1", [agent_id], |r| {
            r.get(0)
        })?,
    )
}

pub fn set(conn: &Connection, agent_id: i64, memory: &str) -> AppResult<()> {
    let trimmed = merge(memory, &[]);
    conn.execute(
        "UPDATE agents SET memory = ?1 WHERE id = ?2",
        params![trimmed, agent_id],
    )?;
    Ok(())
}

/// 작업 보고에서 기억할 점을 노트에 반영한다. 새로 기억한 항목은 사장 확인용 알림으로 남긴다.
/// 반영했으면 true.
pub fn absorb(
    conn: &Connection,
    agent_id: i64,
    report: &str,
    task_id: Option<i64>,
) -> AppResult<bool> {
    let items = extract(report);
    if items.is_empty() {
        return Ok(false);
    }
    let existing = get(conn, agent_id)?;
    let merged = merge(&existing, &items);
    conn.execute(
        "UPDATE agents SET memory = ?1 WHERE id = ?2",
        params![merged, agent_id],
    )?;
    let had = |it: &String| existing.lines().any(|l| l.trim() == format!("- {it}"));
    let mut seen_now: Vec<&String> = Vec::new();
    for it in &items {
        if had(it) || seen_now.contains(&it) {
            continue;
        }
        seen_now.push(it);
        conn.execute(
            "INSERT INTO memory_notes (agent_id, text, task_id, created_at) VALUES (?1, ?2, ?3, ?4)",
            params![agent_id, it, task_id, now_ms()],
        )?;
    }
    Ok(true)
}

// ---------- 새로 기억한 것 알림 (S2) ----------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryNote {
    pub id: i64,
    pub agent_id: i64,
    pub agent_name: String,
    pub agent_color: String,
    pub agent_avatar: String,
    pub text: String,
    pub task_id: Option<i64>,
    pub task_title: Option<String>,
    pub created_at: i64,
}

/// 사장이 아직 확인하지 않은 새 기억 (내보낸 팀원 제외)
pub fn unseen(conn: &Connection) -> AppResult<Vec<MemoryNote>> {
    let mut stmt = conn.prepare(
        "SELECT n.id, n.agent_id, a.name, a.color, a.profile, n.text, n.task_id, t.title, n.created_at
         FROM memory_notes n
         JOIN agents a ON a.id = n.agent_id
         LEFT JOIN tasks t ON t.id = n.task_id
         WHERE n.seen_at IS NULL AND a.archived_at IS NULL
         ORDER BY n.id",
    )?;
    let rows = stmt.query_map([], |r| {
        let profile: Option<String> = r.get(4)?;
        let avatar = profile
            .and_then(|p| serde_json::from_str::<serde_json::Value>(&p).ok())
            .and_then(|v| v["avatar"].as_str().map(str::to_string))
            .unwrap_or_else(|| "a".into());
        Ok(MemoryNote {
            id: r.get(0)?,
            agent_id: r.get(1)?,
            agent_name: r.get(2)?,
            agent_color: r.get(3)?,
            agent_avatar: avatar,
            text: r.get(5)?,
            task_id: r.get(6)?,
            task_title: r.get(7)?,
            created_at: r.get(8)?,
        })
    })?;
    Ok(rows.collect::<Result<_, _>>()?)
}

pub fn mark_seen(conn: &Connection, ids: &[i64]) -> AppResult<()> {
    let now = now_ms();
    for id in ids {
        conn.execute(
            "UPDATE memory_notes SET seen_at = ?1 WHERE id = ?2 AND seen_at IS NULL",
            params![now, id],
        )?;
    }
    Ok(())
}

/// 새 기억 하나를 고치거나(빈 문자열이면 지운다) 확인 처리한다. 팀원 노트의 같은 줄도 함께 바꾼다.
pub fn edit_note(conn: &Connection, id: i64, text: &str) -> AppResult<()> {
    let (agent_id, old): (i64, String) = conn
        .query_row(
            "SELECT agent_id, text FROM memory_notes WHERE id = ?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound(format!("기억 #{id}")))?;
    let new = text.trim().trim_start_matches("- ").trim();
    let old_line = format!("- {old}");
    let mut lines: Vec<String> = get(conn, agent_id)?
        .lines()
        .filter(|l| !l.trim().is_empty())
        .map(str::to_string)
        .collect();
    match lines.iter().position(|l| l.trim() == old_line) {
        Some(i) if new.is_empty() => {
            lines.remove(i);
        }
        Some(i) => lines[i] = format!("- {new}"),
        // 사장이 노트에서 이미 지웠거나 바꿨으면, 고친 내용만 새로 붙인다
        None if !new.is_empty() => lines.push(format!("- {new}")),
        None => {}
    }
    set(conn, agent_id, &lines.join("\n"))?;
    conn.execute(
        "UPDATE memory_notes SET text = ?1, seen_at = ?2 WHERE id = ?3",
        params![if new.is_empty() { &old } else { new }, now_ms(), id],
    )?;
    Ok(())
}

// ---------- 회사 지침 (S2) ----------

const KEY_COMPANY_RULES: &str = "company_rules";
/// 회사 지침 최대 길이 (모든 실행에 붙으므로 = 매 실행 비용 상한)
pub const MAX_COMPANY_CHARS: usize = 1500;

pub fn company_rules(conn: &Connection) -> AppResult<String> {
    Ok(settings::get_raw(conn, KEY_COMPANY_RULES)?.unwrap_or_default())
}

pub fn set_company_rules(conn: &Connection, text: &str) -> AppResult<String> {
    let t = text.trim();
    if t.chars().count() > MAX_COMPANY_CHARS {
        return Err(AppError::InvalidInput(format!(
            "회사 지침은 {MAX_COMPANY_CHARS}자까지 적을 수 있어요 (지금 {}자)",
            t.chars().count()
        )));
    }
    settings::set_raw(conn, KEY_COMPANY_RULES, t)?;
    Ok(t.to_string())
}

/// 실행 설정에 회사 지침을 붙인 사본. 지침이 없으면 그대로.
pub fn with_company_rules(conn: &Connection, cfg: &RunConfig) -> AppResult<RunConfig> {
    let rules = company_rules(conn)?;
    let mut c = cfg.clone();
    if !rules.is_empty() && !c.system_append.contains(COMPANY_HEADING) {
        let block = format!("{COMPANY_HEADING}\n{rules}");
        c.system_append = if c.system_append.trim().is_empty() {
            block
        } else {
            format!("{}\n\n{block}", c.system_append)
        };
    }
    Ok(c)
}

const COMPANY_HEADING: &str = "## 회사 지침 (모든 팀원 공통, 사장이 정함)";

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent::{self, AgentInput, PermissionMode};
    use crate::db::Db;

    fn worker(conn: &Connection, name: &str) -> i64 {
        agent::create(
            conn,
            &AgentInput {
                name: name.into(),
                role: "문서".into(),
                instructions: String::new(),
                model: None,
                effort: None,
                permission_mode: PermissionMode::AcceptEdits,
                tools: vec!["Read".into()],
                color: None,
                profile: Default::default(),
            },
        )
        .unwrap()
        .id
    }

    #[test]
    fn 새로_기억한_것만_알림으로_남고_고치면_노트도_바뀐다() {
        let db = Db::open_in_memory().unwrap();
        let conn = db.conn().unwrap();
        let id = worker(&conn, "지은");
        absorb(&conn, id, "## 기억할 점\n- 표 형식 선호\n- 존댓말", None).unwrap();
        // 이미 아는 것(표 형식)은 다시 알리지 않는다
        absorb(
            &conn,
            id,
            "## 기억할 점\n- 표 형식 선호\n- 날짜는 YYYY-MM-DD",
            None,
        )
        .unwrap();
        let notes = unseen(&conn).unwrap();
        let texts: Vec<_> = notes.iter().map(|n| n.text.as_str()).collect();
        assert_eq!(texts, vec!["표 형식 선호", "존댓말", "날짜는 YYYY-MM-DD"]);
        assert_eq!(notes[0].agent_name, "지은");

        edit_note(&conn, notes[1].id, "반말 금지, 존댓말").unwrap();
        edit_note(&conn, notes[2].id, "").unwrap();
        mark_seen(&conn, &[notes[0].id]).unwrap();
        assert!(unseen(&conn).unwrap().is_empty());
        assert_eq!(
            get(&conn, id).unwrap(),
            "- 표 형식 선호\n- 반말 금지, 존댓말"
        );
    }

    #[test]
    fn 회사_지침은_모든_실행에_한_번만_붙는다() {
        let db = Db::open_in_memory().unwrap();
        let conn = db.conn().unwrap();
        let base = RunConfig {
            system_append: "역할".into(),
            ..test_config()
        };
        assert_eq!(
            with_company_rules(&conn, &base).unwrap().system_append,
            "역할"
        );
        set_company_rules(&conn, "  회사명은 미피스  ").unwrap();
        let c = with_company_rules(&conn, &base).unwrap();
        assert!(
            c.system_append.starts_with("역할\n\n## 회사 지침")
                && c.system_append.ends_with("회사명은 미피스")
        );
        let again = with_company_rules(&conn, &c).unwrap();
        assert_eq!(again.system_append, c.system_append, "중복으로 붙지 않음");
        let empty = RunConfig {
            system_append: String::new(),
            ..test_config()
        };
        assert!(
            with_company_rules(&conn, &empty)
                .unwrap()
                .system_append
                .starts_with("## 회사 지침")
        );
        assert!(set_company_rules(&conn, &"가".repeat(MAX_COMPANY_CHARS + 1)).is_err());
    }

    fn test_config() -> RunConfig {
        let db = Db::open_in_memory().unwrap();
        let conn = db.conn().unwrap();
        let p = crate::project::upsert(&conn, std::env::temp_dir().as_path()).unwrap();
        crate::pm::run_config(&p, &agent::ensure_pm(&conn).unwrap())
    }

    #[test]
    fn 기억할_점_추출() {
        let report = "## 작업 보고\n- 결과: 완료\n- 요약: 고침\n\n## 기억할 점\n- 보고서는 표 형식을 선호함\n- 날짜는 YYYY-MM-DD\n\n다른 문단";
        assert_eq!(
            extract(report),
            vec!["보고서는 표 형식을 선호함", "날짜는 YYYY-MM-DD"]
        );
        let inline = "## 작업 보고\n- 결과: 완료\n- 기억할 점: 고객사 이름은 영문 표기\n";
        assert_eq!(extract(inline), vec!["고객사 이름은 영문 표기"]);
        assert!(extract("## 기억할 점\n- 없음\n").is_empty());
        assert!(extract("기억할 점 없이 끝난 보고").is_empty());
    }

    #[test]
    fn 합치기_중복제외_길이상한() {
        let m = merge("- a", &["a".into(), "b".into()]);
        assert_eq!(m, "- a\n- b");
        let long: Vec<String> = (0..300)
            .map(|i| format!("항목 {i} 내용이 조금 긴 기억"))
            .collect();
        let m = merge("", &long);
        assert!(m.chars().count() <= MAX_MEMORY_CHARS);
        assert!(
            m.ends_with("항목 299 내용이 조금 긴 기억"),
            "최근 것이 남는다"
        );
    }
}
