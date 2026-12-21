import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { DevModeContext } from "../plain";
import { pressable } from "../a11y";
import { askConfirm } from "../components/Modal";
import { listen } from "@tauri-apps/api/event";
import {
  api,
  defaultChatOptions,
  errorMessage,
  EVENTS,
  isTerminal,
  type ChatDetail,
  type ChatOptions,
  type ChatSummary,
  type IssueStatus,
  type Run,
  type RunActivity,
  type RunDelta,
  type StoredEvent,
  type Todo,
} from "../api";
import { Markdown } from "./Markdown";
import { ToolCard } from "./ToolCard";
import { RequestCard } from "./RequestCards";
import { Composer } from "./Composer";
import { getLastChat, setLastChat } from "../workMemory";
import { fmtCost, fmtTokens } from "../components/Usage";

const ISSUE_STATUS_LABEL: Record<IssueStatus, string> = {
  draft: "초안",
  backlog: "대기",
  in_progress: "진행 중",
  in_review: "확인 대기",
  done: "완료",
  canceled: "취소",
};

function activityLabel(a: string | null): string | null {
  if (!a || a === "idle") return null;
  if (a === "thinking") return "생각 중…";
  if (a === "writing") return "답변 쓰는 중…";
  if (a.startsWith("tool:")) return "도구 사용 중…";
  return "응답 기다리는 중…";
}

/** 대화 화면 (v0.2 A단계 1번): 공식 Claude Code 대화 UI와 같은 기능을 Mefice 디자인으로 */
interface ScreenProps {
  initialChatId?: number | null;
  /** 대화를 팀에게 넘겨 PM 목표가 만들어졌을 때 */
  onHandoff?: (goalId: number) => void;
}

export function ChatScreen({ initialChatId = null, onHandoff }: ScreenProps) {
  const [chats, setChats] = useState<ChatSummary[]>([]);
  // 대상 없이 열면(대화 칸으로 돌아오면) 마지막으로 보던 대화를 다시 연다
  const [selected, setSelected] = useState<number | null>(() => initialChatId ?? getLastChat());
  useEffect(() => setLastChat(selected), [selected]);
  const [error, setError] = useState<string | null>(null);

  const loadChats = useCallback(() => api.listChats().then(setChats).catch((e) => setError(errorMessage(e))), []);
  useEffect(() => {
    loadChats();
    const un = listen<Run>(EVENTS.runUpdated, loadChats);
    return () => {
      un.then((f) => f());
    };
  }, [loadChats]);

  return (
    <div className="chat">
      <aside className="chat-list">
        <button className={`goal-new ${selected === null ? "active" : ""}`} onClick={() => setSelected(null)}>
          + 새 대화
        </button>
        {chats.map((c) => (
          <div
            key={c.id}
            className={`goal-item ${selected === c.id ? "active" : ""}`}
            {...pressable(() => setSelected(c.id), selected === c.id)}
          >
            <div className="task-title">{c.title}</div>
            <div className="small muted">
              {c.status === "running" || c.status === "waiting_for_approval" ? "응답 중" : new Date(c.updatedAt).toLocaleString()}
            </div>
          </div>
        ))}
      </aside>
      <section className="chat-main">
        {error && <p className="error">{error}</p>}
        {selected === null ? (
          <NewChat onStarted={(id) => { setSelected(id); loadChats(); }} />
        ) : (
          <ChatView key={selected} chatId={selected} onNewChat={() => setSelected(null)} onHandoff={onHandoff} />
        )}
      </section>
    </div>
  );
}

function NewChat({ onStarted }: { onStarted: (id: number) => void }) {
  const [options, setOptions] = useState<ChatOptions>(defaultChatOptions);
  return (
    <div className="chat-view">
      <div className="chat-empty">
        <h2>무엇을 도와드릴까요?</h2>
        <p className="muted">간단한 일은 여기서 바로 맡기세요. 큰 일은 PM 탭에서 팀에게 맡길 수 있습니다.</p>
      </div>
      <Composer
        busy={false}
        draftKey="chat:new"
        options={options}
        onOptions={setOptions}
        onSend={async (text, images) => onStarted(await api.startChat(text, options, images))}
      />
    </div>
  );
}

