// 1 人ずつの外枠: カードの下に出る成功の知らせと、失敗の帯（板 MeetEmpty の 9・10）。
import { useRouter } from "@tanstack/react-router";

import { useChatOnline } from "../lib/chat-online";
import { ScreenBand } from "./screen-state";

import type { ReactNode } from "react";

export type MeetToastState = { kind: "kept" } | { kind: "skipped" };

// 帯の「もう一度」。届かないまま読み直すと失敗の画面に入れ替わって中身が消えるので、
// サーバに届く時だけ読み直す（ホームと同じ決まり）。
const useReloadShownMeet = () => {
  const router = useRouter();
  return async () => {
    const reachable = await fetch("/api/health", { cache: "no-store" }).then(
      (response) => response.ok,
      () => false,
    );
    if (reachable) await router.invalidate();
  };
};

const MeetToast = ({
  toast,
  raised,
  onViewKept,
  onUndo,
}: {
  toast: MeetToastState;
  // 下に帯が出ている時は、その上へ逃がす
  raised: boolean;
  onViewKept: () => void;
  onUndo: () => void;
}) => (
  <div role="status" className={raised ? "v2-meet-toast raised" : "v2-meet-toast"}>
    <span className="v2-meet-toast-text">
      {toast.kind === "kept" ? "とっておきました" : "飛ばしました"}
    </span>
    {toast.kind === "kept" ? (
      <button type="button" className="v2-meet-toast-action" onClick={onViewKept}>
        とっておいた子を見る
      </button>
    ) : (
      <button type="button" className="v2-meet-toast-action" onClick={onUndo}>
        元に戻す
      </button>
    )}
  </div>
);

export const MeetDeckFrame = ({
  toast,
  failedId,
  currentId,
  onViewKept,
  onUndo,
  onRetryKeep,
  children,
}: {
  toast: MeetToastState | null;
  // とっておけなかった子と、今前に居る子
  failedId: string | null;
  currentId: string | undefined;
  onViewKept: () => void;
  onUndo: () => void;
  onRetryKeep: (id: string) => void;
  children: ReactNode;
}) => {
  const online = useChatOnline();
  const reload = useReloadShownMeet();
  // 別の子の上に「この子を」と出さないよう、失敗した子が前に居る時だけ帯を出す
  const retryId = failedId !== null && failedId === currentId ? failedId : null;
  const band = !online || retryId !== null;
  return (
    <div className={band ? "v2-meet-deck v2-meet-deck--band" : "v2-meet-deck"}>
      {children}
      {/* 最後の1枚を送った時も「元に戻す」「とっておきました」を残す（板の知らせ） */}
      {toast && <MeetToast toast={toast} raised={band} onViewKept={onViewKept} onUndo={onUndo} />}
      {band && (
        <ScreenBand
          kind="alert"
          text={online ? "この子をとっておけませんでした" : "オフラインです"}
          onRetry={() => (retryId === null ? void reload() : onRetryKeep(retryId))}
          tab
        />
      )}
    </div>
  );
};
