//! 프론트엔드에 노출되는 Tauri 명령 경계.
//! 스펙 10장: 임의 셸 실행은 노출하지 않고, 허용된 동작만 여기서 정의한다.

use std::sync::Arc;

use rusqlite::Connection;
use serde::Serialize;
use tauri::State;

use crate::agent::{self, Agent, AgentInput};
use crate::db::Db;
use crate::env_check::{self, EnvironmentReport};
use crate::error::{AppError, AppResult};
use crate::executor::Executor;
use crate::pm::{self, Message};
use crate::project::{self, Project, ProjectView};
use crate::runtime::RateLimitSnapshot;
use crate::settings::{self, AppSettings};
use crate::task::{self, Approval, Run, StoredEvent, Task, TaskSummary};
use crate::usage;
use crate::workspace;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppState {
    pub settings: AppSettings,
    pub project: Option<ProjectView>,
}

/// Git 검사 등 블로킹 작업을 비동기 런타임 밖에서 수행한다.
async fn blocking<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> AppResult<T> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| AppError::Internal(e.to_string()))
}

async fn view(project: Project) -> AppResult<ProjectView> {
    blocking(move || project::to_view(project)).await
}

/// 앱 시작 시 호출: 저장된 설정과 마지막 프로젝트를 복원한다.
#[tauri::command]
pub async fn get_app_state(db: State<'_, Db>) -> AppResult<AppState> {
    let (settings, project) = {
        let conn = db.conn()?;
        let settings = settings::load(&conn)?;
        let project = match settings::current_project_id(&conn)? {
            Some(id) => project::get(&conn, id)?,
            None => None,
        };
        (settings, project)
    };
    let project = match project {
        Some(p) => Some(view(p).await?),
        None => None,
    };
    Ok(AppState { settings, project })
}

/// 폴더를 열어 현재 프로젝트로 지정한다. 폴더 내용은 읽기만 하고 수정하지 않는다.
#[tauri::command]
pub async fn open_project(db: State<'_, Db>, path: String) -> AppResult<ProjectView> {
    let path = project::normalize_path(&path)?;
    let project = {
        let conn = db.conn()?;
        let p = project::upsert(&conn, &path)?;
        settings::set_current_project_id(&conn, p.id)?;
        p
    };
    view(project).await
}

/// 프로젝트 전환 메뉴: 등록된 프로젝트와 각각의 확인 요청·진행·적용 대기 수
#[tauri::command]
pub async fn list_projects(db: State<'_, Db>) -> AppResult<Vec<project::ProjectSummary>> {
    let conn = db.conn()?;
    let current = settings::current_project_id(&conn)?;
    project::list_summaries(&conn, current)
}

/// 등록된 프로젝트로 전환한다 (폴더 선택 창 없이)
#[tauri::command]
pub async fn switch_project(db: State<'_, Db>, id: i64) -> AppResult<ProjectView> {
    let project = {
        let conn = db.conn()?;
        let p = project::get(&conn, id)?.ok_or_else(|| AppError::NotFound(format!("프로젝트 #{id}")))?;
        if !std::path::Path::new(&p.path).is_dir() {
            return Err(AppError::InvalidInput(format!(
                "폴더를 찾을 수 없어요: {}. 옮겼다면 '다른 폴더 열기'로 새 위치를 열어 주세요",
                p.path
            )));
        }
        let p = project::touch(&conn, id)?;
        settings::set_current_project_id(&conn, id)?;
        p
    };
    view(project).await
}

#[tauri::command]
pub async fn rename_project(db: State<'_, Db>, id: i64, name: String) -> AppResult<()> {
    project::rename(&*db.conn()?, id, &name).map(|_| ())
}

/// 목록에서 빼기 (기록은 남음). 지금 열린 프로젝트는 뺄 수 없다
#[tauri::command]
pub async fn hide_project(db: State<'_, Db>, id: i64) -> AppResult<()> {
    let conn = db.conn()?;
    if settings::current_project_id(&conn)? == Some(id) {
        return Err(AppError::InvalidInput(
            "지금 열린 프로젝트는 뺄 수 없어요. 다른 프로젝트로 바꾼 뒤 빼 주세요".into(),
        ));
    }
    project::hide(&conn, id)
}

/// Git 상태 등을 다시 읽는다.
#[tauri::command]
pub async fn refresh_project(db: State<'_, Db>, id: i64) -> AppResult<ProjectView> {
    let project = {
        let conn = db.conn()?;
        project::get(&conn, id)?.ok_or_else(|| AppError::NotFound(format!("프로젝트 #{id}")))?
    };
    view(project).await
}

