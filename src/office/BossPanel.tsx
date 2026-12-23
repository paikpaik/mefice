import { useState } from "react";
import { type Boss, type PendingRequest } from "../api";
import { Character } from "./Character";
import { OutfitEditor } from "./OutfitEditor";

const REQUEST_LABEL: Record<string, string> = {
  AskUserQuestion: "질문에 답해 주세요",
  ExitPlanMode: "계획을 확인해 주세요",
};

interface Props {
  boss: Boss;
  pending: PendingRequest[];
  onBossChange: (b: Boss) => void;
  onOpen: (r: PendingRequest) => void;
  onClose: () => void;
}

/** 사장 패널: 답을 기다리는 요청 목록 + 사장 꾸미기 (장비 슬롯, B2) */
export function BossPanel({ boss, pending, onBossChange, onOpen, onClose }: Props) {
  const [editing, setEditing] = useState(false);

  return (
    <aside className="agent-panel">
      <header className="card-header">
        <svg width="44" height="56" viewBox="-22 -56 44 60">
          <Character color={boss.color} avatar={boss.avatar} outfit={boss.outfit} badge="사장" />
        </svg>
        <div className="grow">
          <strong>{boss.name}</strong>
          <div className="small muted">나 (사장)</div>
        </div>
        <button onClick={onClose} aria-label="닫기">
          ×
        </button>
      </header>

      <h3>답을 기다리는 요청 {pending.length}건</h3>
      {pending.length === 0 ? (
        <p className="small muted">지금은 기다리는 요청이 없습니다.</p>
      ) : (
        <ul className="boss-requests">
          {pending.map((r) => (
            <li key={r.approvalId}>
              <button className="boss-request" onClick={() => onOpen(r)}>
                <strong>{REQUEST_LABEL[r.toolName] ?? "허락이 필요해요"}</strong>
                <span className="small muted">
                  {r.agentName} · {r.taskTitle}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}

      <button onClick={() => setEditing(true)}>꾸미기</button>
      {editing && <OutfitEditor boss={boss} onSaved={onBossChange} onClose={() => setEditing(false)} />}
    </aside>
  );
}
