import { useCallback, useEffect, useState } from "react";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { api, errorMessage } from "./api";
import { askConfirm } from "./components/Modal";

/** 자동 확인 간격: 앱을 오래 켜 두는 사람도 하루 안에는 알게 */
const AUTO_CHECK_MS = 6 * 60 * 60 * 1000;

export type UpdateState =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "latest" }
  | { kind: "available"; update: Update }
  | { kind: "installing"; percent: number | null }
  | { kind: "error"; message: string };

/**
 * 자동 업데이트 (GitHub Releases의 latest.json, 서명 확인).
 * 개발 모드에서는 자동 확인을 하지 않는다 (설치된 앱이 아니므로).
 */
export function useUpdater(auto: boolean) {
  const [state, setState] = useState<UpdateState>({ kind: "idle" });

  const run = useCallback(async (quiet: boolean) => {
    if (!quiet) setState({ kind: "checking" });
    try {
      const update = await check();
      if (update) setState({ kind: "available", update });
      else if (!quiet) setState({ kind: "latest" });
    } catch (e) {
      // 자동 확인 실패(오프라인 등)는 조용히 넘긴다
      if (!quiet) setState({ kind: "error", message: errorMessage(e) });
    }
  }, []);

  useEffect(() => {
    if (!auto || !import.meta.env.PROD) return;
    run(true);
    const t = window.setInterval(() => run(true), AUTO_CHECK_MS);
    return () => window.clearInterval(t);
  }, [auto, run]);

  /** 진행 중인 작업이 있으면 확인을 받은 뒤 설치하고 다시 시작한다 */
  const install = useCallback(async () => {
    if (state.kind !== "available") return;
    const active = await api.getActiveRuns().catch(() => []);
    if (
      active.length > 0 &&
      !(await askConfirm({
        title: `진행 중인 작업 ${active.length}개가 멈춰요`,
        message: "다시 켜지면 중단된 작업으로 남고, 이어서 다시 맡길 수 있어요. 지금 설치할까요?",
        confirmLabel: "설치하고 다시 시작",
      }))
    )
      return;
    const update = state.update;
    let total = 0;
    let got = 0;
    setState({ kind: "installing", percent: null });
    try {
      await update.downloadAndInstall((ev) => {
        if (ev.event === "Started") total = ev.data.contentLength ?? 0;
        if (ev.event === "Progress") {
          got += ev.data.chunkLength;
          setState({ kind: "installing", percent: total ? Math.round((got / total) * 100) : null });
        }
      });
      await relaunch();
    } catch (e) {
      setState({ kind: "error", message: errorMessage(e) });
    }
  }, [state]);

  const dismiss = useCallback(() => setState({ kind: "idle" }), []);
  return { state, check: () => run(false), install, dismiss };
}
