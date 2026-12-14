import { useEffect, useState } from "react";
import { recallWork, rememberWork } from "../workMemory";
import { ChatScreen } from "../chat/ChatScreen";
import { PmChat } from "./PmChat";
import { Tasks } from "./Tasks";
import { Issues } from "./Issues";
import { Routines } from "./Routines";

/** 일 화면에서 열 대상. id가 null이면 새로 시작 */
export type WorkView = { kind: "chat" | "issues" | "goal" | "task" | "routines"; id: number | null };

const SEGMENTS: { kind: WorkView["kind"]; label: string; hint: string }[] = [
  { kind: "chat", label: "대화", hint: "바로 처리한 일" },
  { kind: "issues", label: "이슈", hint: "정리해 둔 할 일 (나중에 시작)" },
  { kind: "goal", label: "팀에게 맡긴 일", hint: "PM이 나눠서 맡긴 일" },
  { kind: "task", label: "팀원 작업", hint: "결과 확인·적용" },
  { kind: "routines", label: "반복 업무", hint: "정해진 때마다 자동으로" },
];

interface Props {
  initial: WorkView;
  /** 이 화면을 연 "열기" 번호. 같은 번호로 다시 그려지면(다른 탭에 갔다 오면) 보던 칸을 되살린다 */
  openNonce: number;
  canIsolate: boolean;
  onGoTeam: () => void;
}

/** 일: 맡긴 일 전부. 대화 / 이슈 / 팀에게 맡긴 일 / 팀원 작업(결과 적용) */
export function Work({ initial, openNonce, canIsolate, onGoTeam }: Props) {
  const [view, setView] = useState<WorkView & { nonce: number }>(() => {
    const saved = recallWork(openNonce);
    // 대화는 마지막으로 보던 대화로 (대화 화면이 따로 기억한다)
    if (saved) return { ...saved, id: saved.kind === "chat" ? null : saved.id, nonce: 0 };
    return { ...initial, nonce: 0 };
  });
  useEffect(() => rememberWork(openNonce, { kind: view.kind, id: view.id }), [openNonce, view]);
  const open = (v: WorkView) => setView({ ...v, nonce: Date.now() });

  return (
    <div className="work">
      <div className="segments" role="tablist">
        {SEGMENTS.map((s) => (
          <button
            key={s.kind}
            role="tab"
            aria-selected={view.kind === s.kind}
            className={`segment ${view.kind === s.kind ? "active" : ""}`}
            onClick={() => open({ kind: s.kind, id: null })}
            title={s.hint}
          >
            {s.label}
          </button>
        ))}
      </div>
      <div className="work-body">
        {view.kind === "chat" && (
          <ChatScreen
            key={view.nonce}
            initialChatId={view.id}
            onHandoff={(goalId) => open({ kind: "goal", id: goalId })}
          />
        )}
        {view.kind === "issues" && (
          <Issues
            key={view.nonce}
            onOpenTask={(id) => open({ kind: "task", id })}
            onOpenChat={(id) => open({ kind: "chat", id })}
            onGoTeam={onGoTeam}
          />
        )}
        {view.kind === "goal" && (
          <PmChat
            key={view.nonce}
            initialGoalId={view.id}
            onOpenTask={(id) => open({ kind: "task", id })}
            onGoTeam={onGoTeam}
          />
        )}
        {view.kind === "routines" && <Routines key={view.nonce} onOpen={open} />}
        {view.kind === "task" && (
          <Tasks key={view.nonce} focusTaskId={view.id} canIsolate={canIsolate} onGoTeam={onGoTeam} />
        )}
      </div>
    </div>
  );
}
