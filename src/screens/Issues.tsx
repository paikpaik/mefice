import { useCallback, useContext, useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import {
  api,
  errorMessage,
  EVENTS,
  isTerminal,
  type Agent,
  type Issue,
  type IssueBoard,
  type IssueInput,
  type IssueSize,
  type IssueStatus,
} from "../api";
import { Character } from "../office/Character";
import { DevModeContext } from "../plain";

const SIZE_LABEL: Record<IssueSize, string> = { small: "작음", medium: "보통", large: "큼" };

const COLUMNS: { status: IssueStatus; label: string; dev: string; hint: string }[] = [
  { status: "backlog", label: "대기", dev: "Backlog", hint: "정리해 둔 일. 골라서 시작해요" },
  { status: "in_progress", label: "진행 중", dev: "In Progress", hint: "팀원이 작업 중" },
  { status: "in_review", label: "확인 대기", dev: "In Review", hint: "작업 끝, 확인하고 적용하면 완료" },
  { status: "done", label: "완료", dev: "Done", hint: "내 폴더에 적용됨" },
];

const STATUS_LABEL: Record<IssueStatus, string> = {
  draft: "초안",
  backlog: "대기",
  in_progress: "진행 중",
  in_review: "확인 대기",
  done: "완료",
  canceled: "취소",
};

function fmtEstimate(i: Pick<Issue, "estimateMin" | "estimateMax">) {
  const { estimateMin: a, estimateMax: b } = i;
  if (a == null && b == null) return null;
  const f = (m: number) => (m >= 60 ? `${Math.floor(m / 60)}시간${m % 60 ? ` ${m % 60}분` : ""}` : `${m}분`);
  if (a != null && b != null && a !== b) return `${f(a)}~${f(b)}`;
  return f((a ?? b)!);
}

function fmtActual(ms: number | null) {
  if (ms == null) return null;
  const m = Math.max(1, Math.round(ms / 60000));
  return m >= 60 ? `${Math.floor(m / 60)}시간${m % 60 ? ` ${m % 60}분` : ""}` : `${m}분`;
}

const toInput = (i: Issue): IssueInput => ({
  title: i.title,
  body: i.body,
  approach: i.approach,
  doneCriteria: i.doneCriteria,
  paths: i.paths,
  size: i.size,
  estimateMin: i.estimateMin,
  estimateMax: i.estimateMax,
  agentId: i.agentId,
  assignReason: i.assignReason,
});

/** 이슈 보드 (S7): PM이 정리 → 대기 → 진행 중 → 확인 대기 → 완료 */
export function Issues({ onOpenTask, onGoTeam }: { onOpenTask: (taskId: number) => void; onGoTeam: () => void }) {
  const dev = useContext(DevModeContext);
  const [board, setBoard] = useState<IssueBoard | null>(null);
  const [workers, setWorkers] = useState<Agent[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [text, setText] = useState("");
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [open, setOpen] = useState<number | null>(null);
  const [showCanceled, setShowCanceled] = useState(false);

  const load = useCallback(
    () =>
      api
        .getIssueBoard()
        .then(setBoard)
        .catch((e) => setError(errorMessage(e))),
    [],
  );

  useEffect(() => {
    load();
    api
      .listAgents()
      .then((all) => setWorkers(all.filter((a) => a.kind === "worker")))
      .catch(() => {});
    let timer: number | undefined;
    const un = listen(EVENTS.runUpdated, () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(load, 300);
    });
    return () => {
      window.clearTimeout(timer);
      un.then((f) => f());
    };
  }, [load]);

  const run = (p: Promise<unknown>) =>
    p
      .then(() => {
        setError(null);
        return load();
      })
      .catch((e) => setError(errorMessage(e)));

  async function ask() {
    if (!text.trim()) return;
    await run(api.requestIssueDrafts(text));
    setText("");
    setAsking(false);
  }

  async function startPicked() {
    const ids = [...picked];
    try {
      const fails = await api.startIssues(ids);
      setPicked(new Set());
      setError(fails.length ? fails.join("\n") : null);
      load();
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  if (!board) return <p className="muted">{error ?? "불러오는 중…"}</p>;

  const drafts = board.issues.filter((i) => i.status === "draft");
  const ld = board.lastDraft;
  const drafting = !!ld && !!ld.status && !isTerminal(ld.status);
  const draftFailed = !!ld && !drafting && ld.produced === 0 && ld.status !== "cancelled";
  const byStatus = (s: IssueStatus) => board.issues.filter((i) => i.status === s);
  const canceled = byStatus("canceled");
  const selected = board.issues.find((i) => i.id === open) ?? null;

  return (
    <div className="issues">
      <header className="issues-head">
        <div>
          <h2 className="display">이슈</h2>
          <p className="muted small">
            할 일을 바로 시키지 않고 정리해 쌓아 둬요. PM이 내용·방향·규모·담당자·예상 시간을 정리하고, 시작은 원할 때 해요.
          </p>
        </div>
        {!asking && (
          <button className="primary" onClick={() => setAsking(true)}>
            + 이슈 등록
          </button>
        )}
      </header>

      {asking && (
        <section className="issue-ask">
          <textarea
            autoFocus
            rows={3}
            value={text}
            placeholder={"무엇을 해야 하나요? 대충 적어도 PM이 이슈로 정리해 드려요.\n예: 출시 전에 약관 페이지 만들고, 가격표 문구 다듬고, 문의 폼도 붙여야 해"}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) ask();
            }}
          />
          <div className="row">
            <button className="primary" disabled={!text.trim()} onClick={ask}>
              PM에게 정리 맡기기
            </button>
            <button onClick={() => setAsking(false)}>닫기</button>
            <span className="muted small">정리에는 PM 호출 한 번만 들어요. 등록해 둔 이슈는 시작하기 전까지 비용이 없어요.</span>
          </div>
        </section>
      )}

      {drafting && (
        <div className="issue-drafting">
          <span className="live-dot" aria-hidden /> PM이 이슈로 정리하는 중… <span className="muted small">“{ld!.text}”</span>
        </div>
      )}
      {draftFailed && drafts.length === 0 && (
        <p className="error small">
          정리하지 못했어요{ld!.error ? `: ${ld!.error}` : ""}. 내용을 조금 더 구체적으로 적어 다시 맡겨 보세요.
        </p>
      )}

      {drafts.length > 0 && (
        <section className="issue-drafts">
          <h3 className="block-title">
            정리된 초안 <span className="count">{drafts.length}</span>
            <button className="primary small-btn push" onClick={() => run(api.registerIssues(drafts.map((d) => d.id)))}>
              모두 등록
            </button>
          </h3>
          {ld?.reply && <p className="issue-reply">PM: {ld.reply}</p>}
          {drafts.map((d) => (
            <DraftCard key={d.id} issue={d} workers={workers} onGoTeam={onGoTeam} run={run} />
          ))}
        </section>
      )}

      {error && <p className="error small pre">{error}</p>}

      <div className="kanban">
        {COLUMNS.map((c) => {
          const list = byStatus(c.status);
          return (
            <section key={c.status} className={`kanban-col col-${c.status}`}>
              <h3 className="kanban-title" title={c.hint}>
                {c.label}
                {dev && <span className="muted small"> {c.dev}</span>}
                <span className="count">{list.length}</span>
              </h3>
              {c.status === "backlog" && picked.size > 0 && (
                <button className="primary small-btn kanban-start" onClick={startPicked}>
                  고른 {picked.size}개 시작
                </button>
              )}
              {list.length === 0 && <p className="muted small kanban-empty">{c.hint}</p>}
              {list.map((i) => (
                <IssueCard
                  key={i.id}
                  issue={i}
                  dev={dev}
                  picked={picked.has(i.id)}
                  onPick={
                    c.status === "backlog"
                      ? () =>
                          setPicked((s) => {
                            const n = new Set(s);
                            if (n.has(i.id)) n.delete(i.id);
                            else n.add(i.id);
                            return n;
                          })
                      : undefined
                  }
                  onOpen={() => setOpen(i.id)}
                />
              ))}
              {c.status === "done" && canceled.length > 0 && (
                <button className="link small" onClick={() => setShowCanceled((v) => !v)}>
                  취소한 이슈 {canceled.length}개 {showCanceled ? "숨기기" : "보기"}
                </button>
              )}
              {c.status === "done" &&
                showCanceled &&
                canceled.map((i) => <IssueCard key={i.id} issue={i} dev={dev} onOpen={() => setOpen(i.id)} />)}
            </section>
          );
        })}
      </div>

      {selected && (
        <IssueDetail
          issue={selected}
          workers={workers}
          dev={dev}
          run={run}
          onOpenTask={onOpenTask}
          onGoTeam={onGoTeam}
          onClose={() => setOpen(null)}
        />
      )}
    </div>
  );
}

