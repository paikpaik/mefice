import { useState } from "react";
import { api, errorMessage, type ProjectSummary, type ProjectView } from "../api";
import { pickFolder } from "./ProjectMenu";

/** 프로젝트마다 고정된 파일철 색 (id 기준이라 순서가 바뀌어도 같은 색) */
const FOLDER_COLORS = ["#ffd43b", "#5cc8ff", "#3ddc97", "#ff9f7a", "#b9a4ff", "#ff8fb1", "#a3d95b"];
export const folderColor = (id: number) => FOLDER_COLORS[(id - 1 + FOLDER_COLORS.length) % FOLDER_COLORS.length];

/** 탭으로 보여 줄 최대 수 (나머지는 상단 프로젝트 메뉴에서) */
const MAX_TABS = 6;

/**
 * 파일철 탭: 프로젝트들이 콘텐츠 뒤에 꽂혀 있다가, 마우스를 올리면 살짝 올라오고, 누르면 앞으로 나온다.
 * 탭 순서는 등록 순서로 고정한다 (열 때마다 순서가 바뀌면 손에 익지 않는다).
 */
export function ProjectTabs({
  list,
  currentId,
  onChange,
}: {
  list: ProjectSummary[];
  currentId: number;
  onChange: (p: ProjectView) => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<number | null>(null);

  // 최근에 연 것 위주로 고르되(현재 프로젝트는 항상 포함), 보여 줄 때는 등록 순서
  const usable = list.filter((p) => p.exists || p.id === currentId);
  const recent = [...usable].sort((a, b) => b.lastOpenedAt - a.lastOpenedAt).slice(0, MAX_TABS);
  if (!recent.some((p) => p.id === currentId)) {
    const cur = usable.find((p) => p.id === currentId);
    if (cur) recent[recent.length - 1] = cur;
  }
  const tabs = recent.sort((a, b) => a.id - b.id);
  const hidden = usable.length - tabs.length;

  async function go(p: ProjectSummary) {
    if (p.id === currentId || busy) return;
    setBusy(p.id);
    try {
      onChange(await api.switchProject(p.id));
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  async function add() {
    try {
      const p = await pickFolder();
      if (p) onChange(p);
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  return (
    <nav className="folder-tabs" aria-label="프로젝트">
      {tabs.map((p) => {
        const current = p.id === currentId;
        return (
          <button
            key={p.id}
            className={`folder-tab ${current ? "current" : ""} ${busy === p.id ? "opening" : ""}`}
            style={{ ["--folder" as string]: folderColor(p.id) }}
            title={`${p.name}\n${p.path}`}
            aria-current={current ? "page" : undefined}
            onClick={() => go(p)}
          >
            <span className="folder-label ellipsis">{p.name}</span>
            {p.pending > 0 ? (
              <span className="nav-count" title={`확인 필요 ${p.pending}`}>
                {p.pending}
              </span>
            ) : (
              (p.running > 0 || p.awaitingApply > 0) && !current && <span className="project-dot" title="진행 중이거나 적용을 기다리는 일" />
            )}
          </button>
        );
      })}
      {hidden > 0 && (
        <span className="folder-more" title="나머지는 오른쪽 위 프로젝트 메뉴에서">
          +{hidden}
        </span>
      )}
      <button className="folder-tab add" title="다른 폴더 열기" aria-label="다른 폴더 열기" onClick={add}>
        +
      </button>
      {error && <span className="error small folder-error">{error}</span>}
    </nav>
  );
}
