/**
 * 화면 테마: 밝기(시스템·밝게·어둡게) + 포인트 색.
 * 기기별 취향이라 DB가 아닌 localStorage에 두고, <html data-mode / data-accent>로 CSS에 넘긴다.
 */

export type ThemeMode = "system" | "light" | "dark";
export type Accent = "yellow" | "mint" | "coral" | "sky";

export interface Theme {
  mode: ThemeMode;
  accent: Accent;
}

export const MODES: { id: ThemeMode; label: string }[] = [
  { id: "system", label: "시스템 따라" },
  { id: "light", label: "밝게" },
  { id: "dark", label: "어둡게" },
];

/** 미리보기 색은 styles.css의 --brand 값과 맞춘다 */
export const ACCENTS: { id: Accent; label: string; color: string }[] = [
  { id: "yellow", label: "레몬", color: "#ffd43b" },
  { id: "mint", label: "민트", color: "#3ddc97" },
  { id: "coral", label: "코랄", color: "#ff7a59" },
  { id: "sky", label: "하늘", color: "#5cc8ff" },
];

const KEY = "mefice.theme";
const DEFAULT: Theme = { mode: "system", accent: "yellow" };

export function loadTheme(): Theme {
  try {
    const t = JSON.parse(localStorage.getItem(KEY) ?? "null");
    return {
      mode: MODES.some((m) => m.id === t?.mode) ? t.mode : DEFAULT.mode,
      accent: ACCENTS.some((a) => a.id === t?.accent) ? t.accent : DEFAULT.accent,
    };
  } catch {
    return DEFAULT;
  }
}

export function applyTheme(t: Theme) {
  const root = document.documentElement;
  if (t.mode === "system") delete root.dataset.mode;
  else root.dataset.mode = t.mode;
  root.dataset.accent = t.accent;
}

export function saveTheme(t: Theme) {
  applyTheme(t);
  try {
    localStorage.setItem(KEY, JSON.stringify(t));
  } catch {
    /* 저장 실패해도 이번 실행에는 적용됨 */
  }
}
