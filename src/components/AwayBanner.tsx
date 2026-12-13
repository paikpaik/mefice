import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { EVENTS, type Notice } from "../api";

const MAX_SHOWN = 4;

function ago(at: number) {
  const m = Math.round((Date.now() - at) / 60000);
  if (m < 1) return "방금";
  if (m < 60) return `${m}분 전`;
  return `${Math.floor(m / 60)}시간 전`;
}

/**
 * 자리를 비운 사이 온 알림 띠.
 * 시스템 알림은 눌러도 특정 화면으로 데려가지 못해서, 앱으로 돌아오면 여기서 [열기]로 바로 이동한다.
 * 창을 보고 있을 때 온 알림은 화면에 이미 보이므로 쌓지 않는다.
 */
export function AwayBanner({
  onOpen,
  currentProjectId,
  projectName,
}: {
  onOpen: (n: Notice) => void;
  currentProjectId: number;
  /** 다른 프로젝트 알림이면 이름을 붙여 보여 준다 */
  projectName: (id: number) => string | null;
}) {
  const [items, setItems] = useState<Notice[]>([]);

  useEffect(() => {
    const un = listen<Notice>(EVENTS.notice, ({ payload }) => {
      if (document.hasFocus() && !payload.system) return;
      setItems((list) => [payload, ...list].slice(0, 30));
    });
    return () => {
      un.then((f) => f());
    };
  }, []);

  if (items.length === 0) return null;
  const shown = items.slice(0, MAX_SHOWN);
  const dismiss = (n: Notice) => setItems((list) => list.filter((x) => x !== n));

  return (
    <section className="away" aria-label="자리를 비운 사이">
      <header className="away-head">
        <strong>자리를 비운 사이 {items.length}건</strong>
        <button className="link small" onClick={() => setItems([])}>
          모두 닫기
        </button>
      </header>
      <ul>
        {shown.map((n) => (
          <li key={`${n.at}-${n.title}`}>
            <span className="away-text">
              <strong className="ellipsis">{n.title}</strong>
              <span className="small muted ellipsis">
                {n.projectId != null && n.projectId !== currentProjectId && `[${projectName(n.projectId) ?? "다른 프로젝트"}] `}
                {n.body} · {ago(n.at)}
              </span>
            </span>
            {n.target && (
              <button
                className="small-btn"
                onClick={() => {
                  dismiss(n);
                  onOpen(n);
                }}
              >
                열기
              </button>
            )}
            <button className="small-btn ghost" aria-label="닫기" onClick={() => dismiss(n)}>
              ✕
            </button>
          </li>
        ))}
      </ul>
      {items.length > MAX_SHOWN && <p className="small muted">외 {items.length - MAX_SHOWN}건</p>}
    </section>
  );
}
