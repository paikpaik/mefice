import type { ImageAttachment } from "./api";
import type { WorkView } from "./screens/Work";

/**
 * 화면을 옮겼다 돌아와도 하던 대화를 이어 보기 위한 기억 (앱이 켜져 있는 동안만).
 * 다른 탭으로 가면 화면 컴포넌트가 사라지므로 상태를 모듈에 둔다.
 */

/** 마지막으로 보던 대화 (null = 새 대화 화면) */
let lastChat: number | null = null;
/** 일 화면에서 마지막으로 보던 칸. 같은 "열기"(nonce)로 돌아왔을 때만 되살린다 */
let lastWork: { nonce: number; view: WorkView } | null = null;

export const getLastChat = () => lastChat;
export const setLastChat = (id: number | null) => {
  lastChat = id;
};

export const recallWork = (nonce: number) => (lastWork?.nonce === nonce ? lastWork.view : null);
export const rememberWork = (nonce: number, view: WorkView) => {
  lastWork = { nonce, view };
};

/** 프로젝트를 바꾸면 이전 프로젝트의 대화로 돌아가지 않게 */
export const forgetPlace = () => {
  lastChat = null;
  lastWork = null;
};

/** 보내지 않은 입력 (대화별) */
export interface Draft {
  text: string;
  images: ImageAttachment[];
}

const drafts = new Map<string, Draft>();

export const getDraft = (key: string) => drafts.get(key);
export const setDraft = (key: string, d: Draft) => {
  if (d.text || d.images.length) drafts.set(key, d);
  else drafts.delete(key);
};