function ChatView({
  chatId,
  onNewChat,
  onHandoff,
}: {
  chatId: number;
  onNewChat: () => void;
  onHandoff?: (goalId: number) => void;
}) {
  const dev = useContext(DevModeContext);
  const [detail, setDetail] = useState<ChatDetail | null>(null);
  const [events, setEvents] = useState<StoredEvent[]>([]);
  const [stream, setStream] = useState("");
  const [activity, setActivity] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cost, setCost] = useState<number | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const runIds = useRef<Set<number>>(new Set());

  // 이 대화의 비용 (런타임이 보고한 API 정가 환산값의 합)
  const loadCost = useCallback(
    () =>
      api
        .getTaskUsage(chatId)
        .then((rows) => {
          const vals = rows.map((r) => r.totals.costUsd).filter((c): c is number => c != null);
          setCost(vals.length ? vals.reduce((a, b) => a + b, 0) : null);
        })
        .catch(() => {}),
    [chatId],
  );

  const load = useCallback(
    () =>
      api
        .getChat(chatId)
        .then((d) => {
          setDetail(d);
          setEvents(d.events);
          runIds.current = new Set(d.events.map((e) => e.runId).concat(d.run ? [d.run.id] : []));
        })
        .catch((e) => setError(errorMessage(e))),
    [chatId],
  );

  useEffect(() => {
    load();
    const unEvent = listen<StoredEvent>(EVENTS.runEvent, ({ payload }) => {
      if (!runIds.current.has(payload.runId)) return;
      setEvents((prev) => (prev.some((e) => e.runId === payload.runId && e.seq === payload.seq) ? prev : [...prev, payload]));
      // 완성된 메시지가 오면 스트리밍 버퍼를 비운다
      if (payload.kind === "text" || payload.kind === "turn_result" || payload.kind === "tool_use") setStream("");
      if (payload.kind.startsWith("approval")) load();
    });
    const unRun = listen<Run>(EVENTS.runUpdated, ({ payload }) => {
      if (payload.taskId !== chatId) return;
      runIds.current.add(payload.id);
      setDetail((d) => (d ? { ...d, run: payload } : d));
      if (payload.status === "waiting_for_approval" || isTerminal(payload.status)) load();
    });
    const unDelta = listen<RunDelta>(EVENTS.runDelta, ({ payload }) => {
      if (payload.taskId === chatId) setStream((s) => s + payload.text);
    });
    const unAct = listen<RunActivity>(EVENTS.runActivity, ({ payload }) => {
      if (payload.taskId === chatId) setActivity(payload.activity);
    });
    loadCost();
    const unUsage = listen<number>(EVENTS.usageUpdated, ({ payload }) => {
      if (payload === chatId) loadCost();
    });
    return () => {
      [unEvent, unRun, unDelta, unAct, unUsage].forEach((u) => u.then((f) => f()));
    };
  }, [chatId, load, loadCost]);

  useEffect(() => endRef.current?.scrollIntoView({ block: "end" }), [events.length, stream, detail?.pending.length]);

  const run = detail?.run;
  const busy = !!run && ["queued", "running", "waiting_for_approval", "cancelling"].includes(run.status);

  // 최신 할 일 목록 (에이전트가 매번 전체 목록을 보낸다)
  const todos: Todo[] | null = useMemo(() => {
    for (let i = events.length - 1; i >= 0; i--) {
      const e = events[i];
      if (e.kind === "tool_use" && e.name === "TodoWrite" && e.input?.todos) return e.input.todos;
    }
    return null;
  }, [events]);

  // 현재 컨텍스트: 마지막 턴의 직전 호출 크기, 그 뒤에 압축했다면 압축 후 크기
  const context = useMemo(() => {
    let window: number | null = null;
    for (const e of events) if (e.kind === "turn_result" && e.contextWindow) window = e.contextWindow;
    for (let i = events.length - 1; i >= 0; i--) {
      const e = events[i];
      if (e.kind === "compacted" && e.postTokens != null) return { used: e.postTokens, window };
      if (e.kind === "turn_result" && e.contextTokens) return { used: e.contextTokens, window };
    }
    return null;
  }, [events]);

  const handoff = useMemo(() => handoffOf(events), [events]);

  if (!detail) return <p className="muted">{error ?? "불러오는 중…"}</p>;

  const issue = detail.issue;

  return (
    <div className="chat-view">
      {issue && (
        <div className="chat-issue-bar small">
          <span className="issue-key mono">{issue.key}</span>
          <strong className="issue-title">{issue.title}</strong>
          {dev && issue.branch && <span className="mono muted">{issue.branch}</span>}
          {issue.status === "in_progress" ? (
            <button
              className="small-btn"
              disabled={busy}
              title={busy ? "답이 끝난 뒤 누를 수 있어요" : "이슈 화면에서 바뀐 내용을 확인하고 적용해요"}
              onClick={() =>
                api
                  .submitIssueReview(issue.id)
                  .then(load)
                  .catch((e) => setError(errorMessage(e)))
              }
            >
              작업 끝 → 확인 대기로
            </button>
          ) : (
            <span className={`badge status-${issue.status}`}>{ISSUE_STATUS_LABEL[issue.status]}</span>
          )}
        </div>
      )}
      <div className="messages chat-messages">
        <MessageList events={events} />
        {stream && (
          <div className="msg-assistant streaming">
            <Markdown text={stream} />
          </div>
        )}
        {busy && !stream && activityLabel(activity) && <div className="activity small muted">{activityLabel(activity)}</div>}
        {detail.pending.map((ap) => (
          <RequestCard key={ap.id} ap={ap} onError={setError} />
        ))}
        {handoff && !busy && (
          <HandoffCard
            chatId={chatId}
            handoff={handoff}
            onDone={onHandoff}
            onStay={() => api.chatSend(chatId, "팀에게 넘기지 말고 여기서 직접 진행해 줘.").catch((e) => setError(errorMessage(e)))}
            onError={setError}
          />
        )}
        {run?.status === "failed" && run.error && <p className="error small">{run.error}</p>}
        <div ref={endRef} />
      </div>

      {todos && todos.some((t) => t.status !== "completed") && <TodoPanel todos={todos} />}
      {error && <p className="error small">{error}</p>}

      <div className="chat-meter small muted">
        {context && (
          <span title="모델이 한 번에 보는 대화 분량입니다. 가득 차면 /compact로 압축하세요.">
            컨텍스트 {fmtTokens(context.used)}
            {context.window ? ` / ${fmtTokens(context.window)} (${Math.max(1, Math.round((context.used / context.window) * 100))}%)` : ""}
          </span>
        )}
        {cost != null && (
          <span title="런타임이 보고한 API 정가 환산값입니다. 구독 로그인이라면 실제 청구액이 아닙니다.">
            이 대화 {fmtCost(cost)} (정가 환산)
          </span>
        )}
      </div>

      <Composer
        busy={busy}
        draftKey={`chat:${chatId}`}
        onNewChat={onNewChat}
        options={detail.options}
        onOptions={async (o) => {
          setDetail({ ...detail, options: o });
          try {
            await api.chatSetOptions(chatId, o);
          } catch (e) {
            setError(errorMessage(e));
          }
        }}
        onStop={() => api.chatInterrupt(chatId).catch((e) => setError(errorMessage(e)))}
        onSend={async (text, images) => {
          setError(null);
          await api.chatSend(chatId, text, images);
        }}
      />
    </div>
  );
}

