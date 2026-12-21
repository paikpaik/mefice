import { useContext, useEffect, useState } from "react";
import { DevModeContext } from "../plain";
import { open } from "@tauri-apps/plugin-dialog";
import { UsageScreen } from "./UsageScreen";
import { ProjectTabs, folderColor } from "../components/ProjectTabs";
import { useProjects } from "../components/ProjectMenu";
import { getVersion } from "@tauri-apps/api/app";
import { useUpdater } from "../updater";
import { ACCENTS, MODES, loadTheme, saveTheme, type Theme } from "../theme";
import {
  api,
  errorMessage,
  type AppSettings,
  type EnvironmentReport,
  type ProjectView,
  type SetupStatus,
} from "../api";

interface Props {
  project: ProjectView;
  settings: AppSettings;
  onProjectChange: (p: ProjectView) => void;
  onSettingsChange: (s: AppSettings) => void;
}

export function Settings({ project, settings, onProjectChange, onSettingsChange }: Props) {
  return (
    <div className="settings">
      <ProjectSection project={project} onChange={onProjectChange} />
      <ThemeSection />
      <ExecutionSection settings={settings} onChange={onSettingsChange} />
      <EnvironmentSection />
      <UsageScreen />
      <AboutSection />
    </div>
  );
}

/** 화면 테마: 이 기기에만 저장된다 */
function ThemeSection() {
  const [theme, setTheme] = useState<Theme>(loadTheme);
  const change = (t: Theme) => {
    setTheme(t);
    saveTheme(t);
  };
  return (
    <section className="card">
      <header className="card-header">
        <h2>화면</h2>
      </header>
      <dl className="kv">
        <dt>밝기</dt>
        <dd>
          <div className="segments">
            {MODES.map((m) => (
              <button
                key={m.id}
                className={`segment ${theme.mode === m.id ? "active" : ""}`}
                onClick={() => change({ ...theme, mode: m.id })}
              >
                {m.label}
              </button>
            ))}
          </div>
        </dd>
        <dt>포인트 색</dt>
        <dd>
          {ACCENTS.map((a) => (
            <button
              key={a.id}
              className={`accent-opt ${theme.accent === a.id ? "active" : ""}`}
              onClick={() => change({ ...theme, accent: a.id })}
            >
              <span className="accent-dot" style={{ background: a.color }} />
              {a.label}
            </button>
          ))}
        </dd>
      </dl>
    </section>
  );
}

function ProjectSection({ project, onChange }: { project: ProjectView; onChange: (p: ProjectView) => void }) {
  const [instructions, setInstructions] = useState(project.instructions);
  const [status, setStatus] = useState<string | null>(null);

  // 다른 프로젝트로 바뀌면 편집 중이던 값을 새 프로젝트 값으로 교체
  useEffect(() => setInstructions(project.instructions), [project.id, project.instructions]);

  const dirty = instructions !== project.instructions;

  async function save() {
    try {
      const saved = await api.updateProjectInstructions(project.id, instructions);
      onChange({ ...project, ...saved });
      setStatus("저장됨");
    } catch (e) {
      setStatus(errorMessage(e));
    }
  }

  async function switchProject() {
    const selected = await open({ directory: true, multiple: false, title: "프로젝트 폴더 선택" });
    if (typeof selected !== "string") return;
    try {
      onChange(await api.openProject(selected));
      setStatus(null);
    } catch (e) {
      setStatus(errorMessage(e));
    }
  }

  async function refresh() {
    try {
      onChange(await api.refreshProject(project.id));
    } catch (e) {
      setStatus(errorMessage(e));
    }
  }

  const { git } = project;
  const dev = useContext(DevModeContext);
  const canIsolate = git.isRepo && git.head != null;
  const projects = useProjects(project.id);
  return (
    <section className="project-folder" style={{ ["--folder" as string]: folderColor(project.id) }}>
      <ProjectTabs list={projects.list} currentId={project.id} onChange={onChange} />
      <div className="folder-body" key={project.id}>
      <header className="card-header">
        <h2>프로젝트</h2>
        <div className="row">
          <button onClick={refresh}>새로고침</button>
          <button onClick={switchProject}>다른 폴더 열기</button>
        </div>
      </header>

      <dl className="kv">
        <dt>이름</dt>
        <dd>{project.name}</dd>
        <dt>경로</dt>
        <dd className="mono">{project.path}</dd>
        {!dev && (
          <>
            <dt>작업 방식</dt>
            <dd>
              {!project.exists ? (
                <span className="badge danger">폴더 없음</span>
              ) : canIsolate ? (
                "팀원은 따로 작업하고, 사장이 확인한 뒤 내 폴더에 적용해요"
              ) : (
                "팀원이 내 폴더를 바로 고쳐요. 바뀐 파일은 대화에서 되돌릴 수 있어요"
              )}
            </dd>
          </>
        )}
        {dev && <dt>Git</dt>}
        {dev && <dd>
          {!project.exists ? (
            <span className="badge danger">폴더 없음</span>
          ) : git.isRepo ? (
            <>
              <span className="badge ok">저장소</span> {git.branch ?? "(detached)"}
              {git.head && <span className="mono muted"> @ {git.head}</span>}
              {git.dirtyFiles > 0 && (
                <span className="badge warn" title="Mefice는 이 변경 사항을 덮어쓰지 않습니다">
                  미커밋 변경 {git.dirtyFiles}개
                </span>
              )}
            </>
          ) : (
            <span className="badge warn">Git 저장소 아님 — worktree 격리 실행 불가</span>
          )}
        </dd>}
      </dl>

      <label className="field">
        <span>이 폴더의 기본 지침</span>
        <small className="muted">모든 팀원에게 함께 전달돼요. 짧고 구체적으로 적을수록 비용이 줄어요.</small>
        <textarea
          rows={6}
          value={instructions}
          placeholder="예: 보고서는 표로 정리하고, 말투는 존댓말로"
          onChange={(e) => {
            setInstructions(e.target.value);
            setStatus(null);
          }}
        />
      </label>
      <div className="row">
        <button className="primary" onClick={save} disabled={!dirty}>
          지침 저장
        </button>
        {status && <span className="muted">{status}</span>}
      </div>

      <IssuePrefixField projectId={project.id} />
      </div>
    </section>
  );
}

