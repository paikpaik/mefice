mod agent;
#[cfg(test)]
mod bench;
mod chat;
mod checkpoint;
mod commands;
mod db;
mod env_check;
mod error;
mod executor;
mod git;
mod issues;
mod lifecycle;
mod notify;
mod memory;
mod office;
mod pm;
mod project;
mod report;
mod routines;
mod runtime;
mod settings;
mod setup;
mod sysproc;
mod task;
mod templates;
mod usage;
mod workspace;

use tauri::Manager;

/// 앱 시작 시 복구 (스펙 9장).
/// - 강제 종료로 고아가 된 런타임 프로세스(세션 id로 확인)를 종료한다.
/// - 이전 실행에서 끝나지 않은 Run은 실제 상태를 확인할 수 없으므로 interrupted로 표시한다 (자동 재실행 안 함).
/// - 종료 처리를 못 한 Run의 사용량은 "미제공"으로 남긴다.
/// - 격리 작업 공간에 남은 변경은 스냅샷으로 고정한다 (자동 재실행·병합은 하지 않음).
pub(crate) fn recover_on_startup(conn: &rusqlite::Connection) -> error::AppResult<()> {
    // 강제 종료로 남은 런타임(과 도구 명령)을 먼저 끈다. 계속 돌면 파일을 고치고 사용량을 쓴다.
    for (run_id, pid) in task::orphaned_runtimes(conn)? {
        sysproc::terminate_tree(pid, std::time::Duration::from_secs(3));
        task::append_event(
            conn,
            run_id,
            &runtime::RunEvent::Notice {
                text: format!("앱 재시작 시 남아 있던 런타임 프로세스(pid {pid})를 종료했습니다"),
            },
        )?;
    }
    task::interrupt_unfinished_runs(conn)?;
    usage::backfill_unavailable(conn)?;
    // 실행 중 종료된 격리 작업의 남은 변경을 고정해 변경 내역에서 확인할 수 있게 한다 (모델 호출 없음)
    workspace::snapshot_all(conn)?;
    Ok(())
}

/// 개발용 데이터 폴더: 이름 끝에 `.dev`를 붙인다.
/// `pnpm dev:app`(식별자가 이미 `.dev`)이든 그냥 `pnpm tauri dev`든 같은 폴더가 되게, 이미 붙어 있으면 그대로 둔다.
fn dev_data_dir(base: std::path::PathBuf) -> std::path::PathBuf {
    match base.file_name().and_then(|n| n.to_str()) {
        Some(name) if !name.ends_with(".dev") => base.with_file_name(format!("{name}.dev")),
        _ => base,
    }
}

#[cfg(test)]
mod data_dir_tests {
    use super::dev_data_dir;
    use std::path::PathBuf;