#[tauri::command]
pub async fn update_project_instructions(
    db: State<'_, Db>,
    id: i64,
    instructions: String,
) -> AppResult<Project> {
    let conn = db.conn()?;
    project::update_instructions(&conn, id, &instructions)
}

#[tauri::command]
pub async fn update_settings(db: State<'_, Db>, settings: AppSettings) -> AppResult<AppSettings> {
    let conn = db.conn()?;
    settings::save(&conn, &settings)?;
    settings::load(&conn)
}

#[tauri::command]
pub async fn check_environment() -> AppResult<EnvironmentReport> {
    blocking(env_check::check_environment).await
}

// ---------- 에이전트 ----------

#[tauri::command]
pub async fn list_agents(db: State<'_, Db>) -> AppResult<Vec<Agent>> {
    let conn = db.conn()?;
    // PM은 항상 팀에 있다 (모델 등 설정을 첫 대화 전에 바꿀 수 있도록). 생성·대기에 토큰은 들지 않는다.
    agent::ensure_pm(&conn)?;
    agent::assign_missing_desks(&conn)?;
    agent::list(&conn)
}

#[tauri::command]
pub async fn create_agent(db: State<'_, Db>, input: AgentInput) -> AppResult<Agent> {
    agent::create(&*db.conn()?, &input)
}

#[tauri::command]
pub async fn update_agent(db: State<'_, Db>, id: i64, input: AgentInput) -> AppResult<Agent> {
    agent::update(&*db.conn()?, id, &input)
}

#[tauri::command]
pub async fn archive_agent(db: State<'_, Db>, id: i64) -> AppResult<()> {
    agent::archive(&*db.conn()?, id)
}

// ---------- 작업·실행 (직접 실행 모드) ----------

fn current_project(conn: &Connection) -> AppResult<Project> {
    let id = settings::current_project_id(conn)?
        .ok_or_else(|| AppError::InvalidInput("먼저 프로젝트를 여세요".into()))?;
    project::get(conn, id)?.ok_or_else(|| AppError::NotFound(format!("프로젝트 #{id}")))
}

fn summary(conn: &Connection, task: Task) -> AppResult<TaskSummary> {
    let agent_name = agent::get(conn, task.agent_id)?.name;
    let latest_run = task::latest_run(conn, task.id)?;
    let depends_on = task::dependencies(conn, task.id)?;
    Ok(TaskSummary {
        task,
        agent_name,
        latest_run,
        depends_on,
    })
}

/// 특정 에이전트에게 바로 작업을 맡긴다 (스펙 4.6 직접 실행 모드).
#[tauri::command]
pub async fn start_direct_task(
    db: State<'_, Db>,
    executor: State<'_, Arc<Executor>>,
    agent_id: i64,
    prompt: String,
    isolated: Option<bool>,
) -> AppResult<TaskSummary> {
    let result = {
        let conn = db.conn()?;
        let project = current_project(&conn)?;
        let agent = agent::get(&conn, agent_id)?;
        if agent.is_pm() {
            return Err(AppError::InvalidInput(
                "PM에게는 PM 채팅으로 요청하세요".into(),
            ));
        }
        let task = task::create_task(&conn, project.id, agent.id, &prompt)?;
        // 기본값: 파일을 바꿀 수 있는 에이전트이고 Git 격리가 가능하면 worktree에서 실행
        let want = isolated.unwrap_or(true) && agent.can_write();
        if want && crate::git::can_isolate(std::path::Path::new(&project.path)) {
            task::set_isolation(&conn, task.id, task::ISOLATION_WORKTREE)?;
        }
        let task = task::get_task(&conn, task.id)?;
        // 직접 맡긴 일은 규모를 모르므로 "모두" 설정일 때만 중간 확인
        let mut cfg = pm::run_config(&project, &agent);
        pm::apply_check_in(&conn, &mut cfg, &agent, None)?;
        task::create_run_with_role(
            &conn,
            task::NewRun {
                task_id: task.id,
                agent_id: agent.id,
                prompt: &prompt,
                resume_session_id: None,
                config: &cfg,
                cwd: &project.path,
            },
            agent.usage_role(),
        )?;
        summary(&conn, task)?
    };
    executor.pump();
    Ok(result)
}

/// 같은 작업을 새 세션으로 다시 실행한다.
#[tauri::command]
pub async fn rerun_task(
    db: State<'_, Db>,
    executor: State<'_, Arc<Executor>>,
    task_id: i64,
) -> AppResult<Run> {
    let run = new_run_for_task(&db, task_id, None)?;
    executor.pump();
    Ok(run)
}