/** 이슈 번호 접두어 (TSK-1의 TSK). 프로젝트마다 따로 */
function IssuePrefixField({ projectId }: { projectId: number }) {
  const [saved, setSaved] = useState<string | null>(null);
  const [value, setValue] = useState("");
  const [status, setStatus] = useState<string | null>(null);

  useEffect(() => {
    setStatus(null);
    api
      .getIssuePrefix(projectId)
      .then((p) => {
        setSaved(p);
        setValue(p);
      })
      .catch((e) => setStatus(errorMessage(e)));
  }, [projectId]);

  const next = value.trim().toUpperCase();
  const valid = /^[A-Z0-9]{1,8}$/.test(next);
  const dirty = saved !== null && next !== saved;

  async function save() {
    try {
      const p = await api.setIssuePrefix(projectId, next);
      setSaved(p);
      setValue(p);
      setStatus("저장됨");
    } catch (e) {
      setStatus(errorMessage(e));
    }
  }

  return (
    <div className="field issue-prefix">
      <span>이슈 번호 앞글자</span>
      <small className="muted">
        이 폴더의 이슈가 <strong className="mono">{valid ? next : saved ?? "TSK"}-1</strong>처럼 표시돼요. 영문·숫자 1~8자.
        바꾸면 이미 있는 이슈 번호도 새 앞글자로 보이고, 이미 만든 작업 브랜치 이름은 그대로예요.
      </small>
      <div className="row">
        <input
          className="mono"
          value={value}
          maxLength={8}
          placeholder="TSK"
          aria-label="이슈 번호 앞글자"
          onChange={(e) => {
            setValue(e.target.value.toUpperCase());
            setStatus(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && dirty && valid) save();
          }}
        />
        <button className="primary" onClick={save} disabled={!dirty || !valid}>
          앞글자 저장
        </button>
        {status ? (
          <span className="muted">{status}</span>
        ) : (
          value.trim() && !valid && <span className="error small">영문·숫자 1~8자로 적어 주세요</span>
        )}
      </div>
    </div>
  );
}