    #[test]
    fn 개발_데이터_폴더는_설치한_앱과_나뉜다() {
        let base = PathBuf::from("/Users/a/Library/Application Support/dev.mefice.app");
        assert_eq!(
            dev_data_dir(base),
            PathBuf::from("/Users/a/Library/Application Support/dev.mefice.app.dev")
        );
        // 개발용 설정으로 식별자가 이미 .dev 이면 두 번 붙이지 않는다
        let already = PathBuf::from("/x/dev.mefice.app.dev");
        assert_eq!(dev_data_dir(already.clone()), already);
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .setup(|app| {
            // macOS: ~/Library/Application Support/dev.mefice.app/mefice.db
            // 개발 빌드는 dev.mefice.app.dev 를 써서, 설치한 앱과 동시에 켜도 서로 건드리지 않는다
            let base = app.path().app_data_dir()?;
            let data_dir = if cfg!(debug_assertions) { dev_data_dir(base) } else { base };
            let db = db::Db::open(&data_dir.join("mefice.db"))?;
            recover_on_startup(&*db.conn()?)?;
            app.manage(db);
            app.manage(executor::Executor::new(
                app.handle().clone(),
                data_dir.join("worktrees"),
            ));
            app.manage(lifecycle::QuitGate::default());
            lifecycle::setup_tray(app)?;
            // 반복 업무(S6): 30초마다 예정된 회차를 시작한다 (모델 호출은 회차가 시작될 때만)
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                loop {
                    let tick = handle
                        .state::<db::Db>()
                        .conn()
                        .map(|c| routines::tick(&c))
                        .unwrap_or_default();
                    if tick.started {
                        handle.state::<std::sync::Arc<executor::Executor>>().pump();
                    }
                    for (title, project_id, err) in tick.failed {
                        notify::send(
                            &handle,
                            notify::Notice::new(format!("반복 업무를 시작하지 못했어요 · {title}"), err)
                                .to("routines", None)
                                .in_project(project_id),
                        );
                    }
                    tokio::time::sleep(std::time::Duration::from_secs(30)).await;
                }
            });
            Ok(())
        })
        .on_window_event(lifecycle::on_window_event)
        .invoke_handler(tauri::generate_handler![
            commands::get_app_state,
            commands::open_project,
            commands::refresh_project,
            commands::list_projects,
            commands::switch_project,
            commands::rename_project,
            commands::hide_project,
            commands::update_project_instructions,
            commands::update_settings,
            commands::check_environment,
            commands::list_agents,
            commands::create_agent,
            commands::update_agent,
            commands::archive_agent,
            commands::start_direct_task,
            commands::rerun_task,
            commands::continue_task,
            commands::list_tasks,
            commands::get_task_detail,
            commands::get_run_events,
            commands::get_pending_approvals,
            commands::send_run_message,
            commands::cancel_run,
            commands::respond_approval,
            commands::get_usage_summary,
            commands::get_task_usage,
            commands::get_rate_limit,
            commands::list_goals,
            commands::get_goal,
            commands::pm_send,
            commands::get_task_diff,
            commands::get_report_tasks,
            commands::get_dashboard,
            commands::get_issue_board,
            commands::send_test_notification,
            commands::list_routines,
            commands::save_routine,
            commands::delete_routine,
            commands::run_routine_now,
            commands::request_issue_drafts,
            commands::update_issue,
            commands::register_issues,
            commands::create_issue,
            commands::start_issue_chat,
            commands::submit_issue_review,
            commands::delete_issue,
            commands::start_issues,
            commands::set_issue_status,
            commands::get_issue_prefix,
            commands::set_issue_prefix,
            commands::get_memory_notes,
            commands::mark_memory_notes_seen,
            commands::edit_memory_note,
            commands::get_company_rules,
            commands::set_company_rules,
            commands::read_report_file,
            commands::merge_task,
            commands::discard_task_workspace,
            commands::list_templates,
            commands::get_office_state,
            commands::get_agent_overview,
            commands::get_active_runs,
            commands::confirm_quit,
            commands::keep_running_in_background,
            commands::start_chat,
            commands::chat_send,
            commands::chat_interrupt,
            commands::chat_set_options,
            commands::list_chats,
            commands::get_chat,
            commands::decide_approval,
            commands::search_project_files,
            commands::get_slash_commands,
            commands::restore_checkpoint,
            commands::set_agent_memory,
            commands::get_boss,
            commands::set_boss,
            commands::get_pending_requests,
            commands::get_setup_status,
            commands::install_claude,
            commands::start_login,
            commands::submit_login_code,
            commands::cancel_login,
        ])
        .build(tauri::generate_context!())
        .expect("Mefice 실행 중 오류가 발생했습니다")
        .run(lifecycle::on_run_event);
}

#[cfg(test)]
mod restore_tests {
    use super::recover_on_startup;
    use crate::{db::Db, project, settings, sysproc, task, usage};

    /// 1단계 완료 기준: 앱 재실행(= DB 파일을 닫고 다시 열기) 후 설정·프로젝트·지침이 복원된다.
    #[test]
    fn 재실행후_설정과_프로젝트_복원() {
        let data = tempfile::tempdir().unwrap();
        let proj_dir = tempfile::tempdir().unwrap();
        let db_path = data.path().join("nested/mefice.db");

        let project_id = {
            let db = Db::open(&db_path).unwrap();
            let conn = db.conn().unwrap();
            let path = project::normalize_path(proj_dir.path().to_str().unwrap()).unwrap();
            let p = project::upsert(&conn, &path).unwrap();
            project::update_instructions(&conn, p.id, "pnpm 사용").unwrap();
            settings::set_current_project_id(&conn, p.id).unwrap();
            settings::save(
                &conn,
                &settings::AppSettings {
                    max_concurrency: 4,
                    close_to_tray: false,
                    dev_mode: false,
                    check_in: "large".into(),
                    notify: false,
                },
            )
            .unwrap();
            p.id
        }; // 여기서 연결이 닫힘 = 앱 종료

        let db = Db::open(&db_path).unwrap();
        let conn = db.conn().unwrap();
        let s = settings::load(&conn).unwrap();
        assert_eq!(s.max_concurrency, 4);
        assert!(!s.close_to_tray);
        assert_eq!(
            settings::current_project_id(&conn).unwrap(),
            Some(project_id)
        );
        let p = project::get(&conn, project_id).unwrap().unwrap();
        assert_eq!(p.instructions, "pnpm 사용");
    }

