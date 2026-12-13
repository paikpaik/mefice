use rusqlite::Connection;

use crate::error::AppResult;

/// 순차 마이그레이션 목록. 인덱스+1 이 `PRAGMA user_version` 값이 된다.
/// 이미 배포된 항목은 절대 수정하지 말고 새 항목을 뒤에 추가한다.
const MIGRATIONS: &[&str] = &[
    // v1: 앱 설정, 프로젝트
    r#"
    CREATE TABLE settings (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL
    );

    CREATE TABLE projects (
        id             INTEGER PRIMARY KEY AUTOINCREMENT,
        path           TEXT    NOT NULL UNIQUE,
        name           TEXT    NOT NULL,
        instructions   TEXT    NOT NULL DEFAULT '',
        created_at     INTEGER NOT NULL,
        updated_at     INTEGER NOT NULL,
        last_opened_at INTEGER NOT NULL
    );
    "#,
    // v2: 에이전트, 작업, 실행, 실행 이벤트, 승인 (2단계: 런타임 어댑터와 직접 실행)
    r#"
    CREATE TABLE agents (
        id              INTEGER PRIMARY KEY AUTOINCREMENT,
        name            TEXT    NOT NULL,
        role            TEXT    NOT NULL,
        instructions    TEXT    NOT NULL DEFAULT '',
        model           TEXT,
        effort          TEXT,
        permission_mode TEXT    NOT NULL DEFAULT 'default',
        tools           TEXT    NOT NULL DEFAULT '[]',
        color           TEXT    NOT NULL DEFAULT '#3a6df0',
        created_at      INTEGER NOT NULL,
        updated_at      INTEGER NOT NULL,
        archived_at     INTEGER
    );

    CREATE TABLE tasks (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id INTEGER NOT NULL REFERENCES projects(id),
        agent_id   INTEGER NOT NULL REFERENCES agents(id),
        parent_id  INTEGER REFERENCES tasks(id),
        mode       TEXT    NOT NULL DEFAULT 'direct',
        title      TEXT    NOT NULL,
        prompt     TEXT    NOT NULL,
        created_at INTEGER NOT NULL
    );
    CREATE INDEX idx_tasks_project ON tasks(project_id, id);

    CREATE TABLE runs (
        id                INTEGER PRIMARY KEY AUTOINCREMENT,
        task_id           INTEGER NOT NULL REFERENCES tasks(id),
        agent_id          INTEGER NOT NULL REFERENCES agents(id),
        attempt           INTEGER NOT NULL,
        status            TEXT    NOT NULL,
        prompt            TEXT    NOT NULL,
        resume_session_id TEXT,
        session_id        TEXT,
        config_snapshot   TEXT    NOT NULL,
        cwd               TEXT    NOT NULL,
        pid               INTEGER,
        exit_code         INTEGER,
        error             TEXT,
        created_at        INTEGER NOT NULL,
        started_at        INTEGER,
        ended_at          INTEGER
    );
    CREATE INDEX idx_runs_task ON runs(task_id, id);
    CREATE INDEX idx_runs_status ON runs(status);

    CREATE TABLE run_events (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id     INTEGER NOT NULL REFERENCES runs(id),
        seq        INTEGER NOT NULL,
        kind       TEXT    NOT NULL,
        payload    TEXT    NOT NULL,
        created_at INTEGER NOT NULL,
        UNIQUE (run_id, seq)
    );

    CREATE TABLE approvals (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id      INTEGER NOT NULL REFERENCES runs(id),
        request_id  TEXT    NOT NULL,
        tool_name   TEXT    NOT NULL,
        tool_input  TEXT    NOT NULL,
        description TEXT,
        status      TEXT    NOT NULL DEFAULT 'pending',
        created_at  INTEGER NOT NULL,
        decided_at  INTEGER
    );
    CREATE INDEX idx_approvals_run ON approvals(run_id, status);
    "#,
    // v3: 사용량 (3단계: 이벤트·이력·사용량)
    r#"
    ALTER TABLE runs ADD COLUMN role TEXT NOT NULL DEFAULT 'worker';
    ALTER TABLE runs ADD COLUMN auth_kind TEXT;

    -- 턴마다 1행. source: reported(세션 누적 차이, 내부 호출 포함)
    --                    partial(턴 사용량만, 내부 호출 제외)
    --                    unavailable(런타임이 수치를 주지 않음)
    CREATE TABLE usage_records (
        id                        INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id                    INTEGER NOT NULL REFERENCES runs(id),
        session_id                TEXT,
        role                      TEXT    NOT NULL,
        source                    TEXT    NOT NULL,
        input_tokens              INTEGER,
        output_tokens             INTEGER,
        cache_read_tokens         INTEGER,
        cache_creation_tokens     INTEGER,
        cost_usd                  REAL,
        cum_input_tokens          INTEGER,
        cum_output_tokens         INTEGER,
        cum_cache_read_tokens     INTEGER,
        cum_cache_creation_tokens INTEGER,
        cum_cost_usd              REAL,
        models                    TEXT,
        created_at                INTEGER NOT NULL
    );
    CREATE INDEX idx_usage_run ON usage_records(run_id);
    CREATE INDEX idx_usage_session ON usage_records(session_id, id);
    CREATE INDEX idx_usage_created ON usage_records(created_at);
    "#,
    // v4: PM과 단일 위임 (4단계)
    r#"
    -- pm | worker. PM은 프로젝트당 1명, 위임 대상에서 제외
    ALTER TABLE agents ADD COLUMN kind TEXT NOT NULL DEFAULT 'worker';
    -- 위임 작업 명세 (목표·범위·입력·완료 조건 JSON)
    ALTER TABLE tasks ADD COLUMN spec TEXT;
    CREATE INDEX idx_tasks_parent ON tasks(parent_id);

    -- PM 대화. 목표(goal) = mode 'pm'인 Task 하나
    CREATE TABLE messages (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id   INTEGER NOT NULL REFERENCES projects(id),
        goal_task_id INTEGER NOT NULL REFERENCES tasks(id),
        author       TEXT    NOT NULL,   -- user | pm | system
        text         TEXT    NOT NULL,
        payload      TEXT,               -- PM 결정 JSON 등
        run_id       INTEGER REFERENCES runs(id),
        created_at   INTEGER NOT NULL
    );
    CREATE INDEX idx_messages_goal ON messages(goal_task_id, id);
    "#,
    // v5: 의존성 · 병렬 실행 · worktree (5단계)
    r#"
    -- worktree: 작업별 Git worktree에서 실행 / none: 프로젝트 폴더에서 실행
    ALTER TABLE tasks ADD COLUMN isolation TEXT NOT NULL DEFAULT 'none';
    -- 같은 PM 결정(계획)에서 나온 작업 묶음. 모두 끝나면 PM에게 한 번에 보고
    ALTER TABLE tasks ADD COLUMN plan_run_id INTEGER REFERENCES runs(id);
    -- 사용자 통합 상태: none | merged | discarded (모델 실행 완료와 구분, 스펙 9장)
    ALTER TABLE tasks ADD COLUMN integration TEXT NOT NULL DEFAULT 'none';

    CREATE TABLE task_dependencies (
        task_id    INTEGER NOT NULL REFERENCES tasks(id),
        depends_on INTEGER NOT NULL REFERENCES tasks(id),
        reason     TEXT,  -- planned(PM 지정) | overlap(경로 겹침) | no_isolation(격리 불가)
        PRIMARY KEY (task_id, depends_on)
    );

    CREATE TABLE workspaces (
        task_id      INTEGER PRIMARY KEY REFERENCES tasks(id),
        path         TEXT    NOT NULL,
        branch       TEXT    NOT NULL,
        base_commit  TEXT    NOT NULL,
        base_ref     TEXT,            -- 생성 시점 사용자 브랜치 또는 선행 작업 브랜치
        head_commit  TEXT,            -- 마지막 스냅샷 커밋
        merged_commit TEXT,
        created_at   INTEGER NOT NULL,
        removed_at   INTEGER
    );
    "#,
    // v6: 고용 프로필 (6단계: 외형·자리·전문 분야·수행 능력·작업 범위·제한)
    r#"
    ALTER TABLE agents ADD COLUMN profile TEXT NOT NULL DEFAULT '{}';
    "#,
    // v7: 대화 화면 (A단계 1번) — 승인 요청의 런타임 제안 (세션 허용에 사용)
    r#"
    ALTER TABLE approvals ADD COLUMN suggestions TEXT;
    "#,
    // v8: 대화 보완 (A단계 1-b) — 큐에서 시작할 Run의 첨부 이미지 (보낸 뒤 비움)
    r#"
    ALTER TABLE runs ADD COLUMN attachments TEXT;
    "#,
    // v9: 대화 되돌리기 (A단계 3번) — 응답 전후 기록
    r#"
    CREATE TABLE checkpoints (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        task_id       INTEGER NOT NULL REFERENCES tasks(id),
        run_id        INTEGER NOT NULL REFERENCES runs(id),
        project_id    INTEGER NOT NULL REFERENCES projects(id),
        before_commit TEXT    NOT NULL,
        after_commit  TEXT    NOT NULL,
        files         TEXT    NOT NULL,
        created_at    INTEGER NOT NULL,
        restored_at   INTEGER
    );
    CREATE INDEX idx_checkpoints_task ON checkpoints(task_id);
    "#,
    // v10: 팀원 업무 기억 (A단계 5번)
    r#"
    ALTER TABLE agents ADD COLUMN memory TEXT NOT NULL DEFAULT '';
    "#,
    // v11: 새로 기억한 것 알림 (S2). 사장이 확인하면 seen_at을 채운다.
    r#"
    CREATE TABLE memory_notes (
        id         INTEGER PRIMARY KEY,
        agent_id   INTEGER NOT NULL REFERENCES agents(id),
        text       TEXT    NOT NULL,
        task_id    INTEGER REFERENCES tasks(id),
        created_at INTEGER NOT NULL,
        seen_at    INTEGER
    );
    CREATE INDEX idx_memory_notes_unseen ON memory_notes(seen_at);
    "#,
    // v12: 이슈 보드 (S7). draft → backlog → in_progress → in_review → done | canceled
    r#"
    CREATE TABLE issues (
        id             INTEGER PRIMARY KEY,
        project_id     INTEGER NOT NULL REFERENCES projects(id),
        number         INTEGER,          -- 등록할 때 매긴다 (초안은 없음)
        title          TEXT    NOT NULL,
        body           TEXT    NOT NULL DEFAULT '',
        approach       TEXT    NOT NULL DEFAULT '',
        done_criteria  TEXT    NOT NULL DEFAULT '',
        paths          TEXT    NOT NULL DEFAULT '[]',
        size           TEXT    NOT NULL DEFAULT 'medium',
        estimate_min   INTEGER,
        estimate_max   INTEGER,
        agent_id       INTEGER REFERENCES agents(id),
        assign_reason  TEXT    NOT NULL DEFAULT '',
        status         TEXT    NOT NULL DEFAULT 'draft',
        draft_task_id  INTEGER REFERENCES tasks(id),
        task_id        INTEGER REFERENCES tasks(id),
        created_at     INTEGER NOT NULL,
        updated_at     INTEGER NOT NULL,
        started_at     INTEGER,
        done_at        INTEGER,
        UNIQUE (project_id, number)
    );
    CREATE INDEX idx_issues_project ON issues(project_id, status);
    "#,
    // v13: 반복 업무 (S6)
    r#"
    CREATE TABLE routines (
        id           INTEGER PRIMARY KEY,
        project_id   INTEGER NOT NULL REFERENCES projects(id),
        title        TEXT    NOT NULL,
        prompt       TEXT    NOT NULL,
        agent_id     INTEGER REFERENCES agents(id),  -- NULL이면 팀에게(PM)
        schedule     TEXT    NOT NULL,               -- JSON {kind, weekday, day, hour, minute}
        enabled      INTEGER NOT NULL DEFAULT 1,
        next_run_at  INTEGER,
        last_run_at  INTEGER,
        last_task_id INTEGER REFERENCES tasks(id),
        created_at   INTEGER NOT NULL,
        updated_at   INTEGER NOT NULL
    );
    CREATE INDEX idx_routines_due ON routines(enabled, next_run_at);
    "#,
    // v14: 프로젝트 목록에서 빼기 (기록은 남기고 숨긴다. 같은 폴더를 다시 열면 돌아온다)
    r#"
    ALTER TABLE projects ADD COLUMN hidden_at INTEGER;
    "#,
];

pub fn migrate(conn: &mut Connection) -> AppResult<()> {
    let current: usize =
        conn.pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))? as usize;

    for (idx, sql) in MIGRATIONS.iter().enumerate().skip(current) {
        let version = idx + 1;
        let tx = conn.transaction()?;
        tx.execute_batch(sql)?;
        tx.pragma_update(None, "user_version", version as i64)?;
        tx.commit()?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 마이그레이션은_멱등이다() {
        let mut conn = Connection::open_in_memory().unwrap();
        migrate(&mut conn).unwrap();
        migrate(&mut conn).unwrap();
        let v: i64 = conn
            .pragma_query_value(None, "user_version", |r| r.get(0))
            .unwrap();
        assert_eq!(v as usize, MIGRATIONS.len());
    }
}
