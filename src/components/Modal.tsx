import { useEffect, useRef, useState, type ReactNode } from "react";

/**
 * 공통 모달: 제목 · 닫기(✕) · 본문(스크롤) · 아래 버튼 줄.
 * - Esc나 바깥(어두운 배경)을 누르면 닫힌다. `dismissable={false}`면 버튼으로만 닫는다.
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

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && dismissable) {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    // 열리면 모달 안으로 초점 (첫 입력칸이 autoFocus면 그쪽이 우선)
    if (!box.current?.contains(document.activeElement)) box.current?.focus();
    return () => window.removeEventListener("keydown", onKey);
  }, [dismissable, onClose]);

  return (
    <div
      className="modal-backdrop"
      // 입력칸에서 드래그하다 바깥에서 놓아도 닫히지 않게: 누른 곳과 뗀 곳이 모두 배경일 때만
      onMouseDown={(e) => (downOnBackdrop.current = e.target === e.currentTarget)}
      onMouseUp={(e) => {
        if (dismissable && downOnBackdrop.current && e.target === e.currentTarget) onClose();
      }}
    >
      <div ref={box} tabIndex={-1} className={`modal modal-${size} ${className}`} role="dialog" aria-modal="true">
        <header className="modal-head">
          <h2>{title}</h2>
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