    /// 3단계 완료 기준: 앱이 실행 도중 강제 종료되어도, 새로 열면 이력·사용량을 확인할 수 있고
    /// 확인되지 않는 실행은 진행 중으로 표시되지 않는다.
    #[test]
    fn 강제종료후_재실행시_이력과_사용량_복원() {
        use crate::agent::{self, AgentInput, PermissionMode};
        use crate::runtime::{RunConfig, RunEvent, SessionTotals, Usage};
        use crate::task::RunStatus;

        let data = tempfile::tempdir().unwrap();
        let proj_dir = tempfile::tempdir().unwrap();
        let db_path = data.path().join("mefice.db");

        let (done_run, crashed_run, project_id) = {
            let db = Db::open(&db_path).unwrap();
            let conn = db.conn().unwrap();
            let path = project::normalize_path(proj_dir.path().to_str().unwrap()).unwrap();
            let p = project::upsert(&conn, &path).unwrap();
            let a = agent::create(
                &conn,
                &AgentInput {
                    name: "a".into(),
                    role: "r".into(),
                    instructions: String::new(),
                    model: None,
                    effort: None,
                    permission_mode: PermissionMode::Default,
                    tools: agent::default_tools(),
                    color: None,
                    profile: Default::default(),
                },
            )
            .unwrap();
            let cfg = RunConfig {
                agent_name: "a".into(),
                agent_role: "r".into(),
                model: None,
                effort: None,
                permission_mode: PermissionMode::Default,
                tools: vec![],
                system_append: String::new(),
                json_schema: None,
                limits: Default::default(),
                full_settings: false,
                keep_alive: false,
                stream_partial: false,
                check_in_from: None,
            };
            let mk = |prompt: &str| {
                let t = task::create_task(&conn, p.id, a.id, prompt).unwrap();
                task::create_run(
                    &conn,
                    task::NewRun {
                        task_id: t.id,
                        agent_id: a.id,
                        prompt,
                        resume_session_id: None,
                        config: &cfg,
                        cwd: &p.path,
                    },
                )
                .unwrap()
                .id
            };
            // 정상 완료된 Run
            let r1 = mk("끝난 작업");
            task::mark_run_started(&conn, r1, "s1").unwrap();
            task::append_event(
                &conn,
                r1,
                &RunEvent::Text {
                    text: "결과".into(),
                },
            )
            .unwrap();
            let totals = SessionTotals {
                input_tokens: 10,
                output_tokens: 5,
                cost_usd: Some(0.01),
                ..Default::default()
            };
            usage::record_turn(
                &conn,
                r1,
                Some("s1"),
                "worker",
                &Usage::default(),
                Some(&totals),
            )
            .unwrap();
            task::finish_run(&conn, r1, RunStatus::Succeeded, Some(0), None).unwrap();
            // 실행 도중 앱이 죽은 Run (running 상태 그대로, 사용량 없음)
            let r2 = mk("도중에 죽은 작업");
            task::mark_run_started(&conn, r2, "s2").unwrap();
            task::append_event(
                &conn,
                r2,
                &RunEvent::Text {
                    text: "작업 중".into(),
                },
            )
            .unwrap();
            (r1, r2, p.id)
        }; // 강제 종료

        let db = Db::open(&db_path).unwrap();
        let conn = db.conn().unwrap();
        recover_on_startup(&conn).unwrap();

        assert_eq!(
            task::get_run(&conn, done_run).unwrap().status,
            RunStatus::Succeeded
        );
        assert_eq!(
            task::get_run(&conn, crashed_run).unwrap().status,
            RunStatus::Interrupted
        );
        assert_eq!(task::list_events(&conn, done_run).unwrap().len(), 1);
        assert_eq!(task::list_events(&conn, crashed_run).unwrap().len(), 1);
        assert_eq!(task::list_tasks(&conn, project_id).unwrap().len(), 2);

        let s = usage::summary(&conn, project_id, None).unwrap();
        assert_eq!((s.totals.reported, s.totals.unavailable), (1, 1));
        assert_eq!(s.totals.input_tokens, 10);

        // 복구를 다시 돌려도 중복 기록되지 않는다
        recover_on_startup(&conn).unwrap();
        assert_eq!(
            usage::summary(&conn, project_id, None)
                .unwrap()
                .totals
                .unavailable,
            1
        );
    }

