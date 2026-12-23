import { useCallback, useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import {
  api,
  defaultChatOptions,
  errorMessage,
  EVENTS,
  isTerminal,
  type Boss,
  type ChatOptions,
  type ChatSummary,
  type Dashboard,
  type GoalSummary,
  type MemoryNote,
  type OfficeAgent,
  type OfficeState,
  type PendingRequest,
} from "../api";
import { Composer } from "../chat/Composer";
import { Character } from "../office/Character";
import { MemoryNotes } from "../components/MemoryNotes";
import { StartGuide, type GuideProgress } from "../components/StartGuide";
import { fmtCost } from "../components/Usage";
import type { WorkView } from "./Work";

const REQUEST_LABEL: Record<string, string> = {
  AskUserQuestion: "질문에 답해 주세요",
  ExitPlanMode: "계획을 확인해 주세요",
};

const STATE_LABEL: Record<OfficeState, string> = {
  working: "작업 중",
  needs_input: "확인 기다림",
  error: "문제 생김",
  queued: "곧 시작",
  done: "방금 끝냄",
  idle: "쉬는 중",
};

/** 오늘 0시와 이번 주 월요일 0시 (사용자 시간대) */
function periodStarts(now = new Date()) {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const week = new Date(today);
  week.setDate(today.getDate() - ((today.getDay() + 6) % 7));
  return { today: today.getTime(), week: week.getTime() };
}

/** 3시간 20분 / 45분 / 1분 미만 */
function fmtWork(ms: number) {
  const m = Math.round(ms / 60000);
  if (m < 1) return ms > 0 ? "1분 미만" : "0분";
  const h = Math.floor(m / 60);
  return h ? `${h}시간${m % 60 ? ` ${m % 60}분` : ""}` : `${m}분`;
}

interface Item {
  key: string;
  title: string;
  sub: string;
  at: number;
  view: WorkView;
  live: boolean;
}

function chatItem(c: ChatSummary): Item {
  const live = c.status === "running" || c.status === "queued" || c.status === "waiting_for_approval";
  return {
    key: `c${c.id}`,
    title: c.title,
    sub: live ? "대화 · 응답 중" : "대화",
    at: c.updatedAt,
    view: { kind: "chat", id: c.id },
    live,
  };
}

function goalItem(g: GoalSummary): Item {
  const pm = g.latestRun && !isTerminal(g.latestRun.status);
  const live = !!pm || g.activeChildren > 0;
  return {
    key: `g${g.id}`,
    title: g.title,
    sub: g.activeChildren > 0 ? `팀 · 팀원 ${g.activeChildren}명 작업 중` : pm ? "팀 · PM 정리 중" : "팀에게 맡긴 일",
    at: g.lastMessage?.createdAt ?? g.createdAt,
    view: { kind: "goal", id: g.id },
    live,
  };
}

/** 홈: 입력창 하나로 일을 맡기고, 확인할 것과 진행 중인 일을 한눈에 */
export function Home({ onOpen, onTeam }: { onOpen: (v: WorkView) => void; onTeam: () => void }) {
  const [boss, setBoss] = useState<Boss | null>(null);
  const [pending, setPending] = useState<PendingRequest[]>([]);
  const [crew, setCrew] = useState<OfficeAgent[]>([]);
  const [memory, setMemory] = useState<MemoryNote[]>([]);
  const [dash, setDash] = useState<Dashboard | null>(null);
  const [weekCost, setWeekCost] = useState<number | null>(null);
  const [items, setItems] = useState<Item[]>([]);
  const [options, setOptions] = useState<ChatOptions>(defaultChatOptions);
  const [error, setError] = useState<string | null>(null);
  const [guide, setGuide] = useState<GuideProgress>({ loaded: false, hasWorker: false, hasTask: false, hasResult: false });

  const load = useCallback(
    () =>
      Promise.all([
        api.getPendingRequests(),
        api.listChats(),
        api.listGoals(),
        api.getOfficeState(),
        api.getMemoryNotes(),
        api.getDashboard(periodStarts().today, periodStarts().week),
        api.getUsageSummary(periodStarts().week),
      ])
        .then(([p, chats, goals, office, notes, d, usage]) => {
          setPending(p);
          setCrew(office);
          setMemory(notes);
          setDash(d);
          setWeekCost(usage.totals.costUsd);
          setItems([...chats.map(chatItem), ...goals.map(goalItem)].sort((a, b) => b.at - a.at));
          setGuide({
            loaded: true,
            hasWorker: office.some((o) => o.agent.kind === "worker"),
            hasTask: chats.length + goals.length > 0,
            // 대화는 답을 마치면 다음 말을 기다리는 상태가 된다
            hasResult:
              chats.some((c) => c.status === "succeeded" || c.status === "waiting_for_input") ||
              goals.some((g) => g.latestRun?.status === "succeeded"),
          });
        })
        .catch((e) => setError(errorMessage(e))),
    [],
  );

  useEffect(() => {
    api.getBoss().then(setBoss).catch(() => {});
    load();
    let timer: number | undefined;
    const debounced = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(load, 300);
    };
    const unRun = listen(EVENTS.runUpdated, debounced);
    const unMsg = listen(EVENTS.pmMessage, debounced);
    return () => {
      window.clearTimeout(timer);
      unRun.then((f) => f());
      unMsg.then((f) => f());
    };
  }, [load]);

  const live = items.filter((i) => i.live);
  const recent = items.filter((i) => !i.live).slice(0, 6);

  return (
    <div className="home">
      <StartGuide
        progress={guide}
        onHire={onTeam}
        onTryExample={async () => {
          const id = await api.startChat(
            "이 폴더에 어떤 파일들이 있는지 살펴보고, 무엇을 하는 폴더인지 한 장으로 요약해 줘. 파일은 고치지 말고 읽기만 해 줘.",
            // 처음 쓰는 사람에게 허락 요청이 뜨지 않게 읽기 도구만 (src-tauri live_시작_가이드_예시와 같은 설정)
            { ...defaultChatOptions(), readOnly: true },
          );
          onOpen({ kind: "chat", id });
        }}
        onOpenResult={() => items[0] && onOpen(items[0].view)}
        onIssues={() => onOpen({ kind: "issues", id: null })}
        onRoutines={() => onOpen({ kind: "routines", id: null })}
      />
      <section className="home-ask">
        <span className="sticker" aria-hidden>
          새 업무
        </span>
        <div className="home-hello">
          {boss && (
            <svg viewBox="-17 -50 34 30" className="hello-face" aria-hidden>
              <Character color={boss.color} avatar={boss.avatar} outfit={boss.outfit} />
            </svg>
          )}
          <h1 className="display">오늘 뭐 맡길까요, {boss?.name ?? "사장"}님?</h1>
        </div>
        <Composer
          busy={false}
          draftKey="home"
          options={options}
          onOptions={setOptions}
          onSend={async (text, images) => onOpen({ kind: "chat", id: await api.startChat(text, options, images) })}
        />
        <p className="small muted">
          작은 일은 바로 끝내고, 큰 일이면 팀에게 넘기자고 알려 드려요.{" "}
          <button className="link" onClick={() => onOpen({ kind: "goal", id: null })}>
            처음부터 팀에게 맡기기 →
          </button>{" "}
          <button className="link" onClick={() => onOpen({ kind: "issues", id: null })}>
            이슈로 쌓아 두고 하나씩 하기 →
          </button>
        </p>
      </section>

      {error && <p className="error">{error}</p>}

      {dash && (
        <section className="stats" aria-label="이번 주 요약">
          <Stat label="오늘 끝낸 일" value={dash.doneToday} />
          <Stat label="이번 주 끝낸 일" value={dash.doneWeek} sub={dash.chatsWeek ? `대화 ${dash.chatsWeek}개` : undefined} />
          <Stat
            label="적용 기다림"
            value={dash.awaitingApply}
            sub={dash.awaitingApply ? "확인하고 적용하기 →" : "밀린 확인 없음"}
            hot={dash.awaitingApply > 0}
            onClick={dash.awaitingApply ? () => onOpen({ kind: "task", id: null }) : undefined}
          />
          <Stat label="이번 주 사용량" value={weekCost == null ? "—" : fmtCost(weekCost)} sub="API 요금 기준 환산" />
        </section>
      )}

      {pending.length > 0 && (
        <section className="home-block alert">
          <h2 className="block-title">
            사장 확인 필요 <span className="count">{pending.length}</span>
          </h2>
          <ul className="list">
            {pending.map((r) => (
              <li key={r.approvalId}>
                <button
                  className="list-row"
                  onClick={() => onOpen({ kind: r.taskMode === "chat" ? "chat" : "task", id: r.taskId })}
                >
                  <strong>{REQUEST_LABEL[r.toolName] ?? "허락이 필요해요"}</strong>
                  <span className="muted">
                    {r.agentName} · {r.taskTitle}
                  </span>
                  <span className="arrow">→</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {memory.length > 0 && <MemoryNotes notes={memory} onChange={load} />}

      <section className="home-crew">
        <h2 className="block-title">
          지금 사무실 <span className="count">{crew.length}</span>
          <button className="link small" onClick={onTeam}>
            팀 전체 보기 →
          </button>
        </h2>
        {crew.length === 0 ? (
          <button className="crew-empty" onClick={onTeam}>
            아직 팀원이 없어요. ‘출시 준비팀’ 같은 팀 묶음으로 한 번에 고용해 보세요 →
          </button>
        ) : (
          <div className="crew-grid">
            {crew.map((c) => (
              <CrewCard
                key={c.agent.id}
                crew={c}
                week={dash?.members.find((m) => m.agentId === c.agent.id)}
                onOpen={onOpen}
                onTeam={onTeam}
              />
            ))}
          </div>
        )}
      </section>

      <div className="home-grid">
        <section className="home-block">
          <h2 className="block-title">진행 중</h2>
          {live.length === 0 ? <p className="muted small">지금 돌아가는 일이 없어요.</p> : <ItemList items={live} onOpen={onOpen} />}
        </section>
        <section className="home-block">
          <h2 className="block-title">최근</h2>
          {recent.length === 0 ? (
            <p className="muted small">아직 맡긴 일이 없어요. 위 입력창에 첫 일을 적어 보세요.</p>
          ) : (
            <ItemList items={recent} onOpen={onOpen} />
          )}
        </section>
      </div>
    </div>
  );
}

function Stat({
  label,
  value,
  sub,
  hot,
  onClick,
}: {
  label: string;
  value: number | string;
  sub?: string;
  hot?: boolean;
  onClick?: () => void;
}) {
  const body = (
    <>
      <span className="stat-label">{label}</span>
      <strong className="stat-value">{value}</strong>
      {sub && <span className="stat-sub">{sub}</span>}
    </>
  );
  return onClick ? (
    <button className={`stat ${hot ? "hot" : ""}`} onClick={onClick}>
      {body}
    </button>
  ) : (
    <div className={`stat ${hot ? "hot" : ""}`}>{body}</div>
  );
}

function CrewCard({
  crew,
  week,
  onOpen,
  onTeam,
}: {
  crew: OfficeAgent;
  week?: { done: number; workMs: number };
  onOpen: (v: WorkView) => void;
  onTeam: () => void;
}) {
  const { agent, state } = crew;
  const task = crew.active[0] ?? crew.last;
  const busy = state === "working" || state === "needs_input" || state === "queued";
  return (
    <button
      className={`crew-card state-${state}`}
      style={{ ["--crew" as string]: agent.color }}
      onClick={() => (task && busy ? onOpen({ kind: "task", id: task.taskId }) : onTeam())}
    >
      <span className="crew-stage">
        <svg viewBox="-20 -56 40 61" aria-hidden>
          <Character color={agent.color} avatar={agent.profile.avatar} badge={agent.kind === "pm" ? "PM" : null} />
        </svg>
        <span className="crew-state">{STATE_LABEL[state]}</span>
      </span>
      <span className="crew-info">
        <strong>{agent.name}</strong>
        <span className="muted small ellipsis">
          {agent.kind === "pm" ? "팀장" : [agent.profile.team, agent.role].filter(Boolean).join(" · ")}
        </span>
        <span className="crew-task small ellipsis">{busy && task ? task.taskTitle : "\u00a0"}</span>
        {week && (
          <span className="crew-week small">
            이번 주 <b>{week.done}건</b> · {fmtWork(week.workMs)}
          </span>
        )}
      </span>
    </button>
  );
}

function ItemList({ items, onOpen }: { items: Item[]; onOpen: (v: WorkView) => void }) {
  return (
    <ul className="list">
      {items.map((i) => (
        <li key={i.key}>
          <button className="list-row" onClick={() => onOpen(i.view)}>
            {i.live && <span className="live-dot" aria-hidden />}
            <strong className="ellipsis">{i.title}</strong>
            <span className="muted small">{i.sub}</span>
            <span className="arrow">→</span>
          </button>
        </li>
      ))}
    </ul>
  );
}
