// はじまりの受付（板 TalkFirst 3〜5）と、読み込み・待ちの出し分け。chat-view の分岐を増やさんために置く。
import { ChatConversationMissingError } from "../lib/chat-session";
import type { PendingTurn } from "../lib/chat-session";
import { isWaitingPhase, markerText, type TurnPhase } from "../lib/turn-phase";

import { failureCopy } from "./chat-turn-failure";
import type { TalkLoadPhase } from "./talk-load-state";

export const isOpeningPending = (pending: PendingTurn | null): boolean =>
  pending?.opening !== undefined;

// 受け付けられたあとに書けなかった時。届く前の失敗は始まり方のシートが受け持つ。
export const isOpeningFailed = (phase: TurnPhase, pending: PendingTurn | null): boolean =>
  isOpeningPending(pending) && (phase === "no_reply" || phase === "rejected");

// 書けなかったはじまりは札で伝える。1 日の上限は理由が要るので、下の失敗の枠も残す。
export const failureViewFor = (
  phase: TurnPhase,
  openingFailed: boolean,
  dailyLimitMessage: string | null,
) => {
  if (!openingFailed) {
    return { marker: markerText(phase), failure: failureCopy(phase, dailyLimitMessage) };
  }
  const failure = dailyLimitMessage === null ? null : failureCopy(phase, dailyLimitMessage);
  return { marker: null, failure };
};

// 会話を指して開いた時は、画面が動き出す前から読み込み中にする。初回のひとことが一瞬見えるのを防ぐ。
export const initialLoadPhase = (conversationId: string | undefined): TalkLoadPhase =>
  conversationId ? "loading" : "idle";

export const failedLoadPhase = (cause: unknown): TalkLoadPhase => {
  if (cause instanceof ChatConversationMissingError) return "missing";
  return navigator.onLine ? "failed" : "offline";
};

export const isSendBlocked = ({
  text,
  busy,
  regenerating,
  pending,
  withdrawn,
}: {
  text: string;
  busy: boolean;
  regenerating: boolean;
  pending: PendingTurn | null;
  // 直前の受付を取り下げた直後。state の pending はまだ前の値なので見ない。
  withdrawn: boolean | undefined;
}): boolean => !text || busy || regenerating || (pending !== null && !withdrawn);

export const openingField = (opening: PendingTurn["opening"]): Pick<PendingTurn, "opening"> =>
  opening ? { opening } : {};

export const showsStop = (phase: TurnPhase, regenerating: boolean): boolean =>
  isWaitingPhase(phase) || regenerating;

export const showsFirstLead = (
  newConversationKey: string | undefined,
  loadPhase: TalkLoadPhase,
  bubbleCount: number,
): boolean => Boolean(newConversationKey) && loadPhase === "idle" && bubbleCount === 0;

export const greetingWhenLoaded = (
  loadPhase: TalkLoadPhase,
  greeting: string | null,
): string | null => (loadPhase === "idle" ? greeting : null);

export const showsFooter = (loadPhase: TalkLoadPhase, pending: PendingTurn | null): boolean =>
  loadPhase === "idle" || loadPhase === "loading" || pending !== null;

export const showsChipSkeleton = ({
  loadPhase,
  phase,
  pending,
  suggestOn,
  regenerating,
}: {
  loadPhase: TalkLoadPhase;
  phase: TurnPhase;
  pending: PendingTurn | null;
  suggestOn: boolean;
  regenerating: boolean;
}): boolean => {
  if (loadPhase === "loading") return true;
  // はじまりの待ちは、候補を切っていても板どおり札を出す。
  if (isOpeningPending(pending) && isWaitingPhase(phase)) return true;
  return suggestOn && showsStop(phase, regenerating);
};

// 書けなかったはじまりの発言には、発言の操作を出さない（札の「もう一度」が受け持つ）。
export const pendingForAction = (
  phase: TurnPhase,
  pending: PendingTurn | null,
): PendingTurn | null => (isOpeningFailed(phase, pending) ? null : pending);

export const isTurnLocked = (
  busy: boolean,
  pending: PendingTurn | null,
  regenerating: boolean,
): boolean => busy || pending !== null || regenerating;

export const stopActionFor = (
  regeneration: { running: boolean; stop: () => Promise<void> },
  stopTurn: () => void,
): (() => void) => (regeneration.running ? () => void regeneration.stop() : stopTurn);

// 板の入力欄の文。はじまりを書いている間と返事が届き始めたあとは「なに話す？」、
// まだ何も届いていない返事や別の返事を待つ間は追記を促す。
export const composerPlaceholder = (
  phase: TurnPhase,
  pending: PendingTurn | null,
  regenerating: boolean,
): string =>
  showsStop(phase, regenerating) && phase !== "arriving" && !isOpeningPending(pending)
    ? "つづけて書けます"
    : "なに話す？";

// 「止める」を押した直後の出し分け（板 TalkWaiting「止める」を押したあと）。
// 印は止めた返事の下に置き、保存された返事が無ければ並びの末尾に置く。候補は印が在る間は出さない。
// 止めた返事は id で覚える。末尾の吹き出しに付けると、別の返事や画像へ印が移る。
// その時の replyId は null。
export type StoppedNotice = { replyId: string | null } | null;

export const stoppedView = (
  notice: StoppedNotice,
  bubbles: readonly { id?: string }[],
  suggestOn: boolean,
) => ({
  markerIndex: notice?.replyId ? bubbles.findIndex((bubble) => bubble.id === notice.replyId) : -1,
  markerAtEnd: notice !== null && notice.replyId === null,
  suggestOn: suggestOn && notice === null,
});

export const replyActionState = (
  latest: boolean,
  pending: PendingTurn | null,
  stopped: boolean,
) => ({ inRow: latest && pending === null, muted: latest && stopped });
