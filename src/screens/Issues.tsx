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
import { Modal, askConfirm } from "../components/Modal";
import { DiffPanel } from "../components/DiffPanel";

const SIZE_LABEL: Record<IssueSize, string> = { small: "작음", medium: "보통", large: "큼" };

/** hint는 모두에게, devHint는 개발자 모드에서 (main·브랜치 같은 말은 개발자에게만) */
const COLUMNS: { status: IssueStatus; label: string; dev: string; hint: string; devHint?: string }[] = [
  { status: "backlog", label: "대기", dev: "Backlog", hint: "정리해 둔 일. 골라서 시작해요" },
  { status: "in_progress", label: "진행 중", dev: "In Progress", hint: "팀원이나 대화로 작업 중" },
  {
    status: "in_review",
    label: "확인 대기",
    dev: "In Review",
    hint: "작업 끝. 확인하고 내 폴더에 반영하면 완료",
    devHint: "작업 끝. 확인하고 main에 병합하면 완료",
  },
  { status: "done", label: "완료", dev: "Done", hint: "내 폴더에 반영하고 완료한 일", devHint: "main에 병합하고 완료한 일" },
];

/** 작업이 기본 브랜치(main)에 들어갔다는 말. 개발자가 아니면 "내 폴더에 반영" */
const mergedWord = (dev: boolean) => (dev ? "main에 병합됐어요" : "내 폴더에 반영됐어요");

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
export function Issues({
  onOpenTask,
  onOpenChat,
  onGoTeam,
}: {
  onOpenTask: (taskId: number) => void;
  onOpenChat: (chatId: number) => void;
  onGoTeam: () => void;
}) {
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

  async function addDirect() {
    if (!text.trim()) return;
    await run(api.createIssue(text));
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
  const merged = board.issues.filter((i) => i.mergedToMain);

  return (
    <div className="issues">
      <header className="issues-head">
        <div>
          <h2 className="display">이슈</h2>
          <p className="muted small">
            {dev
              ? "할 일을 이슈로 쌓아 두고 하나씩 진행해요. 이슈마다 따로 작업 공간(이슈 브랜치)에서 작업하고, 확인한 뒤 main에 병합하면 완료돼요."
              : "할 일을 이슈로 쌓아 두고 하나씩 진행해요. 이슈마다 내 폴더와 따로 떨어진 곳에서 작업하고, 확인한 뒤 내 폴더에 반영하면 완료돼요."}
          </p>
        </div>
        <button className="primary" onClick={() => setAsking(true)}>
          + 이슈 등록
        </button>
      </header>

      {asking && (
        <Modal
          title="이슈 등록"
          onClose={() => setAsking(false)}
          footer={
            <>
              <span className="muted small push-left">바로 등록은 비용이 없고, PM 정리는 호출 한 번이 들어요.</span>
              <button onClick={() => setAsking(false)}>닫기</button>
              <button disabled={!text.trim()} onClick={ask}>
                PM에게 정리 맡기기
              </button>
              <button className="primary" disabled={!text.trim()} onClick={addDirect}>
                바로 등록
              </button>
            </>
          }
        >
          <p className="muted small">
            첫 줄은 제목, 나머지는 내용이 돼요. 대충 적었다면 PM에게 정리를 맡기면 작업 방향·규모·담당자·예상 시간까지 초안으로 보여 드려요.
          </p>
          <textarea
            autoFocus
            rows={5}
            className="issue-ask-input"
            value={text}
            placeholder={"무엇을 해야 하나요?\n예: 출시 전에 약관 페이지 만들고, 가격표 문구 다듬고, 문의 폼도 붙여야 해"}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) addDirect();
            }}
          />
        </Modal>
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

      {merged.map((i) => (
        <div key={i.id} className="issue-merged-ask">
          <span>
            <span className="issue-key mono">{i.key}</span> {i.title} — {mergedWord(dev)}. <strong>완료로 바꿀까요?</strong>
          </span>
          <button className="small-btn" onClick={() => setOpen(i.id)}>
            자세히
          </button>
          <button className="primary small-btn" onClick={() => run(api.setIssueStatus(i.id, "done"))}>
            완료로 바꾸기
          </button>
        </div>
      ))}

      <div className="kanban">
        {COLUMNS.map((c) => {
          const list = byStatus(c.status);
          return (
            <section key={c.status} className={`kanban-col col-${c.status}`}>
              <h3 className="kanban-title" title={dev ? (c.devHint ?? c.hint) : c.hint}>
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
          onOpenChat={onOpenChat}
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
  // 대화가 다음 말을 기다리는 중(waiting_for_input)이면 일하는 중이 아니다
  const working = i.status === "in_progress" && !!i.runStatus && !isTerminal(i.runStatus) && i.runStatus !== "waiting_for_input";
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
        {i.mergedToMain && <span className="badge ok">{dev ? "main에 병합됨" : "내 폴더에 반영됨"} · 완료할까요?</span>}
        {i.status === "in_progress" && i.taskMode === "chat" && !working && <span className="small muted">대화로 작업 중</span>}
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
  return (
    <article className="issue-draft compact">
      {editing && (
        <Modal title="초안 고치기" size="lg" onClose={() => setEditing(false)}>
          <IssueEditor
            issue={i}
            workers={workers}
            onGoTeam={onGoTeam}
            onSave={(v) => run(api.updateIssue(i.id, v)).then(() => setEditing(false))}
          />
        </Modal>
      )}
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
  onOpenChat,
  onGoTeam,
  onClose,
}: {
  issue: Issue;
  workers: Agent[];
  dev: boolean;
  run: (p: Promise<unknown>) => Promise<unknown>;
  onOpenTask: (id: number) => void;
  onOpenChat: (id: number) => void;
  onGoTeam: () => void;
  onClose: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const chat = i.taskMode === "chat";
  // 대화가 다음 말을 기다리는 중이면 바쁘지 않다
  const busy = !!i.runStatus && !isTerminal(i.runStatus) && i.runStatus !== "waiting_for_input" && i.status === "in_progress";
  const est = fmtEstimate(i);
  const actual = fmtActual(i.actualMs);
  const act = (p: Promise<unknown>, close = false) => run(p).then(() => close && onClose());

  const confirmThen = async (title: string, message: string, label: string, p: () => Promise<unknown>) => {
    if (await askConfirm({ title, message, confirmLabel: label, danger: true })) act(p(), true);
  };

  const actions = editing ? null : (
    <>
      {i.status === "backlog" && (
        <>
          {/* 모달 아래 "취소"는 창 닫기로 읽히므로 이슈 취소임을 분명히 하고 확인을 받는다.
              지우기는 취소한 뒤에 (실수로 바로 사라지지 않게, 버튼도 4개로) */}
          <button
            className="ghost push-left"
            onClick={() =>
              confirmThen(
                `${i.key}를 취소할까요?`,
                "취소한 이슈는 보드 아래 '취소' 목록에 남아요. 언제든 대기로 되돌리거나 완전히 지울 수 있어요.",
                "이슈 취소",
                () => api.setIssueStatus(i.id, "canceled"),
              )
            }
          >
            이슈 취소
          </button>
          <button onClick={() => setEditing(true)}>고치기</button>
          {i.agentId && <button onClick={() => act(api.startIssues([i.id]), true)}>{i.agentName}에게 맡기기</button>}
          <button
            className="primary"
            title={dev ? "이슈 브랜치의 따로 작업 공간에서 대화하며 직접 작업해요" : "내 폴더와 따로 떨어진 곳에서 대화하며 직접 작업해요"}
            onClick={() => run(api.startIssueChat(i.id).then(onOpenChat))}
          >
            대화로 작업하기
          </button>
        </>
      )}
      {i.status === "in_progress" && chat && (
        <>
          <button className="push-left" onClick={() => onOpenChat(i.taskId!)}>
            대화 열기
          </button>
          <button
            className="primary"
            disabled={busy}
            title={busy ? "답이 끝난 뒤 누를 수 있어요" : undefined}
            onClick={() => act(api.submitIssueReview(i.id))}
          >
            작업 끝 → 확인 대기로
          </button>
        </>
      )}
      {i.status === "in_progress" && !chat && (
        <>
          {!busy && (
            <button className="push-left" onClick={() => act(api.setIssueStatus(i.id, "backlog"), true)}>
              대기로 되돌리기
            </button>
          )}
          {i.taskId && <button className="primary" onClick={() => onOpenTask(i.taskId!)}>{busy ? "작업 보기" : "무슨 일인지 보기"}</button>}
        </>
      )}
      {i.status === "in_review" && (
        <>
          {chat && <button onClick={() => onOpenChat(i.taskId!)}>대화 열기</button>}
          <button
            className="ghost push-left"
            onClick={() =>
              confirmThen("결과를 버리고 대기로 되돌릴까요?", "팀원이 따로 작업한 결과가 지워져요. 다시 시작하면 처음부터 해요.", "결과 버리기", () =>
                api.setIssueStatus(i.id, "backlog"),
              )
            }
          >
            결과 버리고 대기로
          </button>
          {i.mergedToMain ? (
            <button className="primary" onClick={() => act(api.setIssueStatus(i.id, "done"), true)}>
              완료로 바꾸기
            </button>
          ) : (
            <>
              <button onClick={() => act(api.setIssueStatus(i.id, "done"), true)}>적용 없이 완료</button>
              {i.taskId && (
                <button
                  className="primary"
                  onClick={() =>
                    chat
                      ? // 대화 뒤에 더 바뀐 것까지 브랜치에 고정한 뒤 바뀐 내용을 보여 준다
                        run(api.submitIssueReview(i.id).then(() => setReviewing(true)))
                      : onOpenTask(i.taskId!)
                  }
                >
                  확인하고 적용
                </button>
              )}
            </>
          )}
        </>
      )}
      {(i.status === "done" || i.status === "canceled") && (
        <>
          {i.status === "canceled" && !i.taskId && (
            <button
              className="ghost push-left"
              onClick={() =>
                confirmThen(`${i.key}를 완전히 지울까요?`, "보드에서 사라지고 되돌릴 수 없어요.", "완전히 지우기", () =>
                  api.deleteIssue(i.id),
                )
              }
            >
              완전히 지우기
            </button>
          )}
          {i.status === "canceled" && (
            <button className={i.taskId ? "push-left" : ""} onClick={() => act(api.setIssueStatus(i.id, "backlog"), true)}>
              대기로 되돌리기
            </button>
          )}
          {i.taskId && <button onClick={() => onOpenTask(i.taskId!)}>작업 기록 보기</button>}
        </>
      )}
    </>
  );

  return (
    <Modal
      size={reviewing ? "xl" : "md"}
      onClose={onClose}
      title={
        <>
          <span className="issue-key mono">{i.key}</span>
          <span className={`badge status-${i.status}`}>
            {STATUS_LABEL[i.status]}
            {dev ? ` · ${i.status}` : ""}
          </span>
        </>
      }
      footer={actions}
    >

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
            {i.mergedToMain && (
              <p className="issue-merged-ask">
                {mergedWord(dev)}. <strong>완료로 바꿀까요?</strong>
              </p>
            )}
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
            {reviewing && i.taskId && (
              <section className="issue-review">
                <h3 className="block-title">바뀐 내용</h3>
                <DiffPanel taskId={i.taskId} onChanged={() => run(Promise.resolve())} />
              </section>
            )}
          </>
        )}

    </Modal>
  );
}