function Face({ issue, size = 26 }: { issue: Issue; size?: number }) {
  if (!issue.agentId || !issue.agentColor) return <span className="issue-noone">미배정</span>;
  return (
    <svg
      viewBox="-17 -50 34 30"
      width={size}
      height={size}
      className="issue-face"
      style={{ background: `color-mix(in srgb, ${issue.agentColor} 22%, var(--surface))` }}
      aria-hidden
    >
      <Character color={issue.agentColor} avatar={issue.agentAvatar ?? "a"} />
    </svg>
  );
}

function IssueCard({
  issue: i,
  dev,
  picked,
  onPick,
  onOpen,
}: {
  issue: Issue;
  dev: boolean;
  picked?: boolean;
  onPick?: () => void;
  onOpen: () => void;
}) {
  const est = fmtEstimate(i);
  const actual = fmtActual(i.actualMs);
  const failed = i.status === "in_progress" && (i.runStatus === "failed" || i.runStatus === "interrupted" || i.runStatus === "cancelled");
  const working = i.status === "in_progress" && !!i.runStatus && !isTerminal(i.runStatus);
  return (
    <div className={`issue-card ${picked ? "picked" : ""} ${i.status === "canceled" ? "canceled" : ""}`}>
      <button className="issue-card-main" onClick={onOpen}>
        <span className="issue-key mono">{i.key}</span>
        <strong className="issue-title">{i.title}</strong>
        <span className="issue-meta">
          <Face issue={i} size={22} />
          <span className="small">{i.agentName ?? ""}</span>
          <span className={`size-chip size-${i.size}`}>{SIZE_LABEL[i.size]}</span>
          {i.status === "done" && actual ? (
            <span className="small muted">
              {est ? `예상 ${est} · ` : ""}실제 {actual}
            </span>
          ) : (
            est && <span className="small muted">{est}</span>
          )}
        </span>
        {working && i.runStatus === "waiting_for_approval" ? (
          <span className="badge warn">확인 기다림 · 눌러서 보기</span>
        ) : (
          working && (
            <span className="small issue-working">
              <span className="live-dot" aria-hidden /> 작업 중
            </span>
          )
        )}
        {failed && <span className="badge danger">막힘 · 눌러서 확인</span>}
        {i.status === "canceled" && <span className="badge">취소</span>}
        {dev && i.branch && <span className="mono small muted ellipsis">{i.branch}</span>}
      </button>
      {onPick && (
        <label className="issue-pick" title="여러 개 골라 한 번에 시작">
          <input type="checkbox" checked={!!picked} onChange={onPick} />
        </label>
      )}
    </div>
  );
}