/** 이벤트를 대화 형태로: 사용자 말풍선, 에이전트 마크다운, 도구 카드(결과를 짝지어) */
function MessageList({ events }: { events: StoredEvent[] }) {
  const results = new Map<string, Extract<StoredEvent, { kind: "tool_result" }>>();
  const restored = new Set<number>();
  for (const e of events) {
    if (e.kind === "tool_result") results.set(e.toolUseId, e);
    if (e.kind === "restored") restored.add(e.checkpointId);
  }

  return (
    <>
      {events.map((e) => {
        const key = `${e.runId}-${e.seq}`;
        switch (e.kind) {
          case "user_message":
            return (
              <div key={key} className="msg-user-row">
                <div className="msg msg-user">
                  {e.images ? <div className="img-chip">이미지 {e.images}장</div> : null}
                  {e.text}
                </div>
              </div>
            );
          case "text":
            return (
              <div key={key} className="msg-assistant">
                <Markdown text={stripHandoff(e.text)} />
              </div>
            );
          case "tool_use":
            // 할 일 목록은 아래 패널로, 질문·계획은 요청 카드로 보여준다
            if (e.name === "TodoWrite" || e.name === "AskUserQuestion" || e.name === "ExitPlanMode") return null;
            return <ToolCard key={key} use={e} result={results.get(e.toolUseId)} />;
          case "permission_denied":
            return (
              <div key={key} className="msg-system">
                허용되지 않은 도구: {e.toolName}
              </div>
            );
          case "checkpoint":
            return <CheckpointLine key={key} e={e} done={restored.has(e.checkpointId)} />;
          case "restored":
            return (
              <div key={key} className="msg-system">
                파일 {e.restored}개를 응답 전으로 되돌렸습니다
                {e.skipped.length > 0 && (
                  <span className="warn-text"> · 그 뒤 직접 고친 파일 {e.skipped.length}개는 그대로 두었습니다 ({e.skipped.join(", ")})</span>
                )}
              </div>
            );
          case "compacted":
            return (
              <div key={key} className="msg-system">
                대화를 압축했습니다
                {e.preTokens != null && e.postTokens != null
                  ? ` (${e.preTokens.toLocaleString()} → ${e.postTokens.toLocaleString()} 토큰)`
                  : ""}
              </div>
            );
          case "notice":
            return (
              <div key={key} className="msg-system">
                {e.text}
              </div>
            );
          case "turn_result":
            return e.isError ? (
              <div key={key} className="msg-system error-text">
                응답 중 문제가 생겼습니다 ({e.subtype})
              </div>
            ) : null;
          default:
            return null;
        }
      })}
    </>
  );
}