/// 끝난 작업의 세션을 이어서 추가 지시한다 (런타임 세션 재개).
#[tauri::command]
pub async fn continue_task(
    db: State<'_, Db>,
    executor: State<'_, Arc<Executor>>,
    task_id: i64,
    prompt: String,
) -> AppResult<Run> {
    let run = new_run_for_task(&db, task_id, Some(prompt))?;
    executor.pump();
    Ok(run)
}

fn new_run_for_task(db: &Db, task_id: i64, follow_up: Option<String>) -> AppResult<Run> {
    let conn = db.conn()?;
    let task = task::get_task(&conn, task_id)?;
    let project = project::get(&conn, task.project_id)?
        .ok_or_else(|| AppError::NotFound(format!("프로젝트 #{}", task.project_id)))?;
    let agent = agent::get(&conn, task.agent_id)?;
    let latest = task::latest_run(&conn, task_id)?;
    if latest.as_ref().is_some_and(|r| !r.status.is_terminal()) {
        return Err(AppError::InvalidInput(
            "이 작업은 아직 실행 중입니다".into(),
        ));
    }
    // 병합·폐기 후 다시 실행하면 새 결과가 생기므로 통합 상태를 되돌린다
    if task.integration != "none" {
        task::set_integration(&conn, task_id, "none")?;
    }
    let (prompt, resume) = match &follow_up {
        Some(p) => {
            if p.trim().is_empty() {
                return Err(AppError::InvalidInput("지시 내용을 입력하세요".into()));
            }
            let session = latest
                .as_ref()
                .and_then(|r| r.session_id.clone())
                .ok_or_else(|| {
                    AppError::InvalidInput("이어갈 세션이 없습니다. 재실행하세요".into())
                })?;
            (p.as_str(), Some(session))
        }
        None => (task.prompt.as_str(), None),
    };
    // PM 목표를 작업 화면에서 이어서·다시 실행해도 PM Run으로 기록된다 (결정 처리·사용량 구분)
    task::create_run_with_role(
        &conn,
        task::NewRun {
            task_id,
            agent_id: agent.id,
            prompt,
            resume_session_id: resume.as_deref(),
            config: &pm::run_config(&project, &agent),
            cwd: &project.path,
        },
        agent.usage_role(),
    )
}

