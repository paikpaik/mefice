//! 시스템 알림 (사장이 화면을 보고 있지 않을 때).
//!
//! - 반복 업무·중간 확인·위임 작업은 사장이 자리를 비운 사이에 진행된다. 확인 요청이 와도 모르면 팀원이 멈춰 있다.
//! - 창을 보고 있으면 시스템 알림은 보내지 않는다 (화면에 이미 보이므로).
//! - 데스크톱 알림은 눌렀을 때 특정 화면으로 보내 주지 못한다. 그래서 알림마다 이동할 곳을 화면에 함께 보내고,
//!   앱으로 돌아오면 "자리를 비운 사이" 띠에서 [열기]로 바로 이동하게 한다.

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, Runtime};

pub const EVENT_NOTICE: &str = "notice";

/// 알림을 눌러 돌아왔을 때 열 곳 (화면의 WorkView와 같은 모양)
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Target {
    /// chat | goal | task | issues | routines
    pub kind: &'static str,
    pub id: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Notice {
    pub title: String,
    pub body: String,
    pub target: Option<Target>,
    pub project_id: Option<i64>,
    pub at: i64,
    /// 시스템 알림을 실제로 보냈는지 (창을 보고 있었으면 false)
    pub system: bool,
}

impl Notice {
    pub fn new(title: impl Into<String>, body: impl Into<String>) -> Self {
        Self {
            title: title.into(),
            body: body.into(),
            target: None,
            project_id: None,
            at: crate::db::now_ms(),
            system: false,
        }
    }

    pub fn to(mut self, kind: &'static str, id: Option<i64>) -> Self {
        self.target = Some(Target { kind, id });
        self
    }

    pub fn in_project(mut self, project_id: i64) -> Self {
        self.project_id = Some(project_id);
        self
    }
}

/// 작업 모드 → 열 화면 (대화·팀에게 맡긴 일·팀원 작업)
pub fn task_target(mode: &str) -> &'static str {
    match mode {
        "chat" => "chat",
        crate::task::MODE_PM => "goal",
        _ => "task",
    }
}

fn window_focused<R: Runtime>(app: &AppHandle<R>) -> bool {
    app.webview_windows()
        .values()
        .any(|w| w.is_focused().unwrap_or(false) && w.is_visible().unwrap_or(false))
}

fn enabled<R: Runtime>(app: &AppHandle<R>) -> bool {
    app.try_state::<crate::db::Db>()
        .and_then(|db| db.conn().ok().and_then(|c| crate::settings::load(&c).ok()))
        .is_none_or(|s| s.notify)
}

/// 알림을 보낸다. 창을 보고 있거나 설정에서 꺼 두었으면 시스템 알림은 생략하고 화면에만 알린다.
pub fn send<R: Runtime>(app: &AppHandle<R>, mut n: Notice) {
    if !window_focused(app) && enabled(app) {
        use tauri_plugin_notification::NotificationExt;
        // 테스트(가짜 앱)처럼 플러그인이 없으면 조용히 건너뛴다
        if app
            .try_state::<tauri_plugin_notification::Notification<R>>()
            .is_some()
        {
            n.system = app
                .notification()
                .builder()
                .title(&n.title)
                .body(&n.body)
                .show()
                .is_ok();
        }
    }
    let _ = app.emit(EVENT_NOTICE, &n);
}

/// 승인 요청 종류 → 사장에게 보일 말
pub fn request_label(tool_name: &str) -> &'static str {
    match tool_name {
        "AskUserQuestion" => "질문에 답해 주세요",
        "ExitPlanMode" => "계획을 확인해 주세요",
        _ => "허락이 필요해요",
    }
}

/// 알림 시험: 창을 보고 있어도 시스템 알림을 바로 보낸다 (macOS 알림 권한 확인용)
pub fn test<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    use tauri_plugin_notification::NotificationExt;
    app.notification()
        .builder()
        .title("Mefice 알림 시험")
        .body("이렇게 보이면 준비 끝이에요. 자리를 비운 사이 확인할 일이 생기면 알려 드릴게요.")
        .show()
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 알림_문구와_이동할_곳() {
        assert_eq!(request_label("ExitPlanMode"), "계획을 확인해 주세요");
        assert_eq!(request_label("Bash"), "허락이 필요해요");
        assert_eq!(task_target("chat"), "chat");
        assert_eq!(task_target("pm"), "goal");
        assert_eq!(task_target("direct"), "task");
        let n = Notice::new("t", "b").to("issues", None).in_project(3);
        assert_eq!((n.target.unwrap().kind, n.project_id), ("issues", Some(3)));
    }
}