function TodoPanel({ todos }: { todos: Todo[] }) {
  const done = todos.filter((t) => t.status === "completed").length;
  return (
    <div className="todo-panel">
      <div className="small muted">
        할 일 {done}/{todos.length}
      </div>
      <ul className="plain">
        {todos.map((t, i) => (
          <li key={i} className={`todo ${t.status}`}>
            <span className="todo-mark">{t.status === "completed" ? "✓" : t.status === "in_progress" ? "▸" : "○"}</span>
            {t.status === "in_progress" ? t.activeForm : t.content}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** 응답에서 바뀐 파일 · 되돌리기 (응답 전 상태로) */
function CheckpointLine({ e, done }: { e: Extract<StoredEvent, { kind: "checkpoint" }>; done: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const more = e.total - e.files.length;
  const restore = async () => {
    const list = e.files.join("\n") + (more > 0 ? `\n외 ${more}개` : "");
    const ok = await askConfirm({
      title: "이 응답에서 바뀐 파일을 되돌릴까요?",
      message: `응답 전 상태로 돌아가요.\n\n${list}`,
      confirmLabel: "되돌리기",
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    setError(null);
    try {
      await api.restoreCheckpoint(e.checkpointId);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="checkpoint-line small" title={e.files.join("\n")}>
      <span className="muted">파일 {e.total}개 바뀜</span>
      {!done && (
        <button className="link" disabled={busy} onClick={restore}>
          되돌리기
        </button>
      )}
      {error && <span className="error">{error}</span>}
    </div>
  );
}

// ---------- 팀에게 넘기기 (큰 일은 대화 비서가 [팀에게] 표시로 제안한다) ----------

const HANDOFF_MARK = "[팀에게]";

interface Handoff {
  /** 이 제안을 구분하는 키 (같은 제안을 두 번 넘기지 않게) */
  key: string;
  summary: string;
  /** PM에게 보낼 목표 글 */
  goal: string;
}

function stripHandoff(text: string): string {
  return text
    .split("\n")
    .filter((l) => !l.replace(/[`*]/g, "").trim().startsWith(HANDOFF_MARK))
    .join("\n")
    .trimEnd();
}

/** 마지막 응답이 팀에게 넘기자는 제안이면 그 내용을 돌려준다 (그 뒤에 사용자가 말했으면 없음) */
function handoffOf(events: StoredEvent[]): Handoff | null {
  let lastUser: string | null = null;
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (e.kind === "user_message") return null;
    if (e.kind !== "text") continue;
    const line = e.text.split("\n").map((l) => l.replace(/[`*]/g, "").trim()).find((l) => l.startsWith(HANDOFF_MARK));
    if (!line) return null;
    for (let j = i - 1; j >= 0; j--) {
      const u = events[j];
      if (u.kind === "user_message") {
        lastUser = u.text;
        break;
      }
    }
    const summary = line.slice(HANDOFF_MARK.length).trim() || "대화에서 정리한 일";
    const plan = stripHandoff(e.text);
    const goal = [summary, lastUser ? `\n## 사장의 요청\n${lastUser}` : "", plan ? `\n## 대화에서 정리한 내용\n${plan}` : ""].join("\n").trim();
    return { key: `${e.runId}-${e.seq}`, summary, goal };
  }
  return null;
}

function HandoffCard({
  chatId,
  handoff,
  onDone,
  onStay,
  onError,
}: {
  chatId: number;
  handoff: Handoff;
  onDone?: (goalId: number) => void;
  onStay: () => void;
  onError: (m: string) => void;
}) {
  const storeKey = `mefice.handoff.${chatId}.${handoff.key}`;
  const [goalId, setGoalId] = useState<number | null>(() => {
    try {
      const v = localStorage.getItem(storeKey);
      return v ? Number(v) : null;
    } catch {
      return null;
    }
  });
  const [busy, setBusy] = useState(false);

  async function send() {
    setBusy(true);
    try {
      const id = await api.pmSend(null, handoff.goal);
      try {
        localStorage.setItem(storeKey, String(id));
      } catch {
        /* 표시 편의 기능이라 저장 실패는 무시 */
      }
      setGoalId(id);
      onDone?.(id);
    } catch (e) {
      onError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  if (goalId != null) {
    return (
      <div className="req-card handoff-card">
        <div className="row">
          <span className="badge info">팀에게 넘김</span>
          <span className="grow">{handoff.summary}</span>
          {onDone && (
            <button onClick={() => onDone(goalId)}>
              진행 보기 →
            </button>
          )}
        </div>
      </div>
    );
  }
  return (
    <div className="req-card handoff-card">
      <div className="req-title">이 일은 팀에게 맡기는 게 좋겠어요</div>
      <div>{handoff.summary}</div>
      <div className="small muted">PM이 일을 나눠 알맞은 팀원에게 맡기고, 끝나면 결과를 모아 알려 드려요.</div>
      <div className="row wrap">
        <button className="primary" disabled={busy} onClick={send}>
          팀에게 넘기기
        </button>
        <button disabled={busy} onClick={onStay}>
          그냥 여기서 해 줘
        </button>
      </div>
    </div>
  );
}
