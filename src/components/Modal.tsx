import { useEffect, useId, useRef, useState, type ReactNode } from "react";

/** 열려 있는 모달 (위에 뜬 것이 마지막). Esc·Tab은 맨 위 모달만 받는다 */
const stack: symbol[] = [];

/** 모달이 떠 있는지: 화면 쪽 Esc 단축키(응답 멈추기 등)는 모달이 있으면 양보한다 */
export const isModalOpen = () => stack.length > 0;

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), iframe, [tabindex]:not([tabindex="-1"])';

/**
 * 공통 모달: 제목 · 닫기(✕) · 본문(스크롤) · 아래 버튼 줄.
 * - Esc나 바깥(어두운 배경)을 누르면 닫힌다. `dismissable={false}`면 버튼으로만 닫는다.
 *   모달이 겹쳐 있으면 맨 위 모달만 닫힌다.
 * - 키보드: Tab은 모달 안에서만 돌고, 닫히면 열기 전에 누르던 곳으로 초점이 돌아간다.
 * - 크기: sm(확인창) · md(입력 양식) · lg(고용·설정) · xl(문서 미리보기)
 */
export function Modal({
  title,
  onClose,
  size = "md",
  dismissable = true,
  footer,
  children,
  className = "",
}: {
  title: ReactNode;
  onClose: () => void;
  size?: "sm" | "md" | "lg" | "xl";
  dismissable?: boolean;
  footer?: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const downOnBackdrop = useRef(false);
  const titleId = useId();
  // 그리기 전에 잡아야 안쪽 autoFocus보다 먼저다 (닫을 때 돌아갈 곳)
  const [opener] = useState(() => document.activeElement as HTMLElement | null);
  const latest = useRef({ onClose, dismissable });
  latest.current = { onClose, dismissable };

  useEffect(() => {
    const me = Symbol("modal");
    stack.push(me);
    const onKey = (e: KeyboardEvent) => {
      if (stack[stack.length - 1] !== me) return;
      const el = box.current;
      if (e.key === "Escape" && latest.current.dismissable) {
        e.preventDefault();
        latest.current.onClose();
      } else if (e.key === "Tab" && el) {
        const items = [...el.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((n) => n.offsetParent !== null);
        const first = items[0];
        const last = items[items.length - 1];
        const active = document.activeElement;
        if (!first) {
          e.preventDefault();
          el.focus();
        } else if (!el.contains(active)) {
          e.preventDefault();
          first.focus();
        } else if (e.shiftKey && (active === first || active === el)) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && active === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    // 열리면 모달 안으로 초점 (첫 입력칸이 autoFocus면 그쪽이 우선)
    if (!box.current?.contains(document.activeElement)) box.current?.focus();
    return () => {
      window.removeEventListener("keydown", onKey);
      stack.splice(stack.indexOf(me), 1);
      if (opener?.isConnected) opener.focus();
    };
  }, [opener]);

  return (
    <div
      className="modal-backdrop"
      // 입력칸에서 드래그하다 바깥에서 놓아도 닫히지 않게: 누른 곳과 뗀 곳이 모두 배경일 때만
      onMouseDown={(e) => (downOnBackdrop.current = e.target === e.currentTarget)}
      onMouseUp={(e) => {
        if (dismissable && downOnBackdrop.current && e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={box}
        tabIndex={-1}
        className={`modal modal-${size} ${className}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <header className="modal-head">
          <h2 id={titleId}>{title}</h2>
          {dismissable && (
            <button className="icon-only modal-x" aria-label="닫기" onClick={onClose}>
              ✕
            </button>
          )}
        </header>
        <div className="modal-body">{children}</div>
        {footer && <footer className="modal-foot">{footer}</footer>}
      </div>
    </div>
  );
}

// ---------- 확인창 (브라우저 기본 confirm 대신) ----------

interface ConfirmOptions {
  title: string;
  message?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  /** 되돌릴 수 없는 일이면 빨간 버튼 */
  danger?: boolean;
}

type Pending = ConfirmOptions & { resolve: (ok: boolean) => void };
let show: ((p: Pending) => void) | null = null;

/** 앱 모양의 확인창을 띄우고 답을 기다린다. `<ConfirmHost />`가 화면에 있어야 한다. */
export function askConfirm(opts: ConfirmOptions): Promise<boolean> {
  return new Promise((resolve) => {
    if (!show) return resolve(window.confirm(opts.title));
    show({ ...opts, resolve });
  });
}

/** 앱 최상단에 한 번만 둔다 */
export function ConfirmHost() {
  const [p, setP] = useState<Pending | null>(null);
  useEffect(() => {
    show = setP;
    return () => {
      show = null;
    };
  }, []);
  if (!p) return null;
  const done = (ok: boolean) => {
    p.resolve(ok);
    setP(null);
  };
  return (
    <Modal
      title={p.title}
      size="sm"
      onClose={() => done(false)}
      footer={
        <>
          <button onClick={() => done(false)}>{p.cancelLabel ?? "취소"}</button>
          <button className={p.danger ? "danger" : "primary"} autoFocus onClick={() => done(true)}>
            {p.confirmLabel ?? "확인"}
          </button>
        </>
      }
    >
      {typeof p.message === "string" ? <p className="pre">{p.message}</p> : p.message}
    </Modal>
  );
}
