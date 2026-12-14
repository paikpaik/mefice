import { useContext, useEffect, useState } from "react";
import {
  ALL_TOOLS,
  api,
  errorMessage,
  type Agent,
  type AgentInput,
  type AgentTemplate,
  type PermissionMode,
  type TeamPack,
  type TemplateCatalog,
} from "../api";
import { AVATARS, AVATAR_LABEL, Character } from "../office/Character";
import { COLORS, inputFromTemplate } from "../office/hire";
import { ACCESS, accessOf, DevModeContext, type Access } from "../plain";
import { Modal, askConfirm } from "../components/Modal";

const PERMISSION_LABEL: Record<PermissionMode, string> = {
  default: "수정·명령 실행 시 승인",
  acceptEdits: "파일 편집 자동 허용, 명령은 승인",
  plan: "읽기 전용",
};

type Editing =
  | { step: "template" }
  | { step: "form"; id: number | null; isPm: boolean; input: AgentInput; memory?: string };

/** 고용·팀 관리 (스펙 4.3, 6장). 고용과 대기에는 토큰이 들지 않는다. */
export function Team() {
  const [agents, setAgents] = useState<Agent[]>([]);
  const [catalog, setCatalog] = useState<TemplateCatalog | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [hiring, setHiring] = useState(false);

  // 대화용 어시스턴트는 팀원이 아니다
  const load = () =>
    api
      .listAgents()
      .then((all) => setAgents(all.filter((a) => (a.kind as string) !== "assistant")))
      .catch((e) => setError(errorMessage(e)));
  useEffect(() => {
    load();
    api.listTemplates().then(setCatalog).catch((e) => setError(errorMessage(e)));
  }, []);

  /** 팀 묶음 고용: 이미 있는 역할은 건너뛰고, 이름·자리는 겹치지 않게 하나씩 고용한다 */
  async function hirePack(pack: TeamPack) {
    if (!catalog) return;
    setHiring(true);
    setError(null);
    const team = [...agents];
    const hired: string[] = [];
    try {
      for (const id of pack.members) {
        const t = catalog.templates.find((x) => x.id === id);
        if (!t || team.some((a) => a.profile.templateId === id)) continue;
        const a = await api.createAgent(inputFromTemplate(t, team));
        team.push(a);
        hired.push(`${a.name}(${t.role})`);
      }
      setEditing(null);
      setNotice(hired.length ? `${pack.name}: ${hired.join(", ")}을(를) 고용했어요.` : `${pack.name}의 역할은 이미 모두 있어요.`);
    } catch (e) {
      setError(errorMessage(e));
      if (hired.length) setNotice(`${hired.join(", ")}까지 고용했어요.`);
    } finally {
      setHiring(false);
      load();
    }
  }

  const workers = agents.filter((a) => a.kind === "worker");

  async function save() {
    if (editing?.step !== "form") return;
    setError(null);
    try {
      if (editing.id === null) await api.createAgent(editing.input);
      else {
        await api.updateAgent(editing.id, editing.input);
        if (editing.memory !== undefined) await api.setAgentMemory(editing.id, editing.memory);
      }
      setEditing(null);
      load();
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  async function archive(a: Agent) {
    const ok = await askConfirm({
      title: `${a.name}을(를) 팀에서 내보낼까요?`,
      message: "지난 작업 이력과 결과는 그대로 남아요.",
      confirmLabel: "내보내기",
      danger: true,
    });
    if (!ok) return;
    try {
      await api.archiveAgent(a.id);
      load();
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  const edit = (a: Agent) =>
    setEditing({
      step: "form",
      id: a.id,
      isPm: a.kind === "pm",
      memory: a.kind === "worker" ? a.memory : undefined,
      input: {
        name: a.name,
        role: a.role,
        instructions: a.instructions,
        model: a.model,
        effort: a.effort,
        permissionMode: a.permissionMode,
        tools: a.tools,
        color: a.color,
        profile: a.profile,
      },
    });

  return (
    <div className="settings">
      <section className="card">
        <header className="card-header">
          <h2>팀</h2>
          <button className="primary" onClick={() => setEditing({ step: "template" })}>
            고용하기
          </button>
        </header>
        <p className="muted small">
          고용과 대기에는 토큰이 들지 않습니다. 설정 변경은 실행 중인 작업에는 반영되지 않고 다음 실행부터 적용됩니다.
          역할 지침이 별도로 학습된 전문성을 보장하지는 않습니다.
        </p>
        {notice && <p className="notice">{notice}</p>}
        {workers.length === 0 && catalog && editing === null && (
          <div className="pack-intro">
            <p>
              <strong>처음이라면 팀 묶음으로 시작해 보세요.</strong> 목적에 맞는 팀원을 한 번에 고용해요. 나중에 한 명씩 바꾸거나
              내보낼 수 있어요.
            </p>
            <PackGrid catalog={catalog} agents={agents} busy={hiring} onHire={hirePack} />
          </div>
        )}
        {groupByTeam(agents, catalog?.teams ?? []).map(([team, members]) => (
          <div key={team} className="team-group">
            <h3 className="team-title">{team}</h3>
            <div className="agent-grid">
              {members.map((a) => (
            <div key={a.id} className="agent-card">
              <svg viewBox="-24 -62 48 70" className="agent-avatar">
                <Character color={a.color} avatar={a.profile.avatar} pose="stand" badge={a.kind === "pm" ? "PM" : null} />
              </svg>
              <div className="agent-info">
                <div className="row">
                  <strong>{a.name}</strong>
                  <span className="muted">{a.role}</span>
                  {a.kind === "pm" && <span className="badge info">PM</span>}
                </div>
                {a.profile.specialties.length > 0 && (
                  <div className="row wrap small">
                    {a.profile.specialties.map((s) => (
                      <span key={s} className="chip small">
                        {s}
                      </span>
                    ))}
                  </div>
                )}
                <div className="small muted">
                  {a.model ?? "기본 모델"} · {(() => { const k = accessOf(a); return k ? ACCESS[k].label : PERMISSION_LABEL[a.permissionMode]; })()}
                  {a.kind !== "pm" && a.profile.desk != null && ` · ${a.profile.desk + 1}번 자리`}
                </div>
                <div className="row">
                  <button onClick={() => edit(a)}>수정</button>
                  {a.kind !== "pm" && <button onClick={() => archive(a)}>내보내기</button>}
                </div>
              </div>
            </div>
          ))}
        </div>
          </div>
        ))}
        {error && <p className="error">{error}</p>}
      </section>

      {editing?.step === "template" && catalog && (
        <TemplatePicker
          catalog={catalog}
          agents={agents}
          busy={hiring}
          onHirePack={hirePack}
          templates={catalog.templates}
          onPick={(t) => setEditing({ step: "form", id: null, isPm: false, input: inputFromTemplate(t, agents) })}
          onCancel={() => setEditing(null)}
        />
      )}

      {editing?.step === "form" && catalog && (
        <AgentForm
          title={editing.id === null ? "고용" : editing.isPm ? "PM 설정" : "팀원 설정"}
          isPm={editing.isPm}
          input={editing.input}
          catalog={catalog}
          template={catalog.templates.find((t) => t.id === editing.input.profile.templateId) ?? null}
          takenDesks={agents.filter((a) => a.id !== editing.id && a.kind !== "pm").flatMap((a) => (a.profile.desk != null ? [a.profile.desk] : []))}
          onChange={(input) => setEditing({ ...editing, input })}
          memory={editing.memory}
          onMemory={(memory) => setEditing({ ...editing, memory })}
          onSave={save}
          onCancel={() => setEditing(null)}
          saveLabel={editing.id === null ? "고용 확정" : "저장"}
          error={error}
        />
      )}
    </div>
  );
}

/** 팀별로 묶는다: PM 먼저, 그다음 팀 목록 순서, 팀이 없으면 '기타' */
function groupByTeam(agents: Agent[], teams: string[]): [string, Agent[]][] {
  const groups = new Map<string, Agent[]>();
  const pm = agents.filter((a) => a.kind === "pm");
  if (pm.length) groups.set("PM", pm);
  for (const t of teams) groups.set(`${t}팀`, []);
  for (const a of agents.filter((a) => a.kind !== "pm")) {
    const key = a.profile.team ? `${a.profile.team}팀` : "기타";
    groups.set(key, [...(groups.get(key) ?? []), a]);
  }
  return [...groups.entries()].filter(([, v]) => v.length > 0);
}

/** 팀 묶음 카드들 */
function PackGrid({
  catalog,
  agents,
  busy,
  onHire,
}: {
  catalog: TemplateCatalog;
  agents: Agent[];
  busy: boolean;
  onHire: (p: TeamPack) => void;
}) {
  return (
    <div className="pack-grid">
      {catalog.packs.map((p) => {
        const members = p.members
          .map((id) => catalog.templates.find((t) => t.id === id))
          .filter((t): t is AgentTemplate => !!t);
        const have = members.filter((t) => agents.some((a) => a.profile.templateId === t.id));
        const left = members.length - have.length;
        return (
          <article key={p.id} className="pack-card">
            <div className="pack-faces">
              {members.map((t) => (
                <svg key={t.id} viewBox="-20 -56 40 61" className={have.includes(t) ? "had" : ""} aria-hidden>
                  <Character color={t.color} avatar={t.avatar} pose="stand" />
                </svg>
              ))}
            </div>
            <strong className="pack-name">{p.name}</strong>
            <span className="small muted">{p.summary}</span>
            <div className="row wrap">
              {members.map((t) => (
                <span key={t.id} className={`chip small ${have.includes(t) ? "had" : ""}`}>
                  {t.role}
                  {have.includes(t) ? " · 있음" : ""}
                </span>
              ))}
            </div>
            <button className="primary" disabled={busy || left === 0} onClick={() => onHire(p)}>
              {busy ? "고용하는 중…" : left === 0 ? "이미 다 있어요" : `${left}명 한 번에 고용`}
            </button>
          </article>
        );
      })}
    </div>
  );
}

function TemplatePicker({
  catalog,
  agents,
  busy,
  onHirePack,
  templates,
  onPick,
  onCancel,
}: {
  catalog: TemplateCatalog;
  agents: Agent[];
  busy: boolean;
  onHirePack: (p: TeamPack) => void;
  templates: AgentTemplate[];
  onPick: (t: AgentTemplate | null) => void;
  onCancel: () => void;
}) {
  return (
    <Modal title="고용하기" size="lg" onClose={onCancel}>
      <h3 className="team-title">팀 묶음으로 한 번에</h3>
      <PackGrid catalog={catalog} agents={agents} busy={busy} onHire={onHirePack} />
      <h3 className="team-title pick-one">한 명씩 고르기</h3>
      <div className="template-grid">
        {templates.map((t) => (
          <button key={t.id} className="template-card" onClick={() => onPick(t)}>
            <svg viewBox="-24 -62 48 70" className="agent-avatar">
              <Character color={t.color} avatar={t.avatar} pose="stand" />
            </svg>
            <span className="badge">{t.team}팀</span>
            <strong>{t.role}</strong>
            <span className="small muted">{t.summary}</span>
            <span className="small muted">{PERMISSION_LABEL[t.permissionMode]}</span>
          </button>
        ))}
        <button className="template-card" onClick={() => onPick(null)}>
          <strong>직접 구성</strong>
          <span className="small muted">빈 양식에서 시작</span>
        </button>
      </div>
    </Modal>
  );
}

function numOrNull(v: string): number | null {
  const n = Number(v);
  return v.trim() === "" || !Number.isFinite(n) ? null : n;
}

function AgentForm({
  title,
  isPm,
  input,
  catalog,
  template,
  takenDesks,
  onChange,
  onSave,
  onCancel,
  saveLabel,
  memory,
  onMemory,
  error,
}: {
  title: string;
  isPm: boolean;
  input: AgentInput;
  catalog: TemplateCatalog;
  template: AgentTemplate | null;
  takenDesks: number[];
  onChange: (i: AgentInput) => void;
  onSave: () => void;
  onCancel: () => void;
  saveLabel: string;
  error?: string | null;
  memory?: string;
  onMemory: (m: string) => void;
}) {
  const [specialty, setSpecialty] = useState("");
  const set = (patch: Partial<AgentInput>) => onChange({ ...input, ...patch });
  const dev = useContext(DevModeContext);
  const access = accessOf(input);
  const p = input.profile;
  const setP = (patch: Partial<AgentInput["profile"]>) => set({ profile: { ...p, ...patch } });
  const toggle = (list: string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  const suggestions = [...new Set([...(template?.specialtySuggestions ?? []), ...p.specialties])];

  return (
    <Modal
      title={title}
      size="lg"
      className="hire-form"
      onClose={onCancel}
      footer={
        <>
          {error && <span className="error small push-left">{error}</span>}
          <button onClick={onCancel}>취소</button>
          <button className="primary" onClick={onSave}>
            {saveLabel}
          </button>
        </>
      }
    >

      <div className="hire-layout">
        <div className="hire-preview">
          <svg viewBox="-30 -70 60 80" className="agent-avatar large">
            <Character color={input.color ?? COLORS[0]} avatar={p.avatar} pose="stand" badge={isPm ? "PM" : null} />
          </svg>
          <div className="row wrap avatar-picker">
            {AVATARS.map((av) => (
              <button
                key={av}
                className={`avatar-opt ${p.avatar === av ? "active" : ""}`}
                title={AVATAR_LABEL[av]}
                onClick={() => setP({ avatar: av })}
              >
                <svg viewBox="-16 -52 32 38">
                  <Character color={input.color ?? COLORS[0]} avatar={av} pose="stand" />
                </svg>
              </button>
            ))}
          </div>
          <div className="row wrap">
            {COLORS.map((c) => (
              <button
                key={c}
                className={`swatch ${input.color === c ? "active" : ""}`}
                style={{ background: c }}
                aria-label={c}
                onClick={() => set({ color: c })}
              />
            ))}
          </div>
        </div>

        <div className="hire-fields">
          <div className="form-grid">
            <label className="field">
              <span>이름</span>
              <input value={input.name} onChange={(e) => set({ name: e.target.value })} />
            </label>
            <label className="field">
              <span>역할</span>
              <input value={input.role} disabled={isPm} onChange={(e) => set({ role: e.target.value })} />
            </label>
            {!isPm && (
              <label className="field">
                <span>팀</span>
                <select value={p.team ?? ""} onChange={(e) => setP({ team: e.target.value || null })}>
                  <option value="">기타</option>
                  {catalog.teams.map((t) => (
                    <option key={t} value={t}>
                      {t}팀
                    </option>
                  ))}
                </select>
              </label>
            )}
            {!isPm && (
              <label className="field">
                <span>자리</span>
                <select
                  value={p.desk ?? ""}
                  onChange={(e) => setP({ desk: e.target.value === "" ? null : Number(e.target.value) })}
                >
                  <option value="">자동 배정</option>
                  {Array.from({ length: catalog.deskCount }, (_, i) => (
                    <option key={i} value={i} disabled={takenDesks.includes(i)}>
                      {i + 1}번{takenDesks.includes(i) ? " (사용 중)" : ""}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>

          <div className="field">
            <span>전문 분야</span>
            <div className="row wrap">
              {suggestions.map((s) => (
                <button
                  key={s}
                  className={`chip ${p.specialties.includes(s) ? "active" : ""}`}
                  onClick={() => setP({ specialties: toggle(p.specialties, s) })}
                >
                  {s}
                </button>
              ))}
              <input
                className="chip-input"
                placeholder="직접 추가 (Enter)"
                value={specialty}
                onChange={(e) => setSpecialty(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && specialty.trim()) {
                    setP({ specialties: [...p.specialties, specialty.trim()] });
                    setSpecialty("");
                  }
                }}
              />
            </div>
          </div>

          <div className="field">
            <span>수행 능력</span>
            <div className="row wrap">
              {catalog.capabilities.map((c) => (
                <label key={c} className="chip">
                  <input
                    type="checkbox"
                    checked={p.capabilities.includes(c)}
                    onChange={() => setP({ capabilities: toggle(p.capabilities, c) })}
                  />
                  {c}
                </label>
              ))}
            </div>
            <small className="muted">"코드 리뷰"가 있으면 사용량을 검토로 따로 집계합니다.</small>
          </div>

          {!isPm && (
            <label className="field">
              <span>작업 범위</span>
              <input
                placeholder="예: src/api, src/db (쉼표로 구분, 비우면 프로젝트 전체)"
                value={p.scopePaths.join(", ")}
                onChange={(e) => setP({ scopePaths: e.target.value.split(",").map((s) => s.trim()).filter(Boolean) })}
              />
              <small className="muted">지침으로 전달됩니다. 파일 접근 권한을 막는 기능은 아닙니다.</small>
            </label>
          )}

          <div className="field">
            <span>할 수 있는 일</span>
            <div className="access-options">
              {(Object.keys(ACCESS) as Access[]).map((k) => (
                <label key={k} className={`access-opt ${access === k ? "active" : ""}`}>
                  <input
                    type="radio"
                    name="access"
                    checked={access === k}
                    onChange={() => set({ tools: [...ACCESS[k].tools], permissionMode: ACCESS[k].mode })}
                  />
                  <span>
                    <strong>{ACCESS[k].label}</strong>
                    <span className="small muted"> · {ACCESS[k].help}</span>
                  </span>
                </label>
              ))}
              {access === null && <span className="small warn-text">세부 설정으로 바꾼 상태입니다</span>}
            </div>
            {dev && (
              <details className="small">
                <summary className="muted">세부 설정 (개발자 모드)</summary>
                <div className="row wrap">
                  {ALL_TOOLS.map((t) => (
                    <label key={t} className="chip">
                      <input type="checkbox" checked={input.tools.includes(t)} onChange={() => set({ tools: toggle(input.tools, t) })} />
                      <span className="mono">{t}</span>
                    </label>
                  ))}
                </div>
                <select value={input.permissionMode} onChange={(e) => set({ permissionMode: e.target.value as PermissionMode })}>
                  {(Object.keys(PERMISSION_LABEL) as PermissionMode[]).map((m) => (
                    <option key={m} value={m}>
                      {PERMISSION_LABEL[m]}
                    </option>
                  ))}
                </select>
              </details>
            )}
          </div>

          <div className="form-grid">
            <label className="field">
              <span>런타임</span>
              <input value="Claude Code CLI" disabled />
            </label>
            <label className="field">
              <span>모델</span>
              <input
                value={input.model ?? ""}
                placeholder="비우면 기본값 (예: sonnet, opus, haiku)"
                onChange={(e) => set({ model: e.target.value || null })}
              />
            </label>
            <label className="field">
              <span>추론 수준</span>
              <select value={input.effort ?? ""} onChange={(e) => set({ effort: e.target.value || null })}>
                <option value="">기본값</option>
                <option value="low">low</option>
                <option value="medium">medium</option>
                <option value="high">high</option>
              </select>
            </label>
          </div>

          <div className="form-grid three">
            <label className="field">
              <span>시간 제한 (분)</span>
              <input
                type="number"
                min={1}
                value={p.limits.maxMinutes ?? ""}
                placeholder="없음"
                onChange={(e) => setP({ limits: { ...p.limits, maxMinutes: numOrNull(e.target.value) } })}
              />
            </label>
            <label className="field">
              <span>사용량 상한 ($, 정가 환산)</span>
              <input
                type="number"
                min={0.01}
                step={0.1}
                value={p.limits.maxBudgetUsd ?? ""}
                placeholder="없음"
                onChange={(e) => setP({ limits: { ...p.limits, maxBudgetUsd: numOrNull(e.target.value) } })}
              />
            </label>
            <label className="field">
              <span>턴 수 제한</span>
              <input
                type="number"
                min={1}
                value={p.limits.maxTurns ?? ""}
                placeholder="없음"
                onChange={(e) => setP({ limits: { ...p.limits, maxTurns: numOrNull(e.target.value) } })}
              />
            </label>
          </div>

          {memory !== undefined && (
            <label className="field">
              <span>업무 기억</span>
              <small className="muted">
                작업이 끝날 때 팀원이 남긴 "기억할 점"이 쌓입니다. 작업할 때마다 읽으므로, 틀린 내용은 고치거나 지워 주세요.
              </small>
              <textarea rows={4} value={memory} placeholder="아직 기억한 내용이 없습니다" onChange={(e) => onMemory(e.target.value)} />
            </label>
          )}

          <label className="field">
            <span>역할 지침</span>
            <textarea rows={3} value={input.instructions} onChange={(e) => set({ instructions: e.target.value })} />
          </label>

        </div>
      </div>
    </Modal>
  );
}
