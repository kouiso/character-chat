// はじまりの受付（始まり方を選んで子の返事から始める）だけの出し分け（板 TalkFirst 3〜5）。
import type { PendingTurn } from "../lib/chat-session";
import type { TurnPhase } from "../lib/turn-phase";

// 受け付けられたあとに書けなかった時。届く前の失敗は始まり方のシートが受け持つ。
export const isOpeningFailed = (phase: TurnPhase, pending: PendingTurn | null): boolean =>
  pending?.opening !== undefined && (phase === "no_reply" || phase === "rejected");
