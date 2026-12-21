import type { KeyboardEvent } from "react";

/**
 * 목록 줄처럼 안에 여러 줄을 담아 button으로 만들기 어려운 요소를 키보드로도 고를 수 있게 한다.
 * Tab으로 닿고, Enter·Space로 누른다. `aria-current`로 지금 고른 줄을 알린다.
 */
export function pressable(onPress: () => void, selected = false) {
  return {
    role: "button" as const,
    tabIndex: 0,
    "aria-current": selected || undefined,
    onClick: onPress,
    onKeyDown: (e: KeyboardEvent) => {
      if (e.target !== e.currentTarget) return; // 안쪽 버튼의 키는 그대로
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        onPress();
      }
    },
  };
}
