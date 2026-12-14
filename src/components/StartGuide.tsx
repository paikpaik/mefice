import { useEffect, useState } from "react";

const KEY = "mefice.startGuide";

type Saved = "open" | "done" | "dismissed";

function load(): Saved | null {
  try {
    const v = localStorage.getItem(KEY);
    return v === "open" || v === "done" || v === "dismissed" ? v : null;
  } catch {
    return null;
  }
}

function save(v: Saved) {
  try {
    localStorage.setItem(KEY, v);
  } catch {
    /* 저장 실패: 이번 실행에서만 기억 */
  }
}

export interface GuideProgress {
  /** 처음 데이터를 읽기 전에는 판단하지 않는다 */
  loaded: boolean;
  hasWorker: boolean;
  hasTask: boolean;
  hasResult: boolean;
}

/**
 * 첫 실행 안내: 처음 켠 사람이 5분 안에 첫 결과를 받게.
 * 폴더 고르기 → 팀원 고용 → 첫 일 맡기기 → 결과 받기. 한 단계씩 저절로 체크되고, 단계마다 바로 해 볼 버튼이 있다.
 * 이미 다 해 본 사람(가이드가 생기기 전부터 쓰던 사람)에게는 처음부터 보이지 않는다.
 */
export function StartGuide({
  progress,
  onHire,
  onTryExample,
  onOpenResult,
  onIssues,
  onRoutines,
}: {
  progress: GuideProgress;
  onHire: () => void;
  onTryExample: () => Promise<void>;
  onOpenResult: () => void;
  onIssues: () => void;
  onRoutines: () => void;
}) {
  const [saved, setSaved] = useState<Saved | null>(load);
  const [busy, setBusy] = useState(false);
  const allDone = progress.hasWorker && progress.hasTask && progress.hasResult;

  useEffect(() => {
    if (!progress.loaded || saved) return;
    // 처음 판단: 이미 다 했으면 조용히 끝, 아니면 가이드 시작
    const next: Saved = allDone ? "done" : "open";
    setSaved(next);
    save(next);
  }, [progress.loaded, saved, allDone]);

  const close = (v: Saved) => {
    setSaved(v);
    save(v);
  };

  if (!progress.loaded || !saved) return null;
  // 닫은 뒤에도 다시 열 수 있게. 단계는 홈 데이터로 판단하므로 닫을 때 모습 그대로 열린다
  if (saved !== "open") {
    return (
      <button className="link small start-guide-reopen" onClick={() => close("open")}>
        시작 가이드 보기
      </button>
    );
  }

  const steps = [
    { label: "일할 폴더 고르기", done: true, action: null },
    {
      label: "팀원 고용하기",
      hint: "‘출시 준비팀’ 같은 묶음으로 한 번에 뽑을 수 있어요. 고용과 대기에는 비용이 들지 않아요.",
      done: progress.hasWorker,
      action: (
        <button className="small-btn" onClick={onHire}>
          팀 묶음 고르기
        </button>
      ),
    },
    {
      label: "첫 일 맡기기",
      hint: "위 입력창에 적어도 되고, 예시로 바로 해 봐도 돼요. 예시는 파일을 고치지 않아요.",
      done: progress.hasTask,
      action: (
        <button
          className="small-btn"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              await onTryExample();
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? "맡기는 중…" : "예시: 이 폴더 한 장 요약"}
        </button>
      ),
    },
    {
      label: "결과 받기",
      hint: "답이 오면 여기 체크돼요. 팀에게 맡긴 큰 일은 결과 보고서로 와요.",
      done: progress.hasResult,
      action: progress.hasTask ? (
        <button className="small-btn" onClick={onOpenResult}>
          결과 보기
        </button>
      ) : null,
    },
  ];
  const doneCount = steps.filter((s) => s.done).length;
  const next = steps.findIndex((s) => !s.done);

  return (
    <section className={`start-guide ${allDone ? "finished" : ""}`} aria-label="시작 가이드">
      <header className="start-guide-head">
        <span className="sticker static">시작 가이드</span>
        <strong>{allDone ? "준비 끝! 이제 사장님 팀이에요" : `${doneCount} / ${steps.length}`}</strong>
        <div className="start-guide-bar" aria-hidden>
          <span style={{ width: `${(doneCount / steps.length) * 100}%` }} />
        </div>
        <button className="link small" onClick={() => close(allDone ? "done" : "dismissed")}>
          {allDone ? "닫기" : "가이드 숨기기"}
        </button>
      </header>

      {allDone ? (
        <div className="start-guide-done">
          <p>
            큰 일은 PM이 나눠 맡기고, 끝나면 결과 보고서로 알려 드려요. 이런 것도 해 보세요.
          </p>
          <div className="row wrap">
            <button className="small-btn" onClick={onIssues}>
              할 일을 이슈로 쌓아 두기
            </button>
            <button className="small-btn" onClick={onRoutines}>
              매주 보고서 같은 반복 업무
            </button>
          </div>
        </div>
      ) : (
        <ol className="start-steps">
          {steps.map((s, i) => (
            <li key={s.label} className={s.done ? "done" : i === next ? "current" : ""}>
              <span className="step-mark" aria-hidden>
                {s.done ? "✓" : i + 1}
              </span>
              <span className="step-text">
                <strong>{s.label}</strong>
                {i === next && s.hint && <span className="small muted">{s.hint}</span>}
              </span>
              {i === next && s.action}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
