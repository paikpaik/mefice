import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { api, errorMessage, EVENTS, type AppSettings, type ProjectView, type SetupStatus } from "./api";
import { Welcome } from "./screens/Welcome";
import { Setup } from "./screens/Setup";
import { Settings } from "./screens/Settings";
import { Home } from "./screens/Home";
import { Work, type WorkView } from "./screens/Work";
import { TeamScreen } from "./screens/TeamScreen";
import { QuitDialog } from "./components/QuitDialog";
import { DevModeContext } from "./plain";
import { applyTheme, loadTheme } from "./theme";
import "pretendard/dist/web/variable/pretendardvariable-dynamic-subset.css";
import "./styles.css";

// 첫 화면이 그려지기 전에 테마를 적용해 깜빡임을 막는다
applyTheme(loadTheme());

type Tab = "home" | "work" | "team" | "settings";

const TABS: { id: Exclude<Tab, "settings">; label: string }[] = [
  { id: "home", label: "홈" },
  { id: "work", label: "일" },
  { id: "team", label: "팀" },
];

export default function App() {
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [project, setProject] = useState<ProjectView | null>(null);
  const [tab, setTab] = useState<Tab>("home");
  // 일 화면에서 무엇을 열지 (nonce: 같은 대상을 다시 열 때도 반영)
  const [work, setWork] = useState<WorkView & { nonce: number }>({ kind: "chat", id: null, nonce: 0 });
  const [pendingCount, setPendingCount] = useState(0);
  // 처음 실행 안내: 설치·로그인이 안 됐을 때만 보여 준다
  const [setup, setSetup] = useState<SetupStatus | null>(null);
  const [showSetup, setShowSetup] = useState(false);

  const openWork = (v: WorkView) => {
    setWork({ ...v, nonce: Date.now() });
    setTab("work");
  };

  // 앱 시작 시 설치·로그인 상태, 저장된 설정과 마지막 프로젝트 복원
  useEffect(() => {
    api
      .getSetupStatus()
      .then((st) => {
        setSetup(st);
        setShowSetup(!st.installed || st.loggedIn === false);
      })
      .catch(() => {});
    api
      .getAppState()
      .then((s) => {
        setSettings(s.settings);
        setProject(s.project);
      })
      .catch((e) => setLoadError(errorMessage(e)))
      .finally(() => setLoading(false));
  }, []);

  // 상단 "홈" 옆 숫자 = 사장이 답해야 하는 요청 수. 실행 상태가 바뀔 때만 다시 센다.
  useEffect(() => {
    const load = () =>
      api
        .getPendingRequests()
        .then((p) => setPendingCount(p.length))
        .catch(() => {});
    load();
    const un = listen(EVENTS.runUpdated, load);
    return () => {
      un.then((f) => f());
    };
  }, []);

  if (loading) return <div className="center muted">불러오는 중…</div>;
  if (loadError || !settings) return <div className="center error">앱 상태를 불러오지 못했습니다: {loadError}</div>;
  if (showSetup && setup) return <Setup status={setup} onStatus={setSetup} onSkip={() => setShowSetup(false)} />;
  if (!project) return <Welcome onOpened={setProject} />;

  return (
    <DevModeContext.Provider value={settings.devMode}>
      <div className="shell">
        <QuitDialog />
        <header className="topbar">
          <button className="brand" onClick={() => setTab("home")}>
            MEFICE
          </button>
          <nav className="nav">
            {TABS.map((t) => (
              <button key={t.id} className={`nav-item ${tab === t.id ? "active" : ""}`} onClick={() => setTab(t.id)}>
                {t.label}
                {t.id === "home" && pendingCount > 0 && <span className="nav-count">{pendingCount}</span>}
              </button>
            ))}
          </nav>
          <div className="topbar-right">
            <button className="project-chip" title={project.path} onClick={() => setTab("settings")}>
              {project.name}
            </button>
            <button
              className={`icon-only ${tab === "settings" ? "active" : ""}`}
              aria-label="설정"
              title="설정"
              onClick={() => setTab("settings")}
            >
              ⚙
            </button>
          </div>
        </header>
        <main className="content">
          {tab === "home" && <Home onOpen={openWork} onTeam={() => setTab("team")} />}
          {tab === "work" && (
            <Work
              key={work.nonce}
              initial={work}
              canIsolate={project.git.isRepo && project.git.head != null}
              onGoTeam={() => setTab("team")}
            />
          )}
          {tab === "team" && <TeamScreen onOpen={openWork} />}
          {tab === "settings" && (
            <Settings
              project={project}
              settings={settings}
              onProjectChange={setProject}
              onSettingsChange={setSettings}
            />
          )}
        </main>
      </div>
    </DevModeContext.Provider>
  );
}