/** 초안·대기 이슈 고치기 */
function IssueEditor({
  issue,
  workers,
  onGoTeam,
  onSave,
  children,
}: {
  issue: Issue;
  workers: Agent[];
  onGoTeam: () => void;
  onSave: (v: IssueInput) => void;
  children?: React.ReactNode;
}) {
  const [v, setV] = useState<IssueInput>(toInput(issue));
  const set = <K extends keyof IssueInput>(k: K, val: IssueInput[K]) => setV((o) => ({ ...o, [k]: val }));
  const num = (s: string) => (s.trim() === "" ? null : Math.max(1, Math.round(Number(s)) || 1));
  const dirty = JSON.stringify(v) !== JSON.stringify(toInput(issue));
  return (
    <div className="issue-editor">
      <input className="issue-title-input" value={v.title} onChange={(e) => set("title", e.target.value)} />
      <div className="issue-fields">
        <label className="field">
          <span>무엇을 왜</span>
          <textarea rows={3} value={v.body} onChange={(e) => set("body", e.target.value)} />
        </label>
        <label className="field">
          <span>작업 방향</span>
          <textarea rows={3} value={v.approach} onChange={(e) => set("approach", e.target.value)} />
        </label>
        <label className="field">
          <span>완료 조건</span>
          <textarea rows={2} value={v.doneCriteria} onChange={(e) => set("doneCriteria", e.target.value)} />
        </label>
      </div>
      <div className="issue-assign">
        <label className="field">
          <span>담당</span>
          {workers.length === 0 ? (
            <button className="link small" onClick={onGoTeam}>
              팀원 고용하러 가기 →
            </button>
          ) : (
            <select
              value={v.agentId ?? ""}
              onChange={(e) => set("agentId", e.target.value ? Number(e.target.value) : null)}
            >
              <option value="">미배정</option>
              {workers.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name} · {w.profile.team ? `${w.profile.team}팀 ` : ""}
                  {w.role}
                </option>
              ))}
            </select>
          )}
        </label>
        <label className="field">
          <span>규모</span>
          <select value={v.size} onChange={(e) => set("size", e.target.value as IssueSize)}>
            {(Object.keys(SIZE_LABEL) as IssueSize[]).map((s) => (
              <option key={s} value={s}>
                {SIZE_LABEL[s]}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>예상 시간(분)</span>
          <span className="row">
            <input
              type="number"
              min={1}
              className="num"
              value={v.estimateMin ?? ""}
              onChange={(e) => set("estimateMin", num(e.target.value))}
            />
            ~
            <input
              type="number"
              min={1}
              className="num"
              value={v.estimateMax ?? ""}
              onChange={(e) => set("estimateMax", num(e.target.value))}
            />
          </span>
        </label>
      </div>
      {issue.assignReason && <p className="small muted">PM이 고른 이유: {issue.assignReason}</p>}
      {issue.paths.length > 0 && <p className="small muted mono">수정할 곳: {issue.paths.join(", ")}</p>}
      <div className="row">
        {dirty && (
          <button className="small-btn" onClick={() => onSave(v)}>
            고친 내용 저장
          </button>
        )}
        {children}
      </div>
    </div>
  );
}

function DraftCard({
  issue: i,
  workers,
  onGoTeam,
  run,
}: {
  issue: Issue;
  workers: Agent[];
  onGoTeam: () => void;
  run: (p: Promise<unknown>) => Promise<unknown>;
}) {
  const [editing, setEditing] = useState(false);
  const est = fmtEstimate(i);
  const actions = (
    <>
      <span className="push" />
      <button className="small-btn ghost" onClick={() => run(api.deleteIssue(i.id))}>
        빼기
      </button>
      <button className="primary small-btn" onClick={() => run(api.registerIssues([i.id]))}>
        등록
      </button>
    </>
  );
  if (editing)
    return (
      <article className="issue-draft">
        <IssueEditor
          issue={i}
          workers={workers}
          onGoTeam={onGoTeam}
          onSave={(v) => run(api.updateIssue(i.id, v)).then(() => setEditing(false))}
        >
          <button className="small-btn" onClick={() => setEditing(false)}>
            접기
          </button>
          {actions}
        </IssueEditor>
      </article>
    );
  return (
    <article className="issue-draft compact">
      <div className="issue-draft-main">
        <strong className="issue-title">{i.title}</strong>
        <span className="issue-meta">
          <Face issue={i} size={22} />
          <span className="small">{i.agentName ?? ""}</span>
          <span className={`size-chip size-${i.size}`}>{SIZE_LABEL[i.size]}</span>
          {est && <span className="small muted">예상 {est}</span>}
          {i.assignReason && <span className="small muted">· {i.assignReason}</span>}
        </span>
        {i.body && <p className="issue-draft-body">{i.body}</p>}
        {i.approach && <p className="small muted issue-draft-body">방향: {i.approach}</p>}
      </div>
      <div className="row issue-draft-actions">
        <button className="small-btn" onClick={() => setEditing(true)}>
          고치기
        </button>
        {actions}
      </div>
    </article>
  );
}

function IssueDetail({
  issue: i,
  workers,
  dev,
  run,
  onOpenTask,
  onGoTeam,
  onClose,
}: {
  issue: Issue;
  workers: Agent[];
  dev: boolean;
  run: (p: Promise<unknown>) => Promise<unknown>;
  onOpenTask: (id: number) => void;
  onGoTeam: () => void;
  onClose: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const busy = !!i.runStatus && !isTerminal(i.runStatus) && i.status === "in_progress";
  const est = fmtEstimate(i);
  const actual = fmtActual(i.actualMs);
  const act = (p: Promise<unknown>, close = false) => run(p).then(() => close && onClose());

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal issue-modal" onClick={(e) => e.stopPropagation()}>
        <header className="issue-modal-head">
          <span className="issue-key mono">{i.key}</span>
          <span className={`badge status-${i.status}`}>
            {STATUS_LABEL[i.status]}
            {dev ? ` · ${i.status}` : ""}
          </span>
          <button className="push" onClick={onClose}>
            닫기
          </button>
        </header>

        {editing ? (
          <IssueEditor
            issue={i}
            workers={workers}
            onGoTeam={onGoTeam}
            onSave={(v) => act(api.updateIssue(i.id, v)).then(() => setEditing(false))}
          >
            <button className="small-btn" onClick={() => setEditing(false)}>
              그만 고치기
            </button>
          </IssueEditor>
        ) : (
          <>
            <h2>{i.title}</h2>
            <div className="issue-who">
              <Face issue={i} size={30} />
              <div>
                <strong>{i.agentName ?? "담당자 없음"}</strong>
                {i.assignReason && <div className="small muted">{i.assignReason}</div>}
              </div>
              <span className={`size-chip size-${i.size}`}>{SIZE_LABEL[i.size]}</span>
              {est && <span className="small">예상 {est}</span>}
              {actual && <span className="small">· 실제 {actual}</span>}
            </div>
            <dl className="issue-body">
              {i.body && (
                <>
                  <dt>무엇을 왜</dt>
                  <dd>{i.body}</dd>
                </>
              )}
              {i.approach && (
                <>
                  <dt>작업 방향</dt>
                  <dd>{i.approach}</dd>
                </>
              )}
              {i.doneCriteria && (
                <>
                  <dt>완료 조건</dt>
                  <dd>{i.doneCriteria}</dd>
                </>
              )}
              {i.paths.length > 0 && (
                <>
                  <dt>수정할 곳</dt>
                  <dd className="mono small">{i.paths.join(", ")}</dd>
                </>
              )}
              {dev && i.branch && (
                <>
                  <dt>브랜치</dt>
                  <dd className="mono small">{i.branch}</dd>
                </>
              )}
            </dl>
          </>
        )}

        {!editing && (
          <footer className="issue-actions">
            {i.status === "backlog" && (
              <>
                <button className="primary" disabled={!i.agentId} onClick={() => act(api.startIssues([i.id]), true)}>
                  {i.agentId ? `${i.agentName}에게 시작` : "담당자를 정하면 시작할 수 있어요"}
                </button>
                <button onClick={() => setEditing(true)}>고치기</button>
                <span className="push" />
                <button className="ghost" onClick={() => act(api.setIssueStatus(i.id, "canceled"), true)}>
                  취소
                </button>
                <button className="ghost" onClick={() => act(api.deleteIssue(i.id), true)}>
                  지우기
                </button>
              </>
            )}
            {i.status === "in_progress" && (
              <>
                {i.taskId && <button onClick={() => onOpenTask(i.taskId!)}>{busy ? "작업 보기" : "무슨 일인지 보기"}</button>}
                {!busy && (
                  <button onClick={() => act(api.setIssueStatus(i.id, "backlog"), true)}>대기로 되돌리기</button>
                )}
              </>
            )}
            {i.status === "in_review" && (
              <>
                {i.taskId && (
                  <button className="primary" onClick={() => onOpenTask(i.taskId!)}>
                    확인하고 적용
                  </button>
                )}
                <button onClick={() => act(api.setIssueStatus(i.id, "done"), true)}>적용 없이 완료</button>
                <span className="push" />
                <button className="ghost" onClick={() => act(api.setIssueStatus(i.id, "backlog"), true)}>
                  결과 버리고 대기로
                </button>
              </>
            )}
            {(i.status === "done" || i.status === "canceled") && (
              <>
                {i.taskId && <button onClick={() => onOpenTask(i.taskId!)}>작업 기록 보기</button>}
                {i.status === "canceled" && (
                  <button onClick={() => act(api.setIssueStatus(i.id, "backlog"), true)}>대기로 되돌리기</button>
                )}
              </>
            )}
          </footer>
        )}
      </div>
    </div>
  );
}