#[tauri::command]
pub async fn list_tasks(db: State<'_, Db>) -> AppResult<Vec<TaskSummary>> {
    let conn = db.conn()?;
    let project = current_project(&conn)?;
    task::list_tasks(&conn, project.id)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskDetail {
    #[serde(flatten)]
    pub summary: TaskSummary,
    pub runs: Vec<Run>,
}

#[tauri::command]
pub async fn get_task_detail(db: State<'_, Db>, task_id: i64) -> AppResult<TaskDetail> {
    let conn = db.conn()?;
    let task = task::get_task(&conn, task_id)?;
    let runs = task::list_runs(&conn, task_id)?;
    Ok(TaskDetail {
        summary: summary(&conn, task)?,
        runs,
    })
}

#[tauri::command]
pub async fn get_run_events(db: State<'_, Db>, run_id: i64) -> AppResult<Vec<StoredEvent>> {
    task::list_events(&*db.conn()?, run_id)
}

#[tauri::command]
pub async fn get_pending_approvals(db: State<'_, Db>, run_id: i64) -> AppResult<Vec<Approval>> {
    task::pending_approvals(&*db.conn()?, run_id)
}

/// 실행 중인 Run에 추가 지시를 보낸다.
#[tauri::command]
pub async fn send_run_message(
    executor: State<'_, Arc<Executor>>,
    run_id: i64,
    text: String,
) -> AppResult<()> {
    executor.send_message(run_id, text).await
}

#[tauri::command]
pub async fn cancel_run(executor: State<'_, Arc<Executor>>, run_id: i64) -> AppResult<()> {
    executor.cancel(run_id)
}

#[tauri::command]
pub async fn respond_approval(
    executor: State<'_, Arc<Executor>>,
    approval_id: i64,
    allow: bool,
) -> AppResult<()> {
    executor.respond_approval(approval_id, allow)
}

// ---------- 사용량 (3단계) ----------

/// 현재 프로젝트 사용량 요약. `since_ms`(epoch ms) 이후만 집계, 없으면 전체 기간.
#[tauri::command]
pub async fn get_usage_summary(
    db: State<'_, Db>,
    since_ms: Option<i64>,
) -> AppResult<usage::UsageSummary> {
    let conn = db.conn()?;
    let project = current_project(&conn)?;
    usage::summary(&conn, project.id, since_ms)
}

#[tauri::command]
pub async fn get_task_usage(db: State<'_, Db>, task_id: i64) -> AppResult<Vec<usage::RunUsage>> {
    usage::task_usage(&*db.conn()?, task_id)
}

/// 마지막으로 관측한 구독 한도 사용률 (계정 전체, Mefice 외 사용 포함)
#[tauri::command]
pub async fn get_rate_limit(db: State<'_, Db>) -> AppResult<Option<RateLimitSnapshot>> {
    usage::load_rate_limit(&*db.conn()?)
}

// ---------- PM (4단계) ----------

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GoalSummary {
    #[serde(flatten)]
    pub summary: TaskSummary,
    pub last_message: Option<Message>,
    /// 진행 중인 위임 작업 수
    pub active_children: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GoalDetail {
    #[serde(flatten)]
    pub summary: TaskSummary,
    pub messages: Vec<Message>,
    pub children: Vec<TaskSummary>,
    /// 역할별 사용량 (PM 추가 사용량 확인용, 스펙 13장)
    pub usage_by_role: Vec<usage::Grouped>,
}

fn goal_summary(conn: &Connection, goal: Task) -> AppResult<GoalSummary> {
    let children = task::list_children(conn, goal.id)?;
    let mut active_children = 0;
    for c in &children {
        if task::latest_run(conn, c.id)?.is_some_and(|r| !r.status.is_terminal()) {
            active_children += 1;
        }
    }
    let last_message = pm::last_message(conn, goal.id)?;
    Ok(GoalSummary {
        summary: summary(conn, goal)?,
        last_message,
        active_children,
    })
}

#[tauri::command]
pub async fn list_goals(db: State<'_, Db>) -> AppResult<Vec<GoalSummary>> {
    let conn = db.conn()?;
    let project = current_project(&conn)?;
    pm::list_goals(&conn, project.id)?
        .into_iter()
        .map(|g| goal_summary(&conn, g))
        .collect()
}

#[tauri::command]
pub async fn get_goal(db: State<'_, Db>, goal_id: i64) -> AppResult<GoalDetail> {
    let conn = db.conn()?;
    let goal = task::get_task(&conn, goal_id)?;
    if goal.mode != task::MODE_PM {
        return Err(AppError::InvalidInput("PM 목표가 아닙니다".into()));
    }
    let children = task::list_children(&conn, goal_id)?
        .into_iter()
        .map(|c| summary(&conn, c))
        .collect::<AppResult<_>>()?;
    Ok(GoalDetail {
        messages: pm::list_messages(&conn, goal_id)?,
        usage_by_role: usage::goal_usage(&conn, goal_id)?,
        summary: summary(&conn, goal)?,
        children,
    })
}

/// PM에게 메시지를 보낸다. `goal_id`가 없으면 새 목표를 시작한다.
#[tauri::command]
pub async fn pm_send(
    db: State<'_, Db>,
    executor: State<'_, Arc<Executor>>,
    goal_id: Option<i64>,
    text: String,
) -> AppResult<i64> {
    if text.trim().is_empty() {
        return Err(AppError::InvalidInput("메시지를 입력하세요".into()));
    }
    let (goal_id, delivery, msg) = {
        let conn = db.conn()?;
        let project = current_project(&conn)?;
        match goal_id {
            None => {
                let (goal, msg, _run) = pm::start_goal(&conn, &project, &text)?;
                (goal.id, pm::Delivery::Queued, msg)
            }
            Some(id) => {
                let goal = task::get_task(&conn, id)?;
                let prompt = pm::user_followup_prompt(&conn, &text)?;
                let delivery = pm::deliver_to_pm(&conn, &project, &goal, prompt)?;
                let msg = pm::add_message(&conn, &goal, "user", &text, None, None)?;
                (goal.id, delivery, msg)
            }
        }
    };
    executor.emit_message(&msg);
    match delivery {
        pm::Delivery::Queued => executor.pump(),
        pm::Delivery::SendTo { run_id, prompt } => executor.send_message(run_id, prompt).await?,
    }
    Ok(goal_id)
}

// ---------- 작업 공간 · 통합 (5단계) ----------

/// git 등 블로킹 작업을 DB와 함께 별도 스레드에서 실행
async fn with_db_blocking<T: Send + 'static>(
    app: tauri::AppHandle,
    f: impl FnOnce(&Connection) -> AppResult<T> + Send + 'static,
) -> AppResult<T> {
    use tauri::Manager;
    blocking(move || {
        let db = app.state::<Db>();
        let conn = db.inner().conn()?;
        f(&conn)
    })
    .await?
}

/// 변경 내역과 병합 가능 여부 (충돌·미커밋 겹침 사전 확인 포함, 작업 트리 변경 없음)
#[tauri::command]
pub async fn get_task_diff(app: tauri::AppHandle, task_id: i64) -> AppResult<workspace::TaskDiff> {
    with_db_blocking(app, move |c| workspace::diff(c, task_id)).await
}

/// 결과 보고서: 작업별 바뀐 파일
#[tauri::command]
pub async fn get_report_tasks(
    app: tauri::AppHandle,
    task_ids: Vec<i64>,
) -> AppResult<Vec<crate::report::ReportTask>> {
    with_db_blocking(app, move |c| crate::report::tasks(c, &task_ids)).await
}

/// 결과 보고서: 작업 결과 파일 미리보기 (따로 작업한 경우 적용 전 결과 기준)
#[tauri::command]
pub async fn read_report_file(
    app: tauri::AppHandle,
    task_id: i64,
    path: String,
) -> AppResult<crate::report::FilePreview> {
    with_db_blocking(app, move |c| crate::report::read_file(c, task_id, &path)).await
}

/// 사용자 현재 브랜치에 병합 (사용자 확정 시에만 호출)
#[tauri::command]
pub async fn merge_task(app: tauri::AppHandle, task_id: i64) -> AppResult<String> {
    with_db_blocking(app, move |c| workspace::merge(c, task_id)).await
}

/// 작업 결과를 버리고 작업 공간을 정리
#[tauri::command]
pub async fn discard_task_workspace(app: tauri::AppHandle, task_id: i64) -> AppResult<()> {
    with_db_blocking(app, move |c| workspace::discard(c, task_id)).await
}

// ---------- 고용 · 사무실 (6단계) ----------

#[tauri::command]
pub async fn list_templates() -> AppResult<crate::templates::TemplateCatalog> {
    Ok(crate::templates::catalog())
}

/// 사무실 캐릭터 상태 (DB 조회만, 모델 호출 없음)
#[tauri::command]
pub async fn get_office_state(db: State<'_, Db>) -> AppResult<Vec<crate::office::OfficeAgent>> {
    let conn = db.conn()?;
    agent::ensure_pm(&conn)?;
    agent::assign_missing_desks(&conn)?;
    crate::office::office_state(&conn)
}

#[tauri::command]
pub async fn get_agent_overview(
    db: State<'_, Db>,
    agent_id: i64,
) -> AppResult<crate::office::AgentOverview> {
    crate::office::agent_overview(&*db.conn()?, agent_id)
}

// ---------- 앱 수명주기 (7단계) ----------

/// 종료 확인 창용: 진행 중인 실행 목록
#[tauri::command]
pub async fn get_active_runs(db: State<'_, Db>) -> AppResult<Vec<crate::lifecycle::ActiveRunInfo>> {
    crate::lifecycle::active_runs(&*db.conn()?)
}

/// "작업 중단 후 종료": 중단 요청 → 최대 8초 대기 → 남은 프로세스 정리 → 종료
#[tauri::command]
pub async fn confirm_quit(app: tauri::AppHandle) -> AppResult<()> {
    crate::lifecycle::confirm_quit(app).await;
    Ok(())
}

/// "백그라운드에서 계속": 창만 숨기고 작업은 계속 (트레이에서 다시 열 수 있음)
#[tauri::command]
pub async fn keep_running_in_background(app: tauri::AppHandle) -> AppResult<()> {
    crate::lifecycle::hide_main(&app);
    Ok(())
}

// ---------- 대화 (v0.2 A단계 1번) ----------

/// 새 대화를 시작한다. 반환값은 대화 id
#[tauri::command]
pub async fn start_chat(
    db: State<'_, Db>,
    executor: State<'_, Arc<Executor>>,
    text: String,
    options: Option<crate::chat::ChatOptions>,
    images: Option<Vec<crate::runtime::ImageAttachment>>,
) -> AppResult<i64> {
    let id = {
        let conn = db.conn()?;
        let project = current_project(&conn)?;
        let images = images.unwrap_or_default();
        crate::chat::start(
            &conn,
            &project,
            &text,
            &options.unwrap_or_default(),
            &images,
        )?
        .0
        .id
    };
    executor.pump();
    Ok(id)
}

/// 대화에 메시지를 보낸다. 프로세스가 살아 있으면 그대로 전달, 닫혔으면 세션을 이어서 새 실행
#[tauri::command]
pub async fn chat_send(
    db: State<'_, Db>,
    executor: State<'_, Arc<Executor>>,
    chat_id: i64,
    text: String,
    images: Option<Vec<crate::runtime::ImageAttachment>>,
) -> AppResult<()> {
    let images = images.unwrap_or_default();
    let delivery = {
        let conn = db.conn()?;
        let project = current_project(&conn)?;
        crate::chat::deliver(&conn, &project, chat_id, &text, &images)?
    };
    match delivery {
        crate::chat::Delivery::Queued => executor.pump(),
        crate::chat::Delivery::SendTo(run_id) => {
            if executor
                .send_message_with(run_id, text.clone(), images.clone())
                .await
                .is_err()
            {
                // 유휴 종료 직전 등으로 전달 못 하면 세션을 이어서 새 실행
                {
                    let conn = db.conn()?;
                    let project = current_project(&conn)?;
                    let t = task::get_task(&conn, chat_id)?;
                    crate::chat::resume_run(&conn, &project, &t, &text, &images)?;
                }
                executor.pump();
            }
        }
    }
    Ok(())
}

/// 현재 응답만 멈춘다 (대화는 유지, Esc)
#[tauri::command]
pub async fn chat_interrupt(
    db: State<'_, Db>,
    executor: State<'_, Arc<Executor>>,
    chat_id: i64,
) -> AppResult<()> {
    let run = task::latest_run(&*db.conn()?, chat_id)?
        .filter(|r| !r.status.is_terminal())
        .ok_or_else(|| AppError::InvalidInput("응답 중이 아닙니다".into()))?;
    if run.status == task::RunStatus::Queued {
        return executor.cancel(run.id);
    }
    executor.interrupt_turn(run.id)
}

/// 대화 설정 변경. 모드는 실행 중인 대화에 즉시 적용, 절약 모드·모델은 다음 실행부터
#[tauri::command]
pub async fn chat_set_options(
    db: State<'_, Db>,
    executor: State<'_, Arc<Executor>>,
    chat_id: i64,
    options: crate::chat::ChatOptions,
) -> AppResult<()> {
    let (before, live) = {
        let conn = db.conn()?;
        let before = crate::chat::options_of(&task::get_task(&conn, chat_id)?);
        (before, crate::chat::set_options(&conn, chat_id, &options)?)
    };
    if let Some(run_id) = live {
        if before.permission_mode != options.permission_mode {
            executor.set_mode(run_id, options.permission_mode.as_cli())?;
        }
        // 모델은 실행 중에도 바로 바꾼다 (비우면 다음 실행부터 기본 모델)
        if before.model != options.model
            && let Some(m) = options.model.as_deref().filter(|m| !m.trim().is_empty())
        {
            executor.set_model(run_id, m)?;
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn list_chats(db: State<'_, Db>) -> AppResult<Vec<crate::chat::ChatSummary>> {
    let conn = db.conn()?;
    let project = current_project(&conn)?;
    crate::chat::list(&conn, project.id)
}

#[tauri::command]
pub async fn get_chat(db: State<'_, Db>, chat_id: i64) -> AppResult<crate::chat::ChatDetail> {
    crate::chat::detail(&*db.conn()?, chat_id)
}

/// 승인·질문·계획에 답한다: allow(이번만) / allow_session(이 세션 동안) / deny
#[tauri::command]
pub async fn decide_approval(
    executor: State<'_, Arc<Executor>>,
    approval_id: i64,
    decision: crate::executor::Decision,
    answers: Option<serde_json::Value>,
    message: Option<String>,
) -> AppResult<()> {
    executor.decide(approval_id, decision, answers, message)
}

/// `@파일` 자동완성: 업무 폴더 파일 중 검색어에 맞는 것 (최대 30개)
#[tauri::command]
pub async fn search_project_files(app: tauri::AppHandle, query: String) -> AppResult<Vec<String>> {
    with_db_blocking(app, move |c| {
        let project = current_project(c)?;
        let files = crate::chat::project_files(std::path::Path::new(&project.path));
        Ok(crate::chat::search_files(&files, &query, 30))
    })
    .await
}

/// 슬래시 명령 목록 (런타임이 알려준 것. 첫 실행 전에는 빈 목록)
#[tauri::command]
pub async fn get_slash_commands(
    executor: State<'_, Arc<Executor>>,
) -> AppResult<Vec<crate::runtime::SlashCommand>> {
    Ok(executor.slash_commands())
}

/// 대화 응답을 응답 전 상태로 되돌린다 (응답 뒤 사용자가 고친 파일은 건너뜀)
#[tauri::command]
pub async fn restore_checkpoint(
    executor: State<'_, Arc<Executor>>,
    checkpoint_id: i64,
) -> AppResult<crate::checkpoint::RestoreResult> {
    executor.restore_checkpoint(checkpoint_id).await
}

/// 알림 시험 (macOS 알림 권한 확인용)
#[tauri::command]
pub async fn send_test_notification(app: tauri::AppHandle) -> AppResult<()> {
    crate::notify::test(&app).map_err(|e| AppError::Internal(format!("알림을 보내지 못했어요: {e}")))
}

// ---------- 반복 업무 (S6) ----------

#[tauri::command]
pub async fn list_routines(db: State<'_, Db>) -> AppResult<Vec<crate::routines::Routine>> {
    let conn = db.conn()?;
    let project = current_project(&conn)?;
    crate::routines::list(&conn, project.id)
}

/// id가 없으면 새로 만들고, 있으면 고친다
#[tauri::command]
pub async fn save_routine(
    db: State<'_, Db>,
    id: Option<i64>,
    input: crate::routines::RoutineInput,
) -> AppResult<crate::routines::Routine> {
    let conn = db.conn()?;
    match id {
        Some(id) => crate::routines::update(&conn, id, &input),
        None => {
            let project = current_project(&conn)?;
            crate::routines::create(&conn, project.id, &input)
        }
    }
}

#[tauri::command]
pub async fn delete_routine(db: State<'_, Db>, id: i64) -> AppResult<()> {
    crate::routines::delete(&*db.conn()?, id)
}

/// 지금 한 번 실행 (이전 회차가 진행 중이면 None)
#[tauri::command]
pub async fn run_routine_now(
    db: State<'_, Db>,
    executor: State<'_, Arc<Executor>>,
    id: i64,
) -> AppResult<Option<i64>> {
    let started = crate::routines::run_once(&*db.conn()?, id)?;
    executor.pump();
    Ok(started)
}

// ---------- 이슈 보드 (S7) ----------

#[tauri::command]
pub async fn get_issue_board(db: State<'_, Db>) -> AppResult<crate::issues::IssueBoard> {
    let conn = db.conn()?;
    let project = current_project(&conn)?;
    crate::issues::board(&conn, project.id)
}

/// 사장의 요청을 PM에게 이슈 초안으로 정리해 달라고 맡긴다 (읽기 전용 실행 1회)
#[tauri::command]
pub async fn request_issue_drafts(
    db: State<'_, Db>,
    executor: State<'_, Arc<Executor>>,
    text: String,
) -> AppResult<i64> {
    let id = {
        let conn = db.conn()?;
        let project = current_project(&conn)?;
        crate::issues::request_drafts(&conn, &project, &text)?.id
    };
    executor.pump();
    Ok(id)
}

#[tauri::command]
pub async fn update_issue(
    db: State<'_, Db>,
    id: i64,
    input: crate::issues::IssueInput,
) -> AppResult<crate::issues::Issue> {
    crate::issues::update(&*db.conn()?, id, &input)
}

#[tauri::command]
pub async fn register_issues(db: State<'_, Db>, ids: Vec<i64>) -> AppResult<Vec<crate::issues::Issue>> {
    crate::issues::register(&*db.conn()?, &ids)
}

/// PM 정리 없이 적은 그대로 바로 등록한다 (모델 호출 없음)
#[tauri::command]
pub async fn create_issue(db: State<'_, Db>, text: String) -> AppResult<crate::issues::Issue> {
    let conn = db.conn()?;
    let project = current_project(&conn)?;
    crate::issues::create_direct(&conn, project.id, &text)
}

/// 대기 이슈를 대화로 직접 작업한다 (이슈 브랜치에서). 대화 id를 돌려준다
#[tauri::command]
pub async fn start_issue_chat(
    db: State<'_, Db>,
    executor: State<'_, Arc<Executor>>,
    id: i64,
) -> AppResult<i64> {
    let chat_id = {
        let conn = db.conn()?;
        let project = current_project(&conn)?;
        crate::issues::start_chat(&conn, &project, id)?
    };
    executor.pump();
    Ok(chat_id)
}

/// 대화로 작업한 이슈를 확인 대기로 넘긴다. 쉬고 있는 대화 프로세스는 닫아 변경을 브랜치에 고정한다
#[tauri::command]
pub async fn submit_issue_review(
    db: State<'_, Db>,
    executor: State<'_, Arc<Executor>>,
    id: i64,
) -> AppResult<crate::issues::Issue> {
    let (issue, idle_run) = crate::issues::submit_review(&*db.conn()?, id)?;
    if let Some(run_id) = idle_run {
        executor.close_idle_chat(run_id);
    }
    Ok(issue)
}

#[tauri::command]
pub async fn delete_issue(db: State<'_, Db>, id: i64) -> AppResult<()> {
    crate::issues::delete(&*db.conn()?, id)
}

/// 대기 이슈들을 시작한다. 하나가 실패해도 나머지는 시작하고, 실패 사유를 모아 돌려준다
#[tauri::command]
pub async fn start_issues(
    db: State<'_, Db>,
    executor: State<'_, Arc<Executor>>,
    ids: Vec<i64>,
) -> AppResult<Vec<String>> {
    let errors = {
        let conn = db.conn()?;
        let project = current_project(&conn)?;
        ids.iter()
            .filter_map(|&id| crate::issues::start(&conn, &project, id).err())
            .map(|e| e.to_string())
            .collect::<Vec<_>>()
    };
    executor.pump();
    Ok(errors)
}

#[tauri::command]
pub async fn set_issue_status(
    db: State<'_, Db>,
    id: i64,
    status: String,
) -> AppResult<crate::issues::Issue> {
    crate::issues::set_status(&*db.conn()?, id, &status)
}

/// 프로젝트의 이슈 번호 앞글자 (정하지 않았으면 TSK)
#[tauri::command]
pub async fn get_issue_prefix(db: State<'_, Db>, project_id: i64) -> AppResult<String> {
    crate::issues::prefix(&*db.conn()?, project_id)
}

#[tauri::command]
pub async fn set_issue_prefix(
    db: State<'_, Db>,
    project_id: i64,
    prefix: String,
) -> AppResult<String> {
    crate::issues::set_prefix(&*db.conn()?, project_id, &prefix)
}

/// 사장 대시보드 (S4). 기준 시각은 화면이 사용자 시간대로 계산해 넘긴다
#[tauri::command]
pub async fn get_dashboard(
    db: State<'_, Db>,
    today_ms: i64,
    week_ms: i64,
) -> AppResult<crate::office::Dashboard> {
    let conn = db.conn()?;
    let project = current_project(&conn)?;
    crate::office::dashboard(&conn, project.id, today_ms, week_ms)
}

/// 사장이 아직 확인하지 않은 새 기억 (S2)
#[tauri::command]
pub async fn get_memory_notes(db: State<'_, Db>) -> AppResult<Vec<crate::memory::MemoryNote>> {
    crate::memory::unseen(&*db.conn()?)
}

/// 새 기억을 확인했다고 표시
#[tauri::command]
pub async fn mark_memory_notes_seen(db: State<'_, Db>, ids: Vec<i64>) -> AppResult<()> {
    crate::memory::mark_seen(&*db.conn()?, &ids)
}

/// 새 기억 하나를 고친다 (빈 문자열이면 지움). 팀원 노트도 함께 바뀐다
#[tauri::command]
pub async fn edit_memory_note(db: State<'_, Db>, id: i64, text: String) -> AppResult<()> {
    crate::memory::edit_note(&*db.conn()?, id, &text)
}

/// 회사 지침 (모든 팀원 공통)
#[tauri::command]
pub async fn get_company_rules(db: State<'_, Db>) -> AppResult<String> {
    crate::memory::company_rules(&*db.conn()?)
}

#[tauri::command]
pub async fn set_company_rules(db: State<'_, Db>, text: String) -> AppResult<String> {
    crate::memory::set_company_rules(&*db.conn()?, &text)
}

/// 팀원 업무 기억 노트를 고친다 (사장이 직접 편집)
#[tauri::command]
pub async fn set_agent_memory(
    db: State<'_, Db>,
    agent_id: i64,
    memory: String,
) -> AppResult<Agent> {
    let conn = db.conn()?;
    crate::memory::set(&conn, agent_id, &memory)?;
    agent::get(&conn, agent_id)
}

// ---------- 사장 (A단계 7번) ----------

#[tauri::command]
pub async fn get_boss(db: State<'_, Db>) -> AppResult<settings::Boss> {
    settings::load_boss(&*db.conn()?)
}

#[tauri::command]
pub async fn set_boss(db: State<'_, Db>, boss: settings::Boss) -> AppResult<settings::Boss> {
    settings::save_boss(&*db.conn()?, &boss)
}

/// 사장이 답해야 하는 요청 목록 (사무실 사장 말풍선·목록)
#[tauri::command]
pub async fn get_pending_requests(
    db: State<'_, Db>,
) -> AppResult<Vec<crate::office::PendingRequest>> {
    let conn = db.conn()?;
    let project = current_project(&conn)?;
    crate::office::pending_requests(&conn, project.id)
}

// ---------- 처음 실행 안내 (A단계 8번) ----------

#[tauri::command]
pub async fn get_setup_status() -> AppResult<crate::setup::SetupStatus> {
    blocking(crate::setup::status).await
}

#[tauri::command]
pub async fn install_claude() -> AppResult<String> {
    blocking(crate::setup::install).await?
}

#[tauri::command]
pub async fn start_login() -> AppResult<crate::setup::LoginProgress> {
    blocking(crate::setup::start_login).await?
}

#[tauri::command]
pub async fn submit_login_code(code: String) -> AppResult<crate::setup::LoginProgress> {
    blocking(move || crate::setup::submit_login_code(&code)).await?
}

#[tauri::command]
pub async fn cancel_login() -> AppResult<()> {
    blocking(crate::setup::cancel_login).await
}
