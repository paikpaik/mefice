import { useCallback, useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { api, errorMessage, EVENTS, type Agent, type Routine, type RoutineInput, type RoutineSchedule } from "../api";
import type { WorkView } from "./Work";
import { Modal, askConfirm } from "../components/Modal";

const WEEKDAYS = ["월", "화", "수", "목", "금", "토", "일"];

export function scheduleText(s: RoutineSchedule) {
  const t = `${String(s.hour).padStart(2, "0")}:${String(s.minute).padStart(2, "0")}`;
  switch (s.kind) {
    case "daily":
      return `매일 ${t}`;
    case "weekdays":
      return `평일 ${t}`;
    case "weekly":
      return `매주 ${WEEKDAYS[s.weekday]}요일 ${t}`;
    case "monthly":
      return `매월 ${s.day}일 ${t}`;
  }
}

function fmtWhen(ms: number) {
  const d = new Date(ms);
  return `${d.getMonth() + 1}월 ${d.getDate()}일 (${WEEKDAYS[(d.getDay() + 6) % 7]}) ${String(d.getHours()).padStart(2, "0")}:${String(
    d.getMinutes(),
  ).padStart(2, "0")}`;
}

const STATUS_TEXT: Record<string, [string, string]> = {
  running: ["진행 중", "info"],
  queued: ["진행 중", "info"],
  waiting_for_approval: ["확인 기다림", "warn"],
  waiting_for_input: ["확인 기다림", "warn"],
  succeeded: ["끝남", "ok"],
  failed: ["실패", "danger"],
  cancelled: ["중단", ""],
  interrupted: ["중단", ""],
};

/** 처음 만들 때 고를 수 있는 예시 */
const EXAMPLES: (RoutineInput & { label: string })[] = [
  {
    label: "매주 월요일 지난주 보고서",
    title: "주간 보고서",
    prompt: "지난주(월~일)에 이 폴더에서 바뀐 것과 끝낸 일을 정리해 주간 보고서를 reports/ 폴더에 md로 만들어 줘. 결론부터, 표로.",
    agentId: null,
    schedule: { kind: "weekly", weekday: 0, day: 1, hour: 9, minute: 0 },
    enabled: true,
  },
  {
    label: "평일 아침 할 일 정리",
    title: "오늘 할 일 정리",
    prompt: "이 폴더의 메모와 문서를 살펴보고 오늘 챙길 일을 우선순위대로 5개 이내로 정리해 줘.",
    agentId: null,
    schedule: { kind: "weekdays", weekday: 0, day: 1, hour: 8, minute: 30 },
    enabled: true,
  },
  {
    label: "매월 1일 지난달 정리",
    title: "월간 정리",
    prompt: "지난달 자료를 모아 핵심 숫자와 변화를 한 장으로 정리해 reports/ 폴더에 저장해 줘.",
    agentId: null,
    schedule: { kind: "monthly", weekday: 0, day: 1, hour: 9, minute: 0 },
    enabled: true,
  },
];

const EMPTY: RoutineInput = {
  title: "",
  prompt: "",
  agentId: null,
  schedule: { kind: "weekly", weekday: 0, day: 1, hour: 9, minute: 0 },
  enabled: true,
};

/** 반복 업무 (S6): 정해진 때마다 팀에게 자동으로 맡긴다 */
export function Routines({ onOpen }: { onOpen: (v: WorkView) => void }) {
  const [list, setList] = useState<Routine[] | null>(null);
  const [workers, setWorkers] = useState<Agent[]>([]);
  const [editing, setEditing] = useState<{ id: number | null; input: RoutineInput } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(
    () =>
      api
        .listRoutines()
        .then(setList)
        .catch((e) => setError(errorMessage(e))),
    [],
  );

  useEffect(() => {
    load();
    api
      .listAgents()
      .then((all) => setWorkers(all.filter((a) => a.kind === "worker")))
      .catch(() => {});
    // 회차가 시작·종료되면 상태를 다시 읽는다 (예정 시각 도래는 백그라운드에서 처리)
    let timer: number | undefined;
    const un = listen(EVENTS.runUpdated, () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(load, 300);
    });
    return () => {
      window.clearTimeout(timer);
      un.then((f) => f());
    };
  }, [load]);

  const act = (p: Promise<unknown>, msg?: string) =>
    p
      .then(() => {
        setError(null);
        setNotice(msg ?? null);
        return load();
      })
      .catch((e) => setError(errorMessage(e)));

  async function runNow(r: Routine) {
    try {
      const started = await api.runRoutineNow(r.id);
      setNotice(started ? `“${r.title}”을(를) 지금 시작했어요.` : "이전 회차가 아직 진행 중이라 이번엔 건너뛰었어요.");
      setError(null);
      load();
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  if (!list) return <p className="muted">{error ?? "불러오는 중…"}</p>;

  return (
    <div className="routines">
      <header className="issues-head">
        <div>
          <h2 className="display">반복 업무</h2>
          <p className="muted small">
            정해진 때마다 팀에게 자동으로 맡겨요. 결과는 결과 보고서로 받아요. 앱이 꺼져 있던 동안 지난 회차는 다음에 켤 때 한 번만
            돌려요.
          </p>
        </div>
        <button className="primary" onClick={() => setEditing({ id: null, input: EMPTY })}>
          + 반복 업무 추가
        </button>
      </header>

      {notice && <p className="notice">{notice}</p>}
      {error && <p className="error small">{error}</p>}

      {editing && (
        <RoutineForm
          initial={editing.input}
          isNew={editing.id === null}
          workers={workers}
          onCancel={() => setEditing(null)}
          onSave={(input) =>
            act(api.saveRoutine(editing.id, input), editing.id === null ? "반복 업무를 추가했어요." : "고쳤어요.").then(() =>
              setEditing(null),
            )
          }
        />
      )}

      {list.length === 0 && (
        <div className="routine-examples">
          <p className="muted">예시로 시작해 보세요.</p>
          <div className="row wrap">
            {EXAMPLES.map(({ label, ...input }) => (
              <button key={label} className="chip" onClick={() => setEditing({ id: null, input })}>
                {label}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="routine-list">
        {list.map((r) => {
          const [statusText, statusClass] = r.lastStatus ? (STATUS_TEXT[r.lastStatus] ?? [r.lastStatus, ""]) : ["", ""];
          return (
            <article key={r.id} className={`routine-card ${r.enabled ? "" : "off"}`}>
              <div className="routine-when">
                <strong>{scheduleText(r.schedule)}</strong>
                <span className="small muted">{r.enabled && r.nextRunAt ? `다음 ${fmtWhen(r.nextRunAt)}` : "꺼 둠"}</span>
              </div>
              <div className="routine-main">
                <strong className="routine-title">{r.title}</strong>
                <span className="small muted ellipsis">{r.prompt}</span>
                <span className="small">
                  {r.agentName ? `${r.agentName}에게` : "팀에게 (PM이 나눠 맡김)"}
                  {r.lastRunAt && (
                    <>
                      {" · "}지난 회차 {fmtWhen(r.lastRunAt)} {statusText && <span className={`badge ${statusClass}`}>{statusText}</span>}{" "}
                      {r.lastTaskId && r.lastKind && (
                        <button className="link small" onClick={() => onOpen({ kind: r.lastKind!, id: r.lastTaskId })}>
                          결과 보기
                        </button>
                      )}
                    </>
                  )}
                </span>
              </div>
              <div className="routine-actions">
                <label className="switch" title={r.enabled ? "끄기" : "켜기"}>
                  <input
                    type="checkbox"
                    checked={r.enabled}
                    onChange={(e) =>
                      act(
                        api.saveRoutine(r.id, { ...pick(r), enabled: e.target.checked }),
                        e.target.checked ? "다시 켰어요." : "꺼 뒀어요. 켜기 전까지 돌지 않아요.",
                      )
                    }
                  />
                  <span>{r.enabled ? "켜짐" : "꺼짐"}</span>
                </label>
                <button className="small-btn" onClick={() => runNow(r)}>
                  지금 실행
                </button>
                <button className="small-btn" onClick={() => setEditing({ id: r.id, input: pick(r) })}>
                  고치기
                </button>
                <button
                  className="small-btn ghost"
                  onClick={async () => {
                    const ok = await askConfirm({
                      title: `“${r.title}” 반복 업무를 지울까요?`,
                      message: "앞으로 돌지 않아요. 지난 회차의 결과는 남아요.",
                      confirmLabel: "지우기",
                      danger: true,
                    });
                    if (ok) act(api.deleteRoutine(r.id), "지웠어요.");
                  }}
                >
                  지우기
                </button>
              </div>
            </article>
          );
        })}
      </div>
    </div>
  );
}

const pick = (r: Routine): RoutineInput => ({
  title: r.title,
  prompt: r.prompt,
  agentId: r.agentId,
  schedule: r.schedule,
  enabled: r.enabled,
});

function RoutineForm({
  initial,
  isNew,
  workers,
  onSave,
  onCancel,
}: {
  initial: RoutineInput;
  isNew: boolean;
  workers: Agent[];
  onSave: (v: RoutineInput) => void;
  onCancel: () => void;
}) {
  const [v, setV] = useState<RoutineInput>(initial);
  const s = v.schedule;
  const setS = (patch: Partial<RoutineSchedule>) => setV((o) => ({ ...o, schedule: { ...o.schedule, ...patch } }));
  const time = `${String(s.hour).padStart(2, "0")}:${String(s.minute).padStart(2, "0")}`;
  return (
    <Modal
      title={isNew ? "반복 업무 추가" : "반복 업무 고치기"}
      onClose={onCancel}
      footer={
        <>
          <span className="small muted push-left">사람이 없는 시간에도 돌아서 중간 확인은 하지 않아요.</span>
          <button onClick={onCancel}>취소</button>
          <button className="primary" disabled={!v.title.trim() || !v.prompt.trim()} onClick={() => onSave(v)}>
            {isNew ? "추가" : "저장"}
          </button>
        </>
      }
    >
      <div className="form-grid">
        <label className="field">
          <span>이름</span>
          <input value={v.title} placeholder="예: 주간 보고서" onChange={(e) => setV({ ...v, title: e.target.value })} />
        </label>
        <label className="field">
          <span>누구에게</span>
          <select
            value={v.agentId ?? ""}
            onChange={(e) => setV({ ...v, agentId: e.target.value ? Number(e.target.value) : null })}
          >
            <option value="">팀에게 (PM이 나눠 맡기고 결과 보고서로)</option>
            {workers.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name} · {w.role}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label className="field">
        <span>할 일</span>
        <textarea
          rows={3}
          value={v.prompt}
          placeholder="매번 맡길 내용. 회차마다 그날 날짜가 함께 전달돼서 ‘지난주’, ‘어제’ 같은 말도 알아들어요."
          onChange={(e) => setV({ ...v, prompt: e.target.value })}
        />
      </label>
      <div className="routine-schedule">
        <label className="field">
          <span>언제</span>
          <select value={s.kind} onChange={(e) => setS({ kind: e.target.value as RoutineSchedule["kind"] })}>
            <option value="daily">매일</option>
            <option value="weekdays">평일 (월~금)</option>
            <option value="weekly">매주</option>
            <option value="monthly">매월</option>
          </select>
        </label>
        {s.kind === "weekly" && (
          <label className="field">
            <span>요일</span>
            <select value={s.weekday} onChange={(e) => setS({ weekday: Number(e.target.value) })}>
              {WEEKDAYS.map((w, i) => (
                <option key={w} value={i}>
                  {w}요일
                </option>
              ))}
            </select>
          </label>
        )}
        {s.kind === "monthly" && (
          <label className="field">
            <span>날짜</span>
            <select value={s.day} onChange={(e) => setS({ day: Number(e.target.value) })}>
              {Array.from({ length: 28 }, (_, i) => i + 1).map((d) => (
                <option key={d} value={d}>
                  {d}일
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="field">
          <span>시각</span>
          <input
            type="time"
            value={time}
            onChange={(e) => {
              const [h, m] = e.target.value.split(":").map(Number);
              if (Number.isFinite(h) && Number.isFinite(m)) setS({ hour: h, minute: m });
            }}
          />
        </label>
        <span className="small muted routine-preview">{scheduleText(s)}마다 실행</span>
      </div>
    </Modal>
  );
}
