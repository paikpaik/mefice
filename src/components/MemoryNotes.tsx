import { useEffect, useState } from "react";
import { api, errorMessage, type MemoryNote } from "../api";
import { Character } from "../office/Character";

/** 받침이 있으면 "이", 없으면 "가" (한글이 아니면 "이(가)") */
export function subjectJosa(name: string) {
  const code = name.charCodeAt(name.length - 1) - 0xac00;
  if (code < 0 || code > 11171) return "이(가)";
  return code % 28 ? "이" : "가";
}

/**
 * 새로 기억한 것 (S2): 팀원별로 묶어 보여 주고, 사장이 맞다고 확인하거나 바로 고친다.
 * 틀린 기억은 다음 작업을 틀리게 만들기 때문에 홈에서 눈에 띄게 보여 준다.
 */
export function MemoryNotes({ notes, onChange }: { notes: MemoryNote[]; onChange: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const groups = new Map<number, MemoryNote[]>();
  for (const n of notes) groups.set(n.agentId, [...(groups.get(n.agentId) ?? []), n]);

  const act = (p: Promise<unknown>) =>
    p.then(onChange).catch((e) => setError(errorMessage(e)));

  return (
    <section className="home-block memory-block">
      <h2 className="block-title">
        새로 기억한 것 <span className="count">{notes.length}</span>
        <button className="link small" onClick={() => act(api.markMemoryNotesSeen(notes.map((n) => n.id)))}>
          모두 맞아요
        </button>
      </h2>
      <p className="muted small">팀원이 일하면서 기억한 내용이에요. 다음 일부터 이대로 일하니, 틀린 게 있으면 바로 고쳐 주세요.</p>
      {[...groups.values()].map((list) => {
        const a = list[0];
        return (
          <div key={a.agentId} className="memory-group">
            <div className="memory-who">
              <svg viewBox="-17 -50 34 30" className="memory-face" style={{ background: `color-mix(in srgb, ${a.agentColor} 22%, var(--surface))` }} aria-hidden>
                <Character color={a.agentColor} avatar={a.agentAvatar} />
              </svg>
              <strong>
                {a.agentName}
                {subjectJosa(a.agentName)} 새로 기억한 것 {list.length}개
              </strong>
            </div>
            <ul className="memory-list">
              {list.map((n) => (
                <MemoryItem key={n.id} n={n} act={act} />
              ))}
            </ul>
          </div>
        );
      })}
      {error && <p className="error small">{error}</p>}
    </section>
  );
}

function MemoryItem({ n, act }: { n: MemoryNote; act: (p: Promise<unknown>) => void }) {
  const [editing, setEditing] = useState<string | null>(null);
  if (editing !== null)
    return (
      <li className="memory-item editing">
        <input
          autoFocus
          value={editing}
          onChange={(e) => setEditing(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) act(api.editMemoryNote(n.id, editing));
            if (e.key === "Escape") setEditing(null);
          }}
        />
        <button className="primary small-btn" onClick={() => act(api.editMemoryNote(n.id, editing))}>
          저장
        </button>
        <button className="small-btn" onClick={() => setEditing(null)}>
          취소
        </button>
      </li>
    );
  return (
    <li className="memory-item">
      <span className="memory-text">
        {n.text}
        {n.taskTitle && <span className="muted small"> · {n.taskTitle}</span>}
      </span>
      <button className="small-btn" onClick={() => act(api.markMemoryNotesSeen([n.id]))}>
        맞아요
      </button>
      <button className="small-btn" onClick={() => setEditing(n.text)}>
        고치기
      </button>
      <button className="small-btn ghost" title="이 기억 지우기" onClick={() => act(api.editMemoryNote(n.id, ""))}>
        지우기
      </button>
    </li>
  );
}

/** 회사 지침 (S2): 모든 팀원·대화에 공통으로 전달된다 */
export function CompanyRules() {
  const [text, setText] = useState<string | null>(null);
  const [saved, setSaved] = useState("");
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => {
    api
      .getCompanyRules()
      .then((t) => {
        setText(t);
        setSaved(t);
      })
      .catch((e) => setMsg(errorMessage(e)));
  }, []);

  if (text === null) return msg ? <p className="error small">{msg}</p> : null;
  const dirty = text.trim() !== saved;
  return (
    <section className="card company-rules">
      <header className="card-header">
        <h2>회사 지침</h2>
        <span className="muted small">{text.length} / 1500자</span>
      </header>
      <p className="muted small">
        모든 팀원과 PM, 대화에 함께 전달돼요. 어떤 폴더에서 일하든 적용됩니다. 짧을수록 매번 드는 비용이 줄어요.
      </p>
      <textarea
        rows={4}
        value={text}
        placeholder={"예: 회사 이름은 '미피스'로 표기\n문서는 존댓말, 결론부터\n날짜는 2026-12-13 형식"}
        onChange={(e) => {
          setText(e.target.value);
          setMsg(null);
        }}
      />
      <div className="row">
        <button
          className="primary"
          disabled={!dirty}
          onClick={() =>
            api
              .setCompanyRules(text)
              .then((t) => {
                setText(t);
                setSaved(t);
                setMsg("저장했어요. 다음 일부터 적용돼요.");
              })
              .catch((e) => setMsg(errorMessage(e)))
          }
        >
          지침 저장
        </button>
        {msg && <span className="small muted">{msg}</span>}
      </div>
    </section>
  );
}
