import { useContext, useEffect, useState } from "react";
import { api, errorMessage, type FilePreview, type Message, type PmDecision, type ReportTask } from "../api";
import { Markdown } from "../chat/Markdown";
import { DevModeContext } from "../plain";

const FILE_STATUS: Record<string, string> = { A: "새", M: "수정", D: "삭제" };

/** 확인할 것 체크 상태는 이 기기에만 (사장 개인 메모 성격) */
function loadChecked(id: number): boolean[] {
  try {
    return JSON.parse(localStorage.getItem(`mefice.report.${id}`) ?? "[]");
  } catch {
    return [];
  }
}

function saveChecked(id: number, v: boolean[]) {
  try {
    localStorage.setItem(`mefice.report.${id}`, JSON.stringify(v));
  } catch {
    /* 저장 실패는 무시 */
  }
}

function fmtDate(ms: number) {
  return new Date(ms).toLocaleString("ko-KR", { month: "long", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

/** 결과 보고서 (S1): 무엇을 했는지 · 사장이 확인할 것 · 바뀐 파일과 미리보기 */
export function ReportCard({ m, d, onOpenTask }: { m: Message; d: PmDecision; onOpenTask: (id: number) => void }) {
  const [tasks, setTasks] = useState<ReportTask[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checked, setChecked] = useState<boolean[]>(() => loadChecked(m.id));
  const [preview, setPreview] = useState<{ taskId: number; path: string } | null>(null);
  const ids = d.reportTaskIds ?? [];
  const done = d.done ?? [];
  const checks = d.checks ?? [];

  useEffect(() => {
    if (ids.length === 0) return;
    api
      .getReportTasks(ids)
      .then(setTasks)
      .catch((e) => setError(errorMessage(e)));
    // ids는 메시지마다 고정
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [m.id]);

  const toggle = (i: number) => {
    const next = checks.map((_, j) => (j === i ? !checked[j] : !!checked[j]));
    setChecked(next);
    saveChecked(m.id, next);
  };

  const fileCount = tasks?.reduce((n, t) => n + t.files.length, 0) ?? 0;
  const left = checks.filter((_, i) => !checked[i]).length;

  return (
    <article className="report">
      <header className="report-head">
        <span className="sticker static">결과 보고서</span>
        <span className="muted small">PM · {fmtDate(m.createdAt)}</span>
        {checks.length > 0 && (
          <span className={`badge ${left ? "warn" : "ok"}`}>{left ? `확인할 것 ${left}개 남음` : "모두 확인함"}</span>
        )}
      </header>

      <p className="report-summary">{m.text}</p>

      {done.length > 0 && (
        <section>
          <h4>한 일</h4>
          <ul className="report-done">
            {done.map((t, i) => (
              <li key={i}>{t}</li>
            ))}
          </ul>
        </section>
      )}

      {checks.length > 0 && (
        <section>
          <h4>사장님이 확인할 것</h4>
          <ul className="report-checks">
            {checks.map((t, i) => (
              <li key={i}>
                <label className={checked[i] ? "checked" : ""}>
                  <input type="checkbox" checked={!!checked[i]} onChange={() => toggle(i)} />
                  {t}
                </label>
              </li>
            ))}
          </ul>
        </section>
      )}

      {ids.length > 0 && (
        <section>
          <h4>
            바뀐 파일 <span className="count">{tasks ? fileCount : "…"}</span>
          </h4>
          {error && <p className="error small">{error}</p>}
          {tasks?.map((t) => (
            <ReportTaskBlock
              key={t.taskId}
              t={t}
              onOpenTask={onOpenTask}
              onPreview={(path) => setPreview({ taskId: t.taskId, path })}
            />
          ))}
        </section>
      )}

      {preview && <PreviewModal {...preview} onClose={() => setPreview(null)} />}
    </article>
  );
}

function ReportTaskBlock({
  t,
  onOpenTask,
  onPreview,
}: {
  t: ReportTask;
  onOpenTask: (id: number) => void;
  onPreview: (path: string) => void;
}) {
  const dev = useContext(DevModeContext);
  const needsApply = t.isolated && t.integration === "none" && t.files.length > 0;
  const state = t.status === "failed"
    ? <span className="badge danger">실패</span>
    : t.integration === "merged"
      ? <span className="badge ok">{dev ? "병합됨" : "내 폴더에 적용됨"}</span>
      : t.integration === "discarded"
        ? <span className="badge">버림</span>
        : needsApply
          ? <span className="badge warn">확인 후 적용 필요</span>
          : !t.isolated && t.files.length > 0
            ? <span className="badge ok">내 폴더에 바로 반영됨</span>
            : null;
  return (
    <div className="report-task">
      <div className="report-task-head">
        <strong className="ellipsis">{t.title}</strong>
        <span className="muted small">{t.agentName}</span>
        {state}
        <button className={needsApply ? "primary small-btn" : "small-btn"} onClick={() => onOpenTask(t.taskId)}>
          {needsApply ? "확인하고 적용" : "자세히"}
        </button>
      </div>
      {t.files.length === 0 ? (
        <p className="muted small">바뀐 파일이 없어요.</p>
      ) : (
        <ul className="report-files">
          {t.files.map((f) => (
            <li key={f.path}>
              <span className={`fs fs-${f.status}`}>{FILE_STATUS[f.status] ?? f.status}</span>
              <span className="mono ellipsis" title={f.path}>
                {f.path}
              </span>
              {f.status !== "D" && (
                <button className="link small" onClick={() => onPreview(f.path)}>
                  미리보기
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const ext = (p: string) => p.split(".").pop()?.toLowerCase() ?? "";

function PreviewModal({ taskId, path, onClose }: { taskId: number; path: string; onClose: () => void }) {
  const [file, setFile] = useState<FilePreview | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.readReportFile(taskId, path).then(setFile).catch((e) => setError(errorMessage(e)));
  }, [taskId, path]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const kind = ext(path);
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal preview-modal" onClick={(e) => e.stopPropagation()}>
        <header className="card-header">
          <h2 className="mono ellipsis">{path}</h2>
          <button onClick={onClose}>닫기</button>
        </header>
        <div className="preview-body">
          {error && <p className="error">{error}</p>}
          {!file && !error && <p className="muted">불러오는 중…</p>}
          {file &&
            (kind === "md" || kind === "markdown" ? (
              <Markdown text={file.content} />
            ) : kind === "html" || kind === "htm" ? (
              // 스크립트·외부 이동이 막힌 샌드박스에서 모양만 보여 준다
              <iframe className="preview-frame" sandbox="" srcDoc={file.content} title={path} />
            ) : (
              <pre className="preview-text">{file.content}</pre>
            ))}
          {file?.truncated && <p className="muted small">파일이 커서 앞부분만 보여 드려요.</p>}
        </div>
      </div>
    </div>
  );
}