    /// 7단계: 앱이 강제 종료되어 고아가 된 런타임(과 도구 명령)을 재시작 시 정리한다.
    /// 세션 id가 명령줄에 없는 프로세스(pid 재사용)는 건드리지 않는다.
    #[test]
    fn 재시작시_고아_런타임_프로세스_정리() {
        use crate::agent::{self, AgentInput, PermissionMode};
        use crate::runtime::RunConfig;
        use crate::task::RunStatus;
        use std::os::unix::process::CommandExt;

        // 런타임 흉내: 세션 id가 명령줄에 있고, 도구 명령(sleep)을 자식으로 둔 프로세스 그룹
        let spawn = |marker: &str| {
            std::process::Command::new("/bin/sh")
                .args(["-c", &format!("sleep 60 & sleep 60; true # {marker}")])
                .process_group(0)
                .spawn()
                .unwrap()
        };
        let mut orphan = spawn("sess-orphan");
        let mut stranger = spawn("다른-프로그램");
        std::thread::sleep(std::time::Duration::from_millis(200));

        let db = Db::open_in_memory().unwrap();
        let conn = db.conn().unwrap();
        let dir = tempfile::tempdir().unwrap();
        let p = project::upsert(&conn, dir.path()).unwrap();
        let a = agent::create(
            &conn,
            &AgentInput {
                name: "a".into(),
                role: "r".into(),
                instructions: String::new(),
                model: None,
                effort: None,
                permission_mode: PermissionMode::Default,
                tools: agent::default_tools(),
                color: None,
                profile: Default::default(),
            },
        )
        .unwrap();
        let cfg = RunConfig {
            agent_name: "a".into(),
            agent_role: "r".into(),
            model: None,
            effort: None,
            permission_mode: PermissionMode::Default,
            tools: vec![],
            system_append: String::new(),
            json_schema: None,
            limits: Default::default(),
            full_settings: false,
            keep_alive: false,
            stream_partial: false,
            check_in_from: None,
        };
        let mk = |session: &str, pid: u32| {
            let t = task::create_task(&conn, p.id, a.id, "x").unwrap();
            let r = task::create_run(
                &conn,
                task::NewRun {
                    task_id: t.id,
                    agent_id: a.id,
                    prompt: "x",
                    resume_session_id: None,
                    config: &cfg,
                    cwd: &p.path,
                },
            )
            .unwrap();
            task::mark_run_started(&conn, r.id, session).unwrap();
            task::set_run_pid(&conn, r.id, Some(pid)).unwrap();
            r.id
        };
        let r_orphan = mk("sess-orphan", orphan.id());
        // pid는 살아 있지만 세션 id가 다른 프로세스 → pid 재사용으로 보고 건드리지 않음
        let r_reused = mk("sess-gone", stranger.id());

        recover_on_startup(&conn).unwrap();
        let _ = orphan.wait();
        std::thread::sleep(std::time::Duration::from_millis(200));

        assert!(
            sysproc::process_command(orphan.id()).is_none()
                && !sysproc::signal_group(orphan.id(), 0),
            "고아 런타임(도구 명령 포함)이 종료되어야 함"
        );
        assert!(
            sysproc::process_command(stranger.id()).is_some(),
            "다른 프로그램은 그대로"
        );
        assert_eq!(
            task::get_run(&conn, r_orphan).unwrap().status,
            RunStatus::Interrupted
        );
        assert_eq!(
            task::get_run(&conn, r_reused).unwrap().status,
            RunStatus::Interrupted
        );
        let notes: Vec<_> = task::list_events(&conn, r_orphan).unwrap();
        assert!(notes.iter().any(|e| matches!(&e.event, crate::runtime::RunEvent::Notice { text } if text.contains("런타임 프로세스"))));

        sysproc::terminate_tree(stranger.id(), std::time::Duration::from_secs(1));
        let _ = stranger.wait();
    }
}