function ExecutionSection({ settings, onChange }: { settings: AppSettings; onChange: (s: AppSettings) => void }) {
  const [error, setError] = useState<string | null>(null);

  async function update(patch: Partial<AppSettings>) {
    setError(null);
    try {
      onChange(await api.updateSettings({ ...settings, ...patch }));
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  return (
    <section className="card">
      <header className="card-header">
        <h2>실행</h2>
      </header>
      <label className="field inline">
        <span>동시 실행 상한</span>
        <select value={settings.maxConcurrency} onChange={(e) => update({ maxConcurrency: Number(e.target.value) })}>
          {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
        <small className="muted">PM 호출도 포함됩니다. 변경은 다음 실행부터 적용됩니다.</small>
      </label>
      <label className="field inline">
        <span>중간 확인</span>
        <select value={settings.checkIn ?? "off"} onChange={(e) => update({ checkIn: e.target.value as AppSettings["checkIn"] })}>
          <option value="off">끄기 (맡기면 바로 진행)</option>
          <option value="large">큰 일만 (방향을 잡은 뒤 한 번 물어봐요)</option>
          <option value="all">파일을 고치는 일 모두</option>
        </select>
        <small className="muted">팀원이 살펴보고 계획을 세운 뒤 “이렇게 진행해도 될까요?” 하고 한 번 물어요. 잘못된 방향으로 끝까지 가는 걸 막아요.</small>
      </label>
      <label className="field inline">
        <input
          type="checkbox"
          checked={settings.closeToTray}
          onChange={(e) => update({ closeToTray: e.target.checked })}
        />
        <span>창을 닫아도 트레이에 남아 작업 계속</span>
      </label>
      <div className="field inline">
        <label className="row">
          <input type="checkbox" checked={settings.notify ?? true} onChange={(e) => update({ notify: e.target.checked })} />
          <span>시스템 알림 (창을 보고 있지 않을 때 확인 요청·결과 보고서·작업 끝을 알려 줘요)</span>
        </label>
        <button
          className="small-btn"
          onClick={() =>
            api
              .sendTestNotification()
              .then(() => setError(null))
              .catch((e) => setError(`${errorMessage(e)} — 시스템 설정 > 알림에서 Mefice를 허용해 주세요`))
          }
        >
          알림 시험해 보기
        </button>
      </div>
      <label className="field inline">
        <input type="checkbox" checked={settings.devMode} onChange={(e) => update({ devMode: e.target.checked })} />
        <span>개발자 모드 (승인 요청의 원래 명령, 팀원의 세부 권한 설정을 보여줍니다)</span>
      </label>
      {error && <p className="error">{error}</p>}
    </section>
  );
}

function EnvironmentSection() {
  const [report, setReport] = useState<EnvironmentReport | null>(null);
  const [setup, setSetup] = useState<SetupStatus | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    setError(null);
    try {
      api.getSetupStatus().then(setSetup).catch(() => {});
      setReport(await api.checkEnvironment());
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  useEffect(() => {
    load();
  }, []);

  return (
    <section className="card">
      <header className="card-header">
        <h2>실행 환경</h2>
        <button onClick={load}>다시 검사</button>
      </header>
      {error && <p className="error">{error}</p>}
      {!report ? (
        <p className="muted">검사 중…</p>
      ) : (
        <>
          <p className="muted">
            {report.os} / {report.arch}
          </p>
          {setup && (
            <p>
              Claude 계정:{" "}
              {setup.loggedIn ? (
                <span className="badge ok">로그인됨{setup.authMethod ? ` (${setup.authMethod})` : ""}</span>
              ) : (
                <span className="badge warn">로그인 필요 — 앱을 다시 열면 로그인 안내가 나옵니다</span>
              )}
            </p>
          )}
          <table className="table">
            <thead>
              <tr>
                <th>도구</th>
                <th>상태</th>
                <th>버전</th>
                <th>경로</th>
              </tr>
            </thead>
            <tbody>
              {report.tools.map((t) => (
                <tr key={t.name}>
                  <td className="mono">{t.name}</td>
                  <td>
                    {t.installed ? (
                      <span className="badge ok">설치됨</span>
                    ) : (
                      <span className={`badge ${t.required ? "danger" : "warn"}`}>미설치</span>
                    )}
                  </td>
                  <td className="mono">{t.version ?? "-"}</td>
                  <td className="mono muted">{t.path ?? "-"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </section>
  );
}

/** 정보: 버전과 업데이트 확인 */
function AboutSection() {
  const [version, setVersion] = useState<string | null>(null);
  const updater = useUpdater(false);
  useEffect(() => {
    getVersion().then(setVersion).catch(() => {});
  }, []);
  const st = updater.state;
  return (
    <section className="card">
      <header className="card-header">
        <h2>정보</h2>
      </header>
      <dl className="kv">
        <dt>버전</dt>
        <dd>
          Mefice {version ?? "…"}
          {!import.meta.env.PROD && <span className="badge">개발 모드</span>}
        </dd>
        <dt>업데이트</dt>
        <dd>
          {st.kind === "available" ? (
            <>
              <span>새 버전 {st.update.version}이 있어요</span>
              <button className="primary small-btn" onClick={updater.install}>
                설치하고 다시 시작
              </button>
            </>
          ) : st.kind === "installing" ? (
            <span>받는 중{st.percent != null ? ` ${st.percent}%` : "…"}</span>
          ) : (
            <>
              <button className="small-btn" disabled={st.kind === "checking"} onClick={updater.check}>
                {st.kind === "checking" ? "확인하는 중…" : "업데이트 확인"}
              </button>
              {st.kind === "latest" && <span className="muted small">최신 버전이에요</span>}
              {st.kind === "error" && (
                <span className="error small">
                  확인하지 못했어요{!import.meta.env.PROD ? " (개발 모드에서는 설치된 앱이 아니라서 확인이 안 될 수 있어요)" : ""}: {st.message}
                </span>
              )}
            </>
          )}
        </dd>
      </dl>
      <p className="muted small">새 버전은 앱을 켤 때 자동으로 확인하고, 설치는 사장님이 누를 때만 해요.</p>
    </section>
  );
}
