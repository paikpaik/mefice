import { useCallback, useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { api, errorMessage, EVENTS, type ProjectSummary, type ProjectView } from "../api";

/** 등록된 프로젝트 요약 목록. 작업 상태가 바뀌면 다시 읽는다 (칩 메뉴·파일철 탭이 같이 쓴다) */
export function useProjects(projectId: number | null) {
  const [list, setList] = useState<ProjectSummary[]>([]);
  const reload = useCallback(
    () =>
      api
        .listProjects()
        .then(setList)
        .catch(() => {}),
    [],
  );
  useEffect(() => {
    if (projectId == null) return;
    reload();
    let timer: number | undefined;
    const un = listen(EVENTS.runUpdated, () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(reload, 500);
    });
    return () => {
      window.clearTimeout(timer);
      un.then((f) => f());
    };
  }, [reload, projectId]);
  return { list, reload };
}

/** 폴더 선택 창으로 새 프로젝트 열기 */
export async function pickFolder(): Promise<ProjectView | null> {
  const selected = await openDialog({ directory: true, multiple: false, title: "프로젝트 폴더 선택" });
  if (typeof selected !== "string") return null;
  return api.openProject(selected);
}

/**
 * 상단 프로젝트 칩 + 전환 메뉴.
 * 다른 프로젝트에서 사장 확인 요청·진행 중인 일·적용 대기가 있으면 숫자로 알려 준다
 * (반복 업무와 진행 중인 작업은 프로젝트를 바꿔도 계속 돌기 때문).
 */
export function ProjectMenu({
  project,
  list,
  reload: load,
  onChange,
}: {
  project: ProjectView;
  list: ProjectSummary[];
  reload: () => void;
  onChange: (p: ProjectView) => void;
}) {
  const [open, setOpen] = useState(false);
  const [renaming, setRenaming] = useState<{ id: number; name: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);

  // 바깥을 누르거나 Esc면 닫기
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const others = list.filter((p) => !p.current);
  const otherPending = others.reduce((n, p) => n + p.pending, 0);
  const otherActive = others.reduce((n, p) => n + p.running + p.awaitingApply, 0);

  const run = async (f: () => Promise<unknown>) => {
    try {
      setError(null);
      await f();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      load();
    }
  };

  async function switchTo(p: ProjectSummary) {
    if (p.current) return setOpen(false);
    await run(async () => {
      onChange(await api.switchProject(p.id));
      setOpen(false);
    });
  }

  async function openFolder() {
    await run(async () => {
      const p = await pickFolder();
      if (p) {
        onChange(p);
        setOpen(false);
      }
    });
  }

  return (
    <div className="project-menu" ref={box}>
      <button
        className={`project-chip ${open ? "active" : ""}`}
        title={project.path}
        onClick={() => {
          setOpen((v) => !v);
          load();
        }}
      >
        <span className="ellipsis">{project.name}</span>
        {otherPending > 0 ? (
          <span className="nav-count" title={`다른 프로젝트에서 확인 필요 ${otherPending}`}>
            {otherPending}
          </span>
        ) : (
          otherActive > 0 && <span className="project-dot" title="다른 프로젝트에서 진행 중인 일이 있어요" />
        )}
        <span className="caret" aria-hidden>
          ▾
        </span>
      </button>

      {open && (
        <div className="project-pop" role="menu">
          <div className="project-pop-title">프로젝트</div>
          <ul>
            {list.map((p) => (
              <li key={p.id} className={p.current ? "current" : ""}>
                {renaming?.id === p.id ? (
                  <form
                    className="project-rename"
                    onSubmit={(e) => {
                      e.preventDefault();
                      run(async () => {
                        await api.renameProject(p.id, renaming.name);
                        setRenaming(null);
                        if (p.current) onChange(await api.refreshProject(p.id));
                      });
                    }}
                  >
                    <input autoFocus value={renaming.name} onChange={(e) => setRenaming({ id: p.id, name: e.target.value })} />
                    <button className="primary small-btn" type="submit">
                      저장
                    </button>
                    <button className="small-btn" type="button" onClick={() => setRenaming(null)}>
                      취소
                    </button>
                  </form>
                ) : (
                  <>
                    <button className="project-item" disabled={!p.exists} onClick={() => switchTo(p)}>
                      <span className="project-item-name">
                        {p.current && <span className="project-check">✓</span>}
                        <strong className="ellipsis">{p.name}</strong>
                      </span>
                      <span className="small muted ellipsis">{p.exists ? p.path : `폴더를 찾을 수 없음 · ${p.path}`}</span>
                      <span className="project-badges">
                        {p.pending > 0 && <span className="badge danger">확인 필요 {p.pending}</span>}
                        {p.running > 0 && <span className="badge info">진행 중 {p.running}</span>}
                        {p.awaitingApply > 0 && <span className="badge warn">적용 기다림 {p.awaitingApply}</span>}
                      </span>
                    </button>
                    <div className="project-item-actions">
                      <button className="small-btn ghost" title="이름 바꾸기" onClick={() => setRenaming({ id: p.id, name: p.name })}>
                        이름
                      </button>
                      {!p.current && (
                        <button
                          className="small-btn ghost"
                          title="목록에서 빼기 (기록은 남고, 같은 폴더를 다시 열면 돌아와요)"
                          onClick={() => run(() => api.hideProject(p.id))}
                        >
                          빼기
                        </button>
                      )}
                    </div>
                  </>
                )}
              </li>
            ))}
          </ul>
          {error && <p className="error small project-pop-error">{error}</p>}
          <button className="project-open" onClick={openFolder}>
            + 다른 폴더 열기
          </button>
        </div>
      )}
    </div>
  );
}
