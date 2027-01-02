import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import type { ComponentProps, Dispatch, RefObject, SetStateAction } from "react";

import { useMessageMarks } from "../hook/use-message-marks";
import { bubbleReplyKey, useChatVoice } from "../hook/use-chat-voice";
import { useTalkFooterHeight } from "../hook/use-talk-footer-height";
import { useRegenerate } from "../hook/use-regenerate";
import type { SendOutcome } from "../hook/use-voice-call";
import type { useRewrite } from "../hook/use-rewrite";
import { useTalkAction } from "../hook/use-talk-action";
import { runBranchAction } from "../lib/branch";
import { MAX_MESSAGE_LENGTH } from "../lib/chat-limits";
import {
  ChatConnectionError,
  ChatDailyLimitError,
  ChatRequestRejectedError,
  ChatRoomBusyError,
  ChatTurnActiveError,
  clearPendingTurn,
  isPendingSaved,
  loadChatHistory,
  readChatSession,
  readChatTurnState,
  requestChatImage,
  stopChatTurn,
  withdrawChatTurn,
  writeChatSession,
  writePendingTurn,
  type ChatBubble,
  type ChatImageParams,
  type PendingTurn,
  type StoredTurn,
  type TurnStateRequest,
} from "../lib/chat-session";
import { revealBaseAt, revealChunk, scheduleReveal } from "../lib/chunk-reveal";
import { useChatOnline } from "../lib/chat-online";
import { isMediaRow, isPlaceholderRow } from "../lib/media-row";
import { messageLayers } from "../lib/message-layers";
import { splitVoiceSegments } from "../lib/voice-segments";
import {
  isCreationNoticePhase,
  hasMessageAction,
  isFailurePhase,
  isWaitingPhase,
  type TurnPhase,
} from "../lib/turn-phase";
import { followTurn } from "../lib/turn-stream";
import { playVoiceText, type VoicePlayback, type VoiceResult } from "../lib/tts";
import { characterInitial, shortCharacterName } from "../lib/character-name";
import { saveConversationMeta } from "../lib/conversation-meta-client";

import { BranchControls } from "./branch-controls";
import { TalkFailureCards, useTalkFailure } from "./talk-action-failure";
import { FlowMarker, RewriteConfirmSheet, RewriteEditor } from "./talk-rewrite";
import { BookmarkPanel } from "./bookmark-panel";
import { showToastAfterReload } from "../lib/toast";
import { ConversationForeshadowPanel } from "./chat-foreshadow";
import { ChatHeaderControls } from "./chat-header-controls";
import { ChatImage } from "./chat-image";
import { ChatMessage, ChatMessageText } from "./chat-message";
import { ChatMessageLog, type ChatMessageLogHandle } from "./chat-message-log";
import { LearnedMemoryLink } from "./learned-memory-link";
import { LedgerPanel } from "./ledger-panel";
import { MessageActions } from "./message-actions";
import { ChatChoiceChips } from "./chat-choice-chips";
import {
  StoppedMarker,
  TurnFailureBox,
  TurnMarker,
  TurnMessageAction,
  TurnStopButton,
  failureActionsFor,
  type FailureAction,
} from "./chat-turn-failure";
import { ChatWaiting, TypingDots } from "./chat-waiting";
import { InnerVoiceErrorCard, VoiceErrorCard } from "./voice-error-card";
import { VoiceStatusBar } from "./voice-status-bar";
import { CallScreen, type CallScreenProps } from "./call-screen";
import { TalkIcon } from "./talk-icon";
import { StartSheet, composeStartText, relationFromStart, type StartChoice } from "./start-sheet";
import { TalkSceneBar } from "./talk-scene-bar";
import { TalkFirstLead } from "./talk-first-lead";
import { TalkNoticeCard } from "./talk-notice-card";
import {
  composerPlaceholder,
  failedLoadPhase,
  failureViewFor,
  greetingWhenLoaded,
  initialLoadPhase,
  isOpeningFailed,
  isOpeningPending,
  isSendBlocked,
  isTurnLocked,
  openingField,
  pendingForAction,
  showsChipSkeleton,
  showsFirstLead,
  showsFooter,
  showsStop,
  stopActionFor,
  replyActionState,
  stoppedView,
  type StoppedNotice,
} from "./talk-opening";
import { TalkChipSkeleton, TalkLoadState, type TalkLoadPhase } from "./talk-load-state";
import { TalkMood } from "./talk-mood";
import { TalkMenuSheet } from "./talk-menu-sheet";
import { useTalkRestart } from "./talk-restart";
import { ReferenceImagePicker, type ReferenceImageValue } from "./reference-image-picker";
import "./talk-screen.css";

import type { ChatSseEvent } from "../lib/sse-events";
import type { ReplyStyle } from "../server/user-settings";

// 直近の確定アシスタント発話（自動再生・通話ループの発話対象）。
const isPlayableAssistant = (bubble: ChatBubble): boolean =>
  bubble.role === "assistant" && !bubble.pending && Boolean(bubble.text) && !isMediaRow(bubble);

// コピーや共有で外へ出す文。仮の本文は返事ではないので空にし、その操作を出さない。
const outwardText = (bubble: ChatBubble): string => (isPlaceholderRow(bubble) ? "" : bubble.text);

const hasSpokenLine = (text: string): boolean => splitVoiceSegments(text).length > 0;

const hasInnerVoice = (bubble: ChatBubble): boolean =>
  messageLayers(bubble.text, false).some((layer) => layer.kind === "inner");

export type ChatViewProps = {
  backSlot?: React.ReactNode;
  characterId: string;
  characterName: string;
  characterAvatar?: string | null;
  // 会話が始まる前にキャラが差し出す「初回のひとこと」。履歴に無い表示専用の冒頭バブル。
  characterGreeting?: string | null;
  // 肩書き（先頭）と札。まだ発言が無い会話の頭に出す。
  characterTags?: string[];
  initialConversationId?: string;
  newConversationKey?: string;
  storyId?: string;
  // 「はじめから話す」で新しい会話へ移る手段。移れなければ reject する。
  onRestart?: () => Promise<void>;
  // 燈デザイン「持つ手」（板 TalkLeft）。左は送信・止めると「＋」を左右入れ替える。
  handedness?: "right" | "left";
  // 返答スタイル「選択肢」では、返事の候補の入切とは別に返事のあとへ選択肢を出す。
  replyStyle?: ReplyStyle;
  // 全画面の通話（RIT-213）。開閉は URL の側（戻る操作で閉じるため）が持つ。
  callOpen?: boolean;
  onCallOpen?: () => void;
  onCallClose?: () => void;
};

const withPending = (history: ChatBubble[], nextTurn: number, pending: PendingTurn): ChatBubble[] =>
  nextTurn > pending.baseTurn
    ? history
    : [
        ...history,
        { role: "user", text: pending.text },
        { role: "assistant", text: "", pending: true },
      ];

// 古いページを前へ足す。同じ行が境界で重なった時は、すでに出ている方を残す。
const prependOlderBubbles = (current: ChatBubble[], older: ChatBubble[]): ChatBubble[] => {
  const currentIds = new Set(current.map((bubble) => bubble.id).filter(Boolean));
  return [...older.filter((bubble) => !bubble.id || !currentIds.has(bubble.id)), ...current];
};

// 返信後の差分読み込みを、画面に載っている古いページへつなぐ。未確定の仮バブルは
// サーバーへ保存された同じターンへ置き換わるので残さない。応答が境界をまたいでも
// 同じ行を2枚にすると key が重なり、開いた操作欄が壊れるので id の重複は新しい側へ寄せる。
const replaceTailBubbles = (
  current: ChatBubble[],
  tail: ChatBubble[],
  fromTurn: number,
): ChatBubble[] => {
  const tailIds = new Set(tail.map((bubble) => bubble.id).filter(Boolean));
  return [
    ...current.filter(
      (bubble) =>
        bubble.turn !== undefined &&
        bubble.turn < fromTurn &&
        (bubble.id === undefined || !tailIds.has(bubble.id)),
    ),
    ...tail,
  ];
};

// さかのぼり入口。本体の分岐を増やさないよう、出すかどうかはここへ閉じる。
const OlderHistoryRow = ({
  visible,
  loading,
  onLoad,
}: {
  visible: boolean;
  loading: boolean;
  onLoad: () => void;
}) => {
  if (!visible) return null;
  return (
    <div className="v2-history-older-row">
      <button type="button" onClick={onLoad} disabled={loading}>
        前の発言を読む
      </button>
    </div>
  );
};

// バブルに載せる data 属性。ブックマークジャンプと画像ジャンプの起点。
const bubbleDataAttrs = (bubble: ChatBubble) => ({
  ...(bubble.imageUrl ? { "data-image-src": bubble.imageUrl } : {}),
  ...(bubble.id ? { "data-message-id": bubble.id } : {}),
});

// withPending で足した「送信文 + 作成中の返信」の 2 つを外す。
const withoutPending = (history: ChatBubble[], pending: PendingTurn): ChatBubble[] => {
  const last = history.at(-1);
  const user = history.at(-2);
  return last?.role === "assistant" &&
    last.pending &&
    user?.role === "user" &&
    user.text === pending.text
    ? history.slice(0, -2)
    : history;
};

// 並びの位置を key にすると、前の発言が消えた時に開いた操作欄が次の発言へ付け替わる。
// 一方、枝の切り替えは同じターン・同じ役割の別の行を active にして行の id を変えるので、
// id を key にすると切り替えた行の枝操作欄が作り直されて閉じる。保存済みの行は
// 「ターン + 役割」（active は 1 行だけ・ターン番号は保存値で詰まらない）で区別する。
// 万一同じ組が重なる時だけ id を足して衝突を避ける。id を持たない行は、送信中の返信なら
// 固定名、確定済みの断片なら同じ役割の中での出現順で区別する。
const bubbleKeys = (bubbles: ChatBubble[]): string[] => {
  const groupOf = (bubble: ChatBubble) => `${bubble.turn}:${bubble.role}`;
  const groupCount = new Map<string, number>();
  for (const bubble of bubbles) {
    if (bubble.id === undefined || bubble.turn === undefined) continue;
    groupCount.set(groupOf(bubble), (groupCount.get(groupOf(bubble)) ?? 0) + 1);
  }
  const localCount = { user: 0, assistant: 0 };
  return bubbles.map((bubble) => {
    if (bubble.id !== undefined && bubble.turn !== undefined) {
      const group = groupOf(bubble);
      return (groupCount.get(group) ?? 0) > 1 ? `${group}:${bubble.id}` : group;
    }
    if (bubble.pending) return `pending-${bubble.role}`;
    const key = `local-${bubble.role}-${localCount[bubble.role]}`;
    localCount[bubble.role] += 1;
    return key;
  });
};

const failureMessage = (cause: unknown): string =>
  cause instanceof Error ? cause.message : "返信を確認できませんでした。";

// 画像設定欄の生入力（空欄 = レシピ既定値へ倒す。RIT-183）。
type ImageParamFields = {
  cfg: string;
  seed: string;
  negativePrompt: string;
  width: string;
  height: string;
  strength: string;
};

const EMPTY_IMAGE_PARAMS: ImageParamFields = {
  cfg: "",
  seed: "",
  negativePrompt: "",
  width: "",
  height: "",
  strength: "",
};

// 空欄は未指定として削り、数値欄は整数/実数へ変換する。壊れた入力は
// 黙って捨てず false を返して画面へ理由を出す（サーバの 400 より先に説明できる）。
const parseImageParams = (
  fields: ImageParamFields,
): { ok: true; params: ChatImageParams } | { ok: false } => {
  // 空欄は null、変換できる値は number、壊れた入力は undefined を返す。
  const numberField = (raw: string, int: boolean): number | null | undefined => {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const value = Number(trimmed);
    return Number.isFinite(value) && (!int || Number.isInteger(value)) ? value : undefined;
  };
  const parsed = {
    cfg: numberField(fields.cfg, false),
    seed: numberField(fields.seed, true),
    width: numberField(fields.width, true),
    height: numberField(fields.height, true),
    strength: numberField(fields.strength, false),
  };
  if (Object.values(parsed).some((value) => value === undefined)) return { ok: false };
  const params: ChatImageParams = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (typeof value === "number") (params as Record<string, number>)[key] = value;
  }
  const negative = fields.negativePrompt.trim();
  if (negative) params.negativePrompt = negative;
  return { ok: true, params };
};

// 画像生成ボタンの中身。会話がまだサーバへ作られとらん時は先にメッセージ送信を促す。
// imageUrl からメッセージ id を取る（/api/media/<id> 形。i2i 参照元の指定に使う）。
const messageIdOfImage = (imageUrl: string | undefined): string | null => {
  if (!imageUrl) return null;
  const id = imageUrl.split("/").pop();
  return id ? decodeURIComponent(id) : null;
};

// 「もう一度」が効かん失敗の code（部屋が書く failure_code と同じ集合）。
// 開き直しと出来事の受けの両方で同じ分け方を使う。
const REJECT_FAILURE_CODES: ReadonlySet<string> = new Set([
  "withdrawn",
  "conflict",
  "conversation_advanced",
  "conversation_rewound",
  // 試行回数を使い切った送信は「もう一度」が無い（板 TalkError 5）。
  "attempt_limit",
]);

// 開き直しの受付の調べ結果から、続き方を決める。
// "attach" は部屋へつなぎ直し。それ以外はその失敗の状態の枠へ進む。
const resumeActionFor = (request: TurnStateRequest | null): "attach" | "stopped" | TurnPhase => {
  if (request === null) return "send_failed";
  if (
    request.status === "queued" ||
    request.status === "running" ||
    request.status === "succeeded"
  ) {
    return "attach";
  }
  if (request.status === "stopped") return "stopped";
  if (request.status !== "failed") return "send_failed";
  // 確定的な拒否は「入力に戻す」の枠、それ以外は「返事が届かなかった」枠へ。
  return request.failureCode !== null &&
    request.failureCode !== undefined &&
    REJECT_FAILURE_CODES.has(request.failureCode)
    ? "rejected"
    : "no_reply";
};

// 発言の操作を出す行の番号。失敗の時の、pending と文が一致するいちばん後ろの本人の発言だけ
//（同じ文を前にも送っていると、前の行に当たる）。-1 は「出さん」。
const actionIndexFor = (
  phase: TurnPhase,
  pending: PendingTurn | null,
  bubbles: ChatBubble[],
): number => {
  if (pending === null) return -1;
  if (!hasMessageAction(phase) && !hasUnsavedMenu(phase)) return -1;
  return bubbles.findLastIndex((bubble) => bubble.role === "user" && bubble.text === pending.text);
};

// 返事が届かなかった・途中で止まった発言は、受付は済んでいて行の番号がまだ無い。
const hasUnsavedMenu = (phase: TurnPhase): boolean => phase === "no_reply" || phase === "cut_off";

// まだ保存されていない発言の操作。書き直す先の行が無いので、取り下げて入力欄へ戻す。
const UnsavedMessageActions = ({ text, onRewrite }: { text: string; onRewrite: () => void }) => (
  <MessageActions role="user" text={text} marks={[]} onToggle={() => {}} onRewrite={onRewrite} />
);

type ChatErrorBarProps = {
  error: string;
  canResume: boolean;
  terminalFailure: boolean;
  busy: boolean;
  onRecover: () => void;
  onRetry: () => void;
};

// 再接続と入力へ戻す道を常に並べる。失敗の種類を画面が決めると、戻したい時に再試行を重ねさせる。
const ChatErrorBar = ({
  error,
  canResume,
  terminalFailure,
  busy,
  onRecover,
  onRetry,
}: ChatErrorBarProps) => (
  <div className="v2-error" role="alert">
    {error}
    {canResume && (
      <>
        {!terminalFailure && (
          <button type="button" onClick={onRetry} disabled={busy}>
            再接続・再試行
          </button>
        )}
        <button type="button" onClick={onRecover} disabled={busy}>
          入力に戻す
        </button>
      </>
    )}
    <a href="/">会話一覧へ戻る</a>
  </div>
);

// バブルのメディア。動画（RIT-190）は video 要素、画像は従来どおり img。
const BubbleMedia = ({ bubble }: { bubble: ChatBubble }) => {
  if (!bubble.imageUrl) return null;
  if (bubble.mediaKind === "video") {
    return <video className="v2-bubble-video" src={bubble.imageUrl} controls preload="metadata" />;
  }
  return <ChatImage src={bubble.imageUrl} />;
};

// 画像バブルの「表情変更」（i2i）の入口と入力欄。対象の画像で無い時はボタンだけ。
const I2iSlot = ({
  bubble,
  open,
  instruction,
  disabled,
  onOpen,
  onInstruction,
  onSubmit,
}: {
  bubble: ChatBubble;
  open: string | null;
  instruction: string;
  disabled: boolean;
  onOpen: (target: string | null) => void;
  onInstruction: (value: string) => void;
  onSubmit: () => void;
}) => {
  const messageId = bubble.mediaKind === "video" ? null : messageIdOfImage(bubble.imageUrl);
  if (messageId === null) return null;
  if (open !== messageId) {
    return (
      <div className="v2-i2i">
        <button type="button" onClick={() => onOpen(messageId)} disabled={disabled}>
          表情変更
        </button>
      </div>
    );
  }
  return (
    <div className="v2-i2i">
      <input
        value={instruction}
        onChange={(event) => onInstruction(event.target.value)}
        placeholder="例: 怒った顔"
        aria-label="表情変更の依頼"
      />
      <button type="button" onClick={onSubmit} disabled={disabled || !instruction.trim()}>
        生成
      </button>
      <button type="button" onClick={() => onOpen(null)}>
        やめる
      </button>
    </div>
  );
};

type ChatFooterProps = {
  trayContent: React.ReactNode;
  busy: boolean;
  imageBusy: boolean;
  pending: PendingTurn | null;
  phase: TurnPhase;
  error: string | null;
  failure: { primary: string; secondary?: string } | null;
  failureActions: FailureAction[];
  rewoundFrom: number | null;
  onRestoreRewound: () => Promise<void>;
  onWithdraw: () => void;
  onRetry: () => void;
  stopping: boolean;
  onStop: () => void;
  // 返事を小出ししている途中。
  revealing: boolean;
  onShowAll: () => void;
  input: string;
  onInput: Dispatch<SetStateAction<string>>;
  onSubmit: (event: React.FormEvent) => Promise<void>;
  onPick: (text: string) => Promise<unknown>;
  onImage: () => void;
  characterId: string;
  getConversationId: () => string | null;
  // 返事が進む・枝で差し替わるたび変わる値。候補チップの取り直しの合図。
  historyVersion: string;
  // 履歴を読む前の仮の版で分かれ道を取ると、読み終わった版でもう一度取ることになる。
  choicesReady: boolean;
  suggestOn: boolean;
  replyStyle: ReplyStyle;
  handedness: "right" | "left";
  onCall: () => void;
  // 「＋」の「声で聞く」。いちばん新しい返事を鳴らす。返事が無ければ null（押せない）。
  onListenLatest: (() => void) | null;
  // 読み込み中・はじまりを書いている間は、返事の候補の場所に形だけを出す。
  chipsPending?: boolean;
  // 返事を作り直している間は、送信を「止める」に替える。
  regenerating: boolean;
};

const ChatTray = ({
  busy,
  imageBusy,
  pending,
  onImage,
  trayContent,
  onCall,
  onListenLatest,
}: Pick<
  ChatFooterProps,
  "busy" | "imageBusy" | "pending" | "onImage" | "trayContent" | "onCall" | "onListenLatest"
>) => (
  <section className="v2-talk-tray" aria-label="トークの操作">
    <div className="v2-talk-handle" aria-hidden="true" />
    <p className="v2-talk-caption">よく使う</p>
    <div className="v2-talk-tiles">
      <button
        type="button"
        className="v2-talk-tile"
        onClick={onImage}
        disabled={[busy, imageBusy, pending !== null].some(Boolean)}
      >
        <TalkIcon name="image" />
        {imageBusy ? "描いています" : "画像をもらう"}
      </button>
      <button
        type="button"
        className="v2-talk-tile"
        onClick={onListenLatest ?? undefined}
        disabled={onListenLatest === null}
      >
        <TalkIcon name="speaker" />
        声で聞く
      </button>
      {/* 使えない端末でも出し、押した先の通話の画面で「ここでは通話を使えません」と伝える（板 Call）。 */}
      <button type="button" className="v2-talk-tile" onClick={onCall}>
        <TalkIcon name="phone" />
        電話する
      </button>
    </div>
    <div className="v2-talk-tray-sections">{trayContent}</div>
  </section>
);

// 字数カウンタ（WORDING）: 1 行の欄は上限の 8 割を超えた時だけ出す。
// 超えた時は失敗の文と「!」の印を左に、数えを右端に並べる。
const TalkCounter = ({ count }: { count: number }) => {
  if (count <= MAX_MESSAGE_LENGTH * 0.8) return null;
  const overLimit = count > MAX_MESSAGE_LENGTH;
  const current = count.toLocaleString("ja-JP");
  const max = MAX_MESSAGE_LENGTH.toLocaleString("ja-JP");
  return (
    <div className={overLimit ? "v2-talk-counter over" : "v2-talk-counter"}>
      {overLimit && (
        <span className="v2-talk-counter-text">
          <span className="v2-talk-counter-mark">
            <TalkIcon name="alert" />
          </span>
          <span>
            <span>メッセージは {max} 文字までです。</span>
            <span>いま {current} 文字です。</span>
          </span>
        </span>
      )}
      <span
        className="v2-talk-counter-num"
        {...(overLimit
          ? { role: "img", "aria-label": `${current} 文字。上限は ${max} 文字。超えています` }
          : {})}
      >
        {overLimit && <TalkIcon name="alert" />}
        {current} / {max}
      </span>
    </div>
  );
};

const COMPOSER_MAX_HEIGHT_PX = 180;

const ChatComposerInput = ({
  value,
  onChange,
  placeholder,
  disabled,
  canSubmit,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  disabled: boolean;
  canSubmit: boolean;
}) => {
  const ref = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    // 高さを一度戻してから scrollHeight を読まないと、文字を消した時に縮まない。
    element.style.height = "0px";
    const nextHeight = Math.min(element.scrollHeight, COMPOSER_MAX_HEIGHT_PX);
    element.style.height = `${nextHeight}px`;
    element.style.overflowY = element.scrollHeight > COMPOSER_MAX_HEIGHT_PX ? "auto" : "hidden";
  }, [value]);

  return (
    <textarea
      ref={ref}
      rows={1}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      onKeyDown={(event) => {
        if (
          event.key !== "Enter" ||
          event.shiftKey ||
          event.nativeEvent.isComposing ||
          event.nativeEvent.keyCode === 229 ||
          !canSubmit
        )
          return;
        event.preventDefault();
        event.currentTarget.form?.requestSubmit();
      }}
      placeholder={placeholder}
      aria-label="メッセージ"
      disabled={disabled}
    />
  );
};

const composerCanSubmit = ({
  phase,
  busy,
  imageBusy,
  pending,
  input,
  overLimit,
}: {
  phase: TurnPhase;
  busy: boolean;
  imageBusy: boolean;
  pending: PendingTurn | null;
  input: string;
  overLimit: boolean;
}): boolean =>
  !isWaitingPhase(phase) &&
  !busy &&
  !imageBusy &&
  (pending === null || isOpeningFailed(phase, pending)) &&
  input.trim().length > 0 &&
  !overLimit;

// 「＋」の開閉ボタン。開いている間は「閉じる」の✕へ姿を変える。
const TrayToggle = ({ open, onToggle }: { open: boolean; onToggle: () => void }) => (
  <button
    type="button"
    className="v2-talk-plus"
    aria-label={open ? "閉じる" : "ひらく（画像・電話・しおり・場面）"}
    aria-expanded={open}
    onClick={onToggle}
  >
    <TalkIcon name={open ? "close" : "plus"} />
  </button>
);

// 入力の行とその上の通知。待っている間は送信ボタンを「止める」と入れ替える（部品 D）。
// 持つ手が左の時は「＋」と送信・止めるの位置を左右入れ替える（板 TalkLeft）。
// 候補を待つ間は、板どおり空の札にする。候補の部品は外さずに、取りに行くのだけ止める。
const TalkChoiceSlot = ({
  skeleton,
  ...props
}: ComponentProps<typeof ChatChoiceChips> & { skeleton: boolean }) => (
  <>
    {skeleton && <TalkChipSkeleton />}
    {/* 隠すだけにする。入切を倒すと、待ちが終わった時に候補を取り直して呼び出しが増える。 */}
    <div hidden={skeleton}>
      <ChatChoiceChips {...props} />
    </div>
  </>
);

// 始まり方を選んだ返事を途中で止めても、残った返事があれば選んだ関係は覚える。
const rememberStoppedOpening = (turn: PendingTurn, outcome: string) => {
  if (!turn.opening || (outcome !== "truncated" && outcome !== "saved")) return;
  rememberStartRelation(turn.characterId, turn.conversationId, turn.opening.relation);
};

// 小出しの途中で、次の塊を待つ泡（板 TalkWaiting 2）。
const RevealDots = ({ bubble, visible }: { bubble: ChatBubble; visible: boolean }) =>
  visible && bubble.pending && bubble.role === "assistant" && !bubble.text ? (
    <div role="status" aria-label="返事が届いています">
      <TypingDots />
    </div>
  ) : null;

const ChatFooter = ({
  trayContent,
  busy,
  imageBusy,
  pending,
  phase,
  error,
  failure,
  failureActions,
  rewoundFrom,
  onRestoreRewound,
  onWithdraw,
  onRetry,
  stopping,
  onStop,
  revealing,
  onShowAll,
  input,
  onInput,
  onSubmit,
  onPick,
  onImage,
  characterId,
  getConversationId,
  historyVersion,
  choicesReady,
  suggestOn,
  replyStyle,
  handedness,
  onCall,
  onListenLatest,
  chipsPending,
  regenerating,
}: ChatFooterProps) => {
  const [trayOpen, setTrayOpen] = useState(false);
  const overLimit = input.length > MAX_MESSAGE_LENGTH;
  const canSend = composerCanSubmit({ phase, busy, imageBusy, pending, input, overLimit });
  const footerRef = useTalkFooterHeight();
  return (
    <div className="v2-talk-footer" ref={footerRef}>
      {error && (
        <ChatErrorBar
          error={error}
          canResume={pending !== null && !isFailurePhase(phase)}
          terminalFailure={phase === "rejected"}
          busy={busy}
          onRecover={onWithdraw}
          onRetry={onRetry}
        />
      )}
      {failure !== null && <TurnFailureBox {...failure} actions={failureActions} />}
      {trayOpen && (
        <ChatTray
          busy={busy}
          imageBusy={imageBusy}
          pending={pending}
          onImage={onImage}
          trayContent={trayContent}
          onCall={onCall}
          onListenLatest={onListenLatest}
        />
      )}
      <RewoundSlot rewound={rewoundFrom !== null} busy={busy} onRestore={onRestoreRewound}>
        <TalkChoiceSlot
          skeleton={chipsPending === true}
          characterId={characterId}
          conversationId={getConversationId()}
          // 小出し中はまだ返事が確定していないので、候補も分かれ道も取りに行かせない。
          disabled={busy || pending !== null || revealing}
          version={historyVersion}
          choicesReady={choicesReady}
          suggestOn={suggestOn}
          replyStyle={replyStyle}
          onPick={(text) => void onPick(text)}
        />
      </RewoundSlot>
      <TalkCounter count={input.length} />
      <form
        className="v2-chat-form"
        data-hand={handedness}
        onSubmit={(event) => {
          void onSubmit(event);
        }}
      >
        <TrayToggle open={trayOpen} onToggle={() => setTrayOpen(!trayOpen)} />
        <ChatComposerInput
          value={input}
          onChange={(value) => onInput(value)}
          // 板 TalkWaiting: 返事を待っている間は追記を促す文へ変わる。
          placeholder={composerPlaceholder(phase, pending, regenerating)}
          disabled={imageBusy}
          canSubmit={canSend}
        />
        {showsStop(phase, regenerating) ? (
          // 部品 D: 待っている間は送信ボタンと入れ替わる（FR-6）。小出しの途中だけ、
          // 残りを待たずに読める道を隣へ出す。
          <>
            {revealing && (
              <button type="button" className="v2-turn-show-all" onClick={onShowAll}>
                全部表示
              </button>
            )}
            <TurnStopButton disabled={stopping} onClick={onStop} />
          </>
        ) : (
          <button type="submit" aria-label="送信" disabled={!canSend}>
            <TalkIcon name="send" />
          </button>
        )}
      </form>
    </div>
  );
};

type LoadedChatHistory = Awaited<ReturnType<typeof loadChatHistory>>;

const reloadHistoryAfterImage = async (
  deps: {
    setError: Dispatch<SetStateAction<string | null>>;
    setImageBusy: Dispatch<SetStateAction<boolean>>;
    reloadHistory: (conversationId: string, signal: AbortSignal) => Promise<void>;
  },
  conversationId: string,
  signal: AbortSignal,
): Promise<void> => {
  try {
    // 画像がターンを1つ消費するので、番号は履歴を読み直してサーバの値に揃える。
    await deps.reloadHistory(conversationId, signal);
  } catch (cause) {
    deps.setError(failureMessage(cause));
  } finally {
    deps.setImageBusy(false);
  }
};

const runImageRequest = async (deps: {
  characterId: string;
  conversationId: RefObject<string | null>;
  busy: boolean;
  imageBusy: boolean;
  pending: PendingTurn | null;
  imageParamFields: ImageParamFields;
  // i2i 用: 参照元メッセージ id と表情変更等の依頼文（RIT-184）。
  sourceMessageId?: string;
  instruction?: string;
  referenceImage?: ReferenceImageValue | null;
  setError: Dispatch<SetStateAction<string | null>>;
  setImageBusy: Dispatch<SetStateAction<boolean>>;
  reloadHistory: (conversationId: string, signal: AbortSignal) => Promise<void>;
  // 小出しの残りを先に出し切る。履歴で置き換えたあとに残りが重ねて出るのを防ぐ。
  flushRevealRest: () => boolean;
}): Promise<boolean> => {
  const targetConversationId = deps.conversationId.current;
  if (!targetConversationId) {
    deps.setError("画像を作る前に、まずメッセージを送って会話を始めてください。");
    return false;
  }
  if (deps.busy || deps.imageBusy || deps.pending) return false;
  const parsed = parseImageParams(deps.imageParamFields);
  if (!parsed.ok) {
    deps.setError("画像設定の数値を確認してください。");
    return false;
  }
  deps.flushRevealRest();
  const abort = new AbortController();
  deps.setImageBusy(true);
  deps.setError(null);
  try {
    await requestChatImage(
      deps.characterId,
      targetConversationId,
      {
        ...parsed.params,
        ...(deps.sourceMessageId ? { sourceMessageId: deps.sourceMessageId } : {}),
        ...(deps.instruction ? { instruction: deps.instruction } : {}),
        ...(deps.referenceImage
          ? {
              referenceImage: {
                mediaType: deps.referenceImage.mediaType,
                data: deps.referenceImage.data,
              },
            }
          : {}),
      },
      abort.signal,
    );
  } catch (cause) {
    deps.setError(failureMessage(cause));
    deps.setImageBusy(false);
    return false;
  }
  await reloadHistoryAfterImage(deps, targetConversationId, abort.signal);
  return true;
};

const resolveInitialConversation = (
  characterId: string,
  initialConversationId: string | undefined,
  newConversationKey: string | undefined,
): { conversationId?: string; missingKey?: boolean; storageError?: boolean } => {
  if (!newConversationKey || initialConversationId) {
    return { conversationId: initialConversationId };
  }
  try {
    const conversationId =
      localStorage.getItem(`v2-new-chat:${characterId}:${newConversationKey}`) ?? undefined;
    return conversationId ? { conversationId } : { missingKey: true };
  } catch {
    return { storageError: true };
  }
};

// 完了だけ届いた再接続は塊が無いので、空の作成中枠を外して履歴の読み直しで埋める。
const dropPendingAssistant = (setBubbles: Dispatch<SetStateAction<ChatBubble[]>>) =>
  setBubbles((previous) =>
    previous
      .filter((bubble) => !(bubble.pending && bubble.role === "assistant" && !bubble.text))
      .map((bubble) => ({ ...bubble, pending: false })),
  );

// 「もう一度」の再送は、最後の失敗が「失敗の出来事を受けた」か「つながらなかった」かで
// 中身が違う（板 TalkError 3・4 は retry: true、それ以外はつなぎ直し）。
type LastFailure = "event" | "connect" | null;

// ここを超えて返事が来ん時は「少し時間がかかっています」の副の文を足す（板 TalkWaiting-3）。
// 部屋側の ping 間隔（15 秒）と揃えた。出来事が流れ続けても長いなら出る。
const WAIT_SLOW_MS = 15_000;

const startScheduledReveal = (
  revealCancel: RefObject<(() => void) | null>,
  setBubbles: Dispatch<SetStateAction<ChatBubble[]>>,
  texts: string[],
  sendAt: number[] | undefined,
  baseAt: number,
  onShown?: (index: number, more: boolean) => void,
) => {
  revealCancel.current?.();
  let index = 0;
  revealCancel.current = scheduleReveal(
    texts,
    sendAt,
    (text, more) => {
      const shown = index;
      index += 1;
      setBubbles((previous) => revealChunk(previous, text, more));
      onShown?.(shown, more);
    },
    baseAt,
  );
};

// 吹き出しごとの声のボタン（板の読み上げ「この返事を声で聞く」）。鳴らせない返事には出さない。
const ListenButton = ({ onListen, onStop }: { onListen?: () => void; onStop?: () => void }) =>
  onStop ? (
    <button
      type="button"
      className="v2-talk-listen"
      aria-label="声を止める"
      aria-pressed="true"
      onClick={onStop}
    >
      <TalkIcon name="stop" />
    </button>
  ) : onListen ? (
    <button
      type="button"
      className="v2-talk-listen"
      aria-label="この返事を声で聞く"
      onClick={onListen}
    >
      <TalkIcon name="speaker" />
    </button>
  ) : null;

const whenTrue = <T,>(condition: boolean, value: T): T | undefined =>
  condition ? value : undefined;

// 書き直す・戻るは、自分の発言で今は送れる時だけ渡す。
const ownActions = (editable: boolean, actions: { onRewrite: () => void; onRewind: () => void }) =>
  editable ? actions : {};

// 吹き出しに「声を止める」が出せない時だけ、帯の側に止めるを残す。
const stopForBar = (
  greetingSpeaking: boolean,
  speaking: ChatBubble | undefined,
  stop: () => void,
) => (greetingSpeaking || (speaking?.id !== undefined && !speaking.pending) ? undefined : stop);

// 発言の中身。書き直している発言は欄に替え、確かめている間は書き直した後の文を見せる。
const BubbleBody = ({
  bubble,
  characterName,
  rewrite,
  disabled,
  trailing,
}: {
  bubble: ChatBubble;
  characterName: string;
  rewrite: ReturnType<typeof useRewrite>;
  disabled: boolean;
  trailing?: React.ReactNode;
}) => {
  const edit = bubble.role === "user" && bubble.turn === rewrite.edit?.turn ? rewrite.edit : null;
  if (isPlaceholderRow(bubble)) return null;
  if (edit?.stage === "editing") {
    return (
      <RewriteEditor
        draft={edit.draft}
        empty={edit.empty}
        disabled={disabled}
        onChange={rewrite.change}
        onCancel={rewrite.cancel}
        onSubmit={rewrite.submit}
      />
    );
  }
  return (
    <ChatMessage
      role={bubble.role}
      text={edit?.draft ?? bubble.text}
      characterName={characterName}
      streaming={bubble.pending}
      trailing={trailing}
    />
  );
};

// 台詞のある返事は、声と操作を吹き出しの右隣に置く。台詞が無ければ下の行に残す。
const hasDialogueBubble = (bubble: ChatBubble) =>
  bubble.role === "assistant" &&
  !isPlaceholderRow(bubble) &&
  messageLayers(bubble.text, bubble.pending === true).some((layer) => layer.kind === "dialogue");

// 最新の返事の「もっと」は「再生成」の行に残し、それ以外は声の隣に並べる。
const placeControls = (
  bubble: ChatBubble,
  {
    listen,
    actions,
    branch,
  }: { listen: React.ReactNode; actions: React.ReactNode; branch: React.ReactNode },
): { row: React.ReactNode; trailing: React.ReactNode } => {
  if (!hasDialogueBubble(bubble)) {
    return {
      row: (
        <>
          {listen}
          {branch}
          {actions}
        </>
      ),
      trailing: null,
    };
  }
  if (branch) {
    return {
      row: (
        <>
          {branch}
          {actions}
        </>
      ),
      trailing: listen,
    };
  }
  return {
    row: null,
    trailing: (
      <>
        {listen}
        {actions}
      </>
    ),
  };
};

// 戻した直後は、続けるかどうかが先。返事の候補の場所に出す。
const RewoundSlot = ({
  rewound,
  busy,
  onRestore,
  children,
}: {
  rewound: boolean;
  busy: boolean;
  onRestore: () => Promise<void>;
  children: React.ReactNode;
}) =>
  rewound ? (
    <div className="v2-rewound" role="status">
      <span>ここから先を戻しました</span>
      <button type="button" onClick={() => void onRestore()} disabled={busy}>
        ここから続ける
      </button>
    </div>
  ) : (
    <>{children}</>
  );

// 「初回のひとこと」の冒頭バブル。履歴に無い表示専用なので id/turn・枝操作は付けん。
const GREETING_ROLE = "assistant";
const GreetingRow = ({
  name,
  avatar,
  text,
  onListen,
  onStop,
  voiceCard,
}: {
  name: string;
  avatar?: string | null;
  text: string | null;
  onListen: (text: string) => void;
  onStop?: () => void;
  voiceCard: React.ReactNode;
}) => {
  if (!text) return null;
  // 地の文だけの挨拶は台詞の吹き出しが無いので、返事と同じ置き場所の判定を通す。
  const controls = placeControls(
    { role: GREETING_ROLE, text },
    {
      listen: (
        <ListenButton
          onStop={onStop}
          onListen={hasSpokenLine(text) ? () => onListen(text) : undefined}
        />
      ),
      actions: <MessageActions role="assistant" text={text} marks={[]} onToggle={() => {}} />,
      branch: null,
    },
  );
  return (
    <div className="v2-turn-row assistant">
      <span className="v2-avatar" aria-hidden>
        {characterInitial(name)}
        {avatar && <img src={avatar} alt="" onError={(e) => e.currentTarget.remove()} />}
      </span>
      <div className="v2-bubble v2-message-turn assistant">
        <ChatMessage
          role={GREETING_ROLE}
          text={text}
          characterName={name}
          trailing={controls.trailing}
        />
      </div>
      <div className="v2-talk-bubble-controls">{controls.row}</div>
      {voiceCard}
    </div>
  );
};

// 相手の発言の左の顔。画像が無い・404 の時は外して頭文字へ戻す
//（公式キャラは /avatars/ で配信）。
const AssistantAvatar = ({ name, avatar }: { name: string; avatar?: string | null }) => (
  <span className="v2-avatar" aria-hidden>
    {characterInitial(name)}
    {avatar && <img src={avatar} alt="" onError={(e) => e.currentTarget.remove()} />}
  </span>
);

// 始まり方で選んだ関係・立場を、この会話の「ふたりの関係」の最初の値にする。
// 失敗しても会話は始まっていて、メニューから入れ直せるので、始まりは止めない。
const rememberStartRelation = (
  characterId: string,
  conversationId: string | null,
  relation: string,
) => {
  if (!conversationId || !relation) return;
  void saveConversationMeta(characterId, conversationId, { relation }).catch(() => undefined);
};

const TalkBack = ({ slot }: { slot?: React.ReactNode }) =>
  slot ?? (
    <a href="/" aria-label="戻る">
      <TalkIcon name="back" />
    </a>
  );

const TalkPortrait = ({ src }: { src?: string | null }) => (
  <div className="v2-talk-portrait" aria-hidden="true">
    {src && <img src={src} alt="" />}
  </div>
);

// i2i の依頼欄は、送信・画像生成・受付のどれか進行中なら押させない。
const i2iLocked = (busy: boolean, imageBusy: boolean, pending: PendingTurn | null): boolean =>
  busy || imageBusy || pending !== null;

// 失敗の状態では空の「作成中」吹き出しは出さん（返事は来てへん）。
// 途中で止まった時は、届いた分を見せるだけの吹き出しを足す。保存されていないので
// 画面の state（bubbles）へは入れず、再試行・取り下げの土台を汚さん。
const bubblesForPhase = (
  bubbles: ChatBubble[],
  phase: TurnPhase,
  cutOffText: string,
): ChatBubble[] => {
  if (!isFailurePhase(phase)) return bubbles;
  const shown = bubbles.filter((bubble) => !(bubble.pending && bubble.role === "assistant"));
  return phase === "cut_off" && cutOffText
    ? [...shown, { role: "assistant", text: cutOffText, pending: true }]
    : shown;
};

const joinChunks = (chunks: Map<number, string>): string =>
  [...chunks.entries()]
    .sort(([a], [b]) => a - b)
    .map(([, value]) => value)
    .join("");

// いまの返事が画面に出たか。小出しの返事は複数の泡に分かれるので、
// 直近の利用者の文より後ろにある返事を全部見る。
// 心の声を隠している時は、心の声だけでは届いた扱いにしない。
export const hasVisibleCurrentReply = (visibleBubbles: ChatBubble[], showInner = true): boolean => {
  for (let index = visibleBubbles.length - 1; index >= 0; index -= 1) {
    const bubble = visibleBubbles[index];
    if (bubble.role === "user") break;
    if (bubble.role !== "assistant" || bubble.pending) continue;
    const visible = messageLayers(bubble.text, true).some(
      (layer) => (showInner || layer.kind !== "inner") && layer.text.trim() !== "",
    );
    if (visible) return true;
  }
  return false;
};

// 返事の候補の入切は端末へ残す（トレイの「この会話」カードの行）。
// 保存を読めん・書けん時は「入」のまま進める。
const readSuggestOn = (characterId: string): boolean => {
  try {
    return localStorage.getItem(`v2-suggest:${characterId}`) !== "0";
  } catch {
    return true;
  }
};
const writeSuggestOn = (characterId: string, on: boolean): void => {
  try {
    localStorage.setItem(`v2-suggest:${characterId}`, on ? "1" : "0");
  } catch {
    // 保存できん時は画面を閉じるまでの入切に留まる。
  }
};

// 心の声の表示の入切も端末へ残す。全キャラ共通の設定なのでキーはキャラを含めん。
// 保存を読めん・書けん時は「表示」のまま進める。
const INNER_KEY = "v2-inner-voice";
const readShowInner = (): boolean => {
  try {
    return localStorage.getItem(INNER_KEY) !== "0";
  } catch {
    return true;
  }
};
const writeShowInner = (on: boolean): void => {
  try {
    localStorage.setItem(INNER_KEY, on ? "1" : "0");
  } catch {
    // 保存できん時は画面を閉じるまでの入切に留まる。
  }
};

const ShowWhen = ({ when, children }: { when: boolean; children: React.ReactNode }) =>
  when ? <>{children}</> : null;

const TurnWaitingSlot = ({
  phase,
  currentReplyVisible,
  opening,
}: {
  phase: TurnPhase;
  currentReplyVisible: boolean;
  opening: boolean;
}) => {
  if (!isCreationNoticePhase(phase) || currentReplyVisible) return null;
  const label = !opening
    ? undefined
    : phase === "slow"
      ? "少し時間がかかっています"
      : "はじまりを書いています";
  const name =
    opening && phase === "slow" ? "はじまりを書いています。少し時間がかかっています" : undefined;
  return <ChatWaiting phase={phase} label={label} name={name} />;
};

// ヘッダーの通話ボタン。使えない端末でも出し、押した先で「ここでは通話を使えません」と伝える（板 Call）。
const CallButton = ({ onOpen }: { onOpen?: () => void }) =>
  onOpen ? (
    <button type="button" aria-label="通話" onClick={onOpen}>
      <TalkIcon name="phone" />
    </button>
  ) : null;

// 全画面の通話。開閉は URL の側が持ち、閉じ方を渡された時だけ重ねる。
const CallLayer = ({
  open,
  onClose,
  ...props
}: Omit<CallScreenProps, "onClose"> & { open?: boolean; onClose?: () => void }) =>
  open && onClose ? <CallScreen {...props} onClose={onClose} /> : null;

const ChatViewInner = ({
  backSlot,
  characterId,
  characterName,
  characterAvatar,
  characterGreeting,
  characterTags,
  initialConversationId,
  newConversationKey,
  storyId,
  onRestart,
  handedness = "right",
  replyStyle,
  callOpen,
  onCallOpen,
  onCallClose,
}: ChatViewProps & { replyStyle: ReplyStyle }) => {
  const [bubbles, setBubbles] = useState<ChatBubble[]>([]);
  // 「初回のひとこと」は会話が空の時だけ差し出す。一度出したらこの画面を閉じるまで残す
  //（最初の返信が来ても消えんほうが、会話が誰の言葉で始まったか分かる）。
  const [greeting, setGreeting] = useState<string | null>(characterGreeting?.trim() || null);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [imageBusy, setImageBusy] = useState(false);
  const [imageParamFields, setImageParamFields] = useState<ImageParamFields>(EMPTY_IMAGE_PARAMS);
  // i2i 表情変更（RIT-184）: 編集中の参照元メッセージ id と依頼文。
  const [i2iTarget, setI2iTarget] = useState<string | null>(null);
  const [referenceImage, setReferenceImage] = useState<ReferenceImageValue | null>(null);
  const [referenceInstruction, setReferenceInstruction] = useState("");
  const referenceNow = useRef<ReferenceImageValue | null>(null);
  const chooseReference = (next: ReferenceImageValue | null) => {
    referenceNow.current = next;
    setReferenceImage(next);
  };
  const [i2iInstruction, setI2iInstruction] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingTurn | null>(null);
  // RIT-65: 送信状態。出口の表はこの状態から描く。
  const [phase, setPhaseState] = useState<TurnPhase>("idle");
  // 通話は送信を待ち終えた直後に、失敗の段で終わったかを見る。state はまだ描き直し前なので、
  // 書いた値をその場で ref にも残す。関数で渡す更新も ref の値から計算して同じ順を保つ。
  const phaseRef = useRef<TurnPhase>("idle");
  const setPhase = useCallback((next: SetStateAction<TurnPhase>) => {
    const value = typeof next === "function" ? next(phaseRef.current) : next;
    phaseRef.current = value;
    setPhaseState(value);
  }, []);
  // 「ここで止めました」の行は、止めた返事が直近のままの間だけ出す（次の送信・再生成・
  // 枝の切り替え・巻き戻し・画像で消える）。
  const [stoppedNotice, setStoppedNotice] = useState<StoppedNotice>(null);
  // 始まり方を選ぶシート（板 Start）。新しい会話の鍵で開いた時だけ立つ。
  const [startOpen, setStartOpen] = useState(false);
  // 1 日の上限（429）の時だけ、部品 B の副の文をサーバの文へ差し替える。
  const [dailyLimitMessage, setDailyLimitMessage] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);
  // 返事が途中で止まった時に、そこまで届いていた文。
  const [cutOffText, setCutOffText] = useState("");
  const [revealActive, setRevealActive] = useState(false);
  const [withdrawing, setWithdrawing] = useState(false);
  // RIT-202: 「ここから戻る」で眠らせた末尾を「進む」で起こせるよう、戻したターンを覚える。
  const [rewoundFrom, setRewoundFrom] = useState<number | null>(null);
  // 枝操作で同じ位置の返事が差し替わっても変わるよう、履歴の読み直しの度に進める番号。
  // 候補チップは返事の並び番号と合わせて使い、枝替わりでも取り直し・閉じた印の解除が効く。
  const [historyNonce, setHistoryNonce] = useState(0);
  const regeneration = useRegenerate(characterId, (message) => setError(message));
  // 開き直した会話の読み込み（板 TalkFirst 6〜9）。loadAttempt を進めると読み直す。
  const [loadPhase, setLoadPhase] = useState<TalkLoadPhase>(() =>
    initialLoadPhase(initialConversationId),
  );
  const [loadAttempt, setLoadAttempt] = useState(0);
  // 伏線の解放は返事の保存時にだけ起こる。候補チップの版とは別に読み直す。
  const [foreshadowReload, setForeshadowReload] = useState(0);
  // トレイ側の雰囲気シートで変えた時に場面帯へ読み直しを伝える合図。
  const [sceneReload, setSceneReload] = useState(0);
  const conversationId = useRef<string | null>(null);
  // ref は描画の合図にならないので、トレイへ出す分だけ state へ映す。
  const [visibleConversationId, setVisibleConversationId] = useState<string | null>(null);
  const voice = useChatVoice({
    characterId,
    conversationKey: visibleConversationId,
    callOpen: callOpen === true,
  });
  const { autoplayChunk } = voice;
  const nextTurn = useRef(1);
  const controller = useRef<AbortController | null>(null);
  // 最後の失敗の形（「もう一度」の中身を決める）。
  const lastFailure = useRef<LastFailure>(null);
  // 届いた塊の seq（止めるの shownSeq に使う）と、画面に出た数。
  const chunkSeqs = useRef<number[]>([]);
  const shownCount = useRef(0);
  // done の後に保留を片付けるので、小出しの途中の「止める」用に受付を覚えておく。
  const activeTurn = useRef<PendingTurn | null>(null);
  const revealTexts = useRef<string[] | null>(null);
  const revealCancel = useRef<(() => void) | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const chatLogRef = useRef<ChatMessageLogHandle>(null);
  // 通話（RIT-213）の読み上げのハンドル。会話画面の声は鳴らし手が持つ。
  const playbackRef = useRef<VoicePlayback | null>(null);
  const bubblesRef = useRef<ChatBubble[]>([]);
  const [hasOlderHistory, setHasOlderHistory] = useState(false);
  const [loadingOlderHistory, setLoadingOlderHistory] = useState(false);
  const loadingOlderHistoryRef = useRef(false);
  // 返事と発言の操作の失敗は、何ができなかったかを会話の中の札に残す。
  const talkFailure = useTalkFailure();
  const nextBeforeTurnRef = useRef<number | null>(null);
  // 履歴全体の読み直しごとに進める。遅れて届いた古いページが、新しいページ状態を
  // 上書きするのを防ぐ。
  const historyPageGeneration = useRef(0);

  const applyLatestHistory = useCallback((history: LoadedChatHistory) => {
    historyPageGeneration.current += 1;
    nextTurn.current = history.nextTurn;
    bubblesRef.current = history.bubbles;
    setBubbles(history.bubbles);
    setHasOlderHistory(history.hasMore);
    nextBeforeTurnRef.current = history.nextBeforeTurn;
    setRewoundFrom(history.rewoundFrom);
  }, []);

  const loadVisibleHistory = useCallback(
    async (targetConversationId: string, signal: AbortSignal) => {
      const firstTurn = bubblesRef.current.find((bubble) => bubble.turn !== undefined)?.turn;
      const history = await loadChatHistory(
        characterId,
        targetConversationId,
        signal,
        firstTurn === undefined ? undefined : { fromTurn: firstTurn },
      );
      applyLatestHistory(history);
    },
    [applyLatestHistory, characterId],
  );

  // 通話の読み上げ（RIT-213）。会話画面の声は鳴らし手（useChatVoice）が持つ。
  const stopVoice = useCallback(() => {
    playbackRef.current?.stop();
    playbackRef.current = null;
  }, []);

  // 通話の口（use-voice-call の playVoice）は鍵も渡すが、通話は 1 つずつ鳴らすので使わない。
  const playVoice = (_key: string, text: string, onDone?: (result: VoiceResult) => void) => {
    playbackRef.current?.stop();
    playbackRef.current = playVoiceText(characterId, text, (result) => {
      playbackRef.current = null;
      onDone?.(result);
    });
  };

  const latestAssistant = () => [...bubblesRef.current].reverse().find(isPlayableAssistant);

  const online = useChatOnline();

  // 小出しの断片には行の番号が無いので、出し切ったら保存済みの行へ差し替える。
  // 差し替えないと、読み直すまで「再生成」も「…」も声のボタンも出ない。
  // 保存済みの返事を読めていない時は、出した断片をそのまま残す。
  const showSavedRows = useCallback((turn: number) => {
    const saved = bubblesRef.current.some(
      (bubble) => bubble.role === "assistant" && bubble.turn === turn && bubble.id,
    );
    if (saved) setBubbles(bubblesRef.current);
  }, []);

  // 失敗の状態へ移す時の共通処理。画面に残す情報だけここで揃える。
  const enterPhase = useCallback(
    (next: TurnPhase, failure: LastFailure) => {
      lastFailure.current = failure;
      setPhase(next);
    },
    [setPhase],
  );

  // 送信文を入力欄へ戻し、保留・吹き出し・枠を消す（板 TalkError 6）。
  // 打ちかけの文が在る時は「送信文・半角空白・打ちかけの文」の順につなぐ（FR-3）。
  const restoreSentText = useCallback(
    (turn: PendingTurn, bubbles: ChatBubble[], keepText = false) => {
      // 入力へ戻したら書き直せる形にする。下の帯を出すため読み込みの札は畳む。
      setLoadPhase("idle");
      clearPendingTurn(turn.characterId, turn);
      setPending(null);
      setBubbles(bubbles);
      // 受け付けられた用意のはじまりは利用者が打った物ではないので、入力欄へは入れない。
      // 「自分で決める」は選んだ立場を畳んだだけで利用者の入力なので、届いたあとでも戻す。
      // ただし途中で止まった返事の「書き直す」は、用意のはじまりでも文を戻す。
      if (
        keepText ||
        turn.opening === undefined ||
        turn.opening.custom === true ||
        turn.accepted !== true
      ) {
        setInput((previous) => (previous.trim() ? `${turn.text} ${previous}` : turn.text));
      }
      setPhase("idle");
      setDailyLimitMessage(null);
    },
    [setPhase],
  );

  const consume = useCallback(
    async (
      turn: PendingTurn,
      signal: AbortSignal,
      options: { attach?: boolean; retry?: boolean } = {},
    ) => {
      // done のあとの仕上げ: 保留を片付け、履歴を読み直し、塊は予定時刻で順に出す（RIT-69）。
      const finishDone = async (
        chunks: Map<number, string>,
        sendAt: number[] | undefined,
        baseAt: number,
      ) => {
        // サーバーが完了を確かめた時点で保留を片付ける。履歴の読み直しで失敗しても、
        // 保存済みの送信を「入力に戻す」で戻して二重に送らせんため。
        clearPendingTurn(turn.characterId, turn);
        setPending(null);
        if (turn.opening) {
          rememberStartRelation(turn.characterId, turn.conversationId, turn.opening.relation);
        }
        const texts = [...chunks.entries()].sort(([a], [b]) => a - b).map(([, value]) => value);
        const reveal = texts.length > 0;
        if (!reveal) dropPendingAssistant(setBubbles);
        nextTurn.current = turn.baseTurn + 1;
        // 伏線の解放は done で保存が済む。履歴の読み直しが失敗しても、トレイの一覧だけは読み直す。
        setForeshadowReload((count) => count + 1);
        const history = await loadChatHistory(turn.characterId, turn.conversationId, signal, {
          fromTurn: turn.baseTurn,
        }).catch(() => null);
        if (signal.aborted) return;
        if (history === null) {
          // done は確かめ済み。読み直しだけ失敗した時は失敗の枠へ戻さず、
          // 届いた塊は出したまま、読み直しの失敗だけを知らせる（保留は片付け済み）。
          if (reveal) {
            revealTexts.current = texts;
            setRevealActive(true);
            startScheduledReveal(revealCancel, setBubbles, texts, sendAt, baseAt, (index, more) => {
              shownCount.current = index + 1;
              autoplayChunk(turn, index, texts[index]);
              if (!more) {
                revealTexts.current = null;
                activeTurn.current = null;
                setRevealActive(false);
                setPhase("idle");
              }
            });
          } else {
            activeTurn.current = null;
            setPhase("idle");
          }
          setError("返事の保存を確かめられませんでした。会話を読み直してください。");
          return;
        }
        nextTurn.current = history.nextTurn;
        // 小出し中の画面 state は turn/id の無い断片だけを持つ。保存済みの履歴は
        // bubblesRef を正にしてつなぎ、表示だけは小出しの予定へ任せる。
        // 通話は送信を待ち終えた直後に最新の返事を読むので、ref は更新関数の外で先に揃える。
        const mergedHistory = replaceTailBubbles(
          bubblesRef.current,
          history.bubbles,
          turn.baseTurn,
        );
        bubblesRef.current = mergedHistory;
        setBubbles((previous) => (reveal ? previous : mergedHistory));
        if (!reveal) {
          // 再接続で完了だけ届いた返事も、この画面で送った発言への返事なら鳴らす。
          // このターンの返事に限る。返事が無いターンで前の返事を鳴らさないため。
          const latest = [...mergedHistory]
            .reverse()
            .find((bubble) => isPlayableAssistant(bubble) && (bubble.turn ?? -1) >= turn.baseTurn);
          if (latest) autoplayChunk(turn, 0, latest.text);
          revealTexts.current = null;
          activeTurn.current = null;
          setRevealActive(false);
          setPhase("idle");
          return;
        }
        revealTexts.current = texts;
        setRevealActive(true);
        startScheduledReveal(revealCancel, setBubbles, texts, sendAt, baseAt, (index, more) => {
          shownCount.current = index + 1;
          autoplayChunk(turn, index, texts[index]);
          if (!more) {
            revealTexts.current = null;
            activeTurn.current = null;
            setRevealActive(false);
            showSavedRows(turn.baseTurn);
            setPhase("idle");
          }
        });
      };

      // 別の画面から止められた時の仕上げ。保存結果は履歴の読み直しで確かめて通常へ戻す。
      const finishStopped = async () => {
        clearPendingTurn(turn.characterId, turn);
        setPending(null);
        activeTurn.current = null;
        setRevealActive(false);
        const stopped = await loadChatHistory(turn.characterId, turn.conversationId, signal, {
          fromTurn: turn.baseTurn,
        }).catch(() => null);
        if (stopped !== null) {
          nextTurn.current = stopped.nextTurn;
          setBubbles(() => {
            const mergedHistory = replaceTailBubbles(
              bubblesRef.current,
              stopped.bubbles,
              turn.baseTurn,
            );
            bubblesRef.current = mergedHistory;
            return mergedHistory;
          });
        }
        setPhase("idle");
      };

      // 出来事が流れ始めたら受付は確実に在る。開き直しの自動再接続に使う印を書く。
      const markAccepted = () => {
        // 受け付けられた発言があると、戻す前の会話へはもう進めない。
        setRewoundFrom(null);
        if (turn.accepted === true) return;
        turn.accepted = true;
        // 別のタブが同じ会話へ入れ直した保留を消さんよう、枠が空か自分の受付の時だけ書き戻す。
        const stored = readChatSession(turn.characterId, turn.conversationId).pending;
        if (stored === null || stored.requestId === turn.requestId) {
          writePendingTurn(turn.characterId, turn.conversationId, turn);
        }
        setPending((previous) => (previous?.requestId === turn.requestId ? { ...turn } : previous));
      };

      // 部屋の失敗の出来事は流れの終わりを意味する（配信は error の後に閉じる）。
      // 再試行が効く・効かんは code で分け、効かん物は「入力に戻す」の枠へ。
      const failurePhaseFor = (event: Extract<ChatSseEvent, { type: "error" }>, chunks: number) =>
        event.code !== undefined && REJECT_FAILURE_CODES.has(event.code)
          ? ("rejected" as const)
          : chunks > 0
            ? ("cut_off" as const)
            : ("no_reply" as const);

      // 確定的に終わった出来事の仕上げ。"exit" を返したら追いかけを終わる。
      const applyTerminalEvent = async (
        chunks: Map<number, string>,
        event: ChatSseEvent,
      ): Promise<"exit" | { done: true; sendAt?: number[]; baseAt: number } | null> => {
        if (event.type === "done")
          return { done: true, sendAt: event.sendAt, baseAt: revealBaseAt(event) };
        if (event.type === "stopped") {
          await finishStopped();
          return "exit";
        }
        if (event.type === "error") {
          lastFailure.current = "event";
          setCutOffText(joinChunks(chunks));
          setPhase(failurePhaseFor(event, chunks.size));
          return "exit";
        }
        return null;
      };

      // 出来事 1 件の処理。"exit" を返したら追いかけを終わる。
      const applyTurnEvent = async (
        chunks: Map<number, string>,
        event: ChatSseEvent,
      ): Promise<"exit" | { done: true; sendAt?: number[]; baseAt: number } | null> => {
        markAccepted();
        // はじまりは受け付けられた所でシートを閉じ、待ちと失敗はトークの側で見せる。
        if (turn.opening) setStartOpen(false);
        // 部屋が次の試行を始めたら、前の試行で出ていた塊の控えを捨て直す（S-13b）。
        // 受付が確実に部屋へ届き生成が動き出した印なので、送信待ちは「書いています」へ進む。
        if (event.type === "attempt") {
          chunks.clear();
          shownCount.current = 0;
          setPhase((previous) =>
            previous === "sending" || previous === "resending" ? "writing" : previous,
          );
          return null;
        }
        if (event.type === "chunk") {
          chunks.set(event.seq, event.text);
          chunkSeqs.current = [...chunks.keys()].sort((a, b) => a - b);
          setPhase("arriving");
          return null;
        }
        if (event.type === "token" || event.type === "turn-meta") {
          setPhase((previous) =>
            previous === "sending" || previous === "resending" ? "writing" : previous,
          );
          return null;
        }
        return applyTerminalEvent(chunks, event);
      };

      // follow の例外を失敗の状態へ写す。
      const applyConsumeError = (cause: unknown) => {
        if (cause instanceof ChatDailyLimitError) {
          setDailyLimitMessage(cause.message);
          enterPhase("rejected", "event");
          return;
        }
        if (cause instanceof ChatRequestRejectedError) {
          enterPhase("rejected", "event");
          return;
        }
        if (cause instanceof ChatRoomBusyError) {
          // 別の受付が走っとる。この送信は受理されてへんので、文を入力へ戻して静かに戻す。
          clearPendingTurn(turn.characterId, turn);
          setPending(null);
          setBubbles((previous) => withoutPending(previous, turn));
          setInput((previous) => (previous.trim() ? `${turn.text} ${previous}` : turn.text));
          setPhase("idle");
          return;
        }
        // つながらなかった（POST が届かん・開き直しの GET が切れた）は「送れなかった」へ。
        enterPhase("send_failed", "connect");
      };

      // 終わりの印が来ないまま追いかけを終える時。塊が届いていれば「途中で止まった」。
      const enterUnfinished = (chunks: Map<number, string>) => {
        setCutOffText(joinChunks(chunks));
        enterPhase(chunks.size > 0 ? "cut_off" : "no_reply", "connect");
      };

      // 出来事の流れを最後まで追いかける。"done" を確かめたら仕上げへ。
      const followLoop = async (chunks: Map<number, string>) => {
        let sendAt: number[] | undefined;
        let baseAt = Date.now();
        let done = false;
        // 待ちが長引いている印。繋ぎ直し・長い生成のどちらでも「少し時間がかかっています」へ。
        const slowTimer = setTimeout(() => {
          setPhase((previous) => (isWaitingPhase(previous) ? "slow" : previous));
        }, WAIT_SLOW_MS);
        try {
          for await (const item of followTurn(turn, {
            attach: options.attach ?? turn.accepted === true,
            retry: options.retry === true,
            signal,
          })) {
            if (item.type === "gave_up") {
              enterUnfinished(chunks);
              return;
            }
            if (item.type === "reconnecting") {
              setPhase((previous) => (isWaitingPhase(previous) ? "slow" : previous));
              continue;
            }
            if (item.type !== "event") continue;
            const action = await applyTurnEvent(chunks, item.event);
            if (action === "exit") return;
            if (action !== null) {
              done = true;
              sendAt = action.sendAt;
              baseAt = action.baseAt;
            }
          }
        } finally {
          clearTimeout(slowTimer);
        }
        if (signal.aborted) return;
        if (!done) {
          enterUnfinished(chunks);
          return;
        }
        await finishDone(chunks, sendAt, baseAt);
      };

      if (signal.aborted) return;
      setBusy(true);
      setError(null);
      setDailyLimitMessage(null);
      lastFailure.current = null;
      activeTurn.current = turn;
      chunkSeqs.current = [];
      shownCount.current = 0;
      const chunks = new Map<number, string>();
      try {
        await followLoop(chunks);
      } catch (cause) {
        if (signal.aborted) return;
        applyConsumeError(cause);
      } finally {
        if (!signal.aborted) setBusy(false);
      }
    },
    // 補助はこの関数の中で作るので、依存は安定な物（enterPhase・setPhase・autoplayChunk）だけ。
    [autoplayChunk, enterPhase, setPhase, showSavedRows],
  );

  // 開き直した保留の続け方を、部屋の受付の調べで決める。
  // accepted の印が在る（=受付が確実に在った）時はそのままつなぎ直す。印が無い時は
  // 受付の有無を確かめて、無ければ「送れなかった」の枠からやり直す。
  const resumeSavedPending = useCallback(
    async (turn: PendingTurn, abort: AbortController) => {
      setPhase("sending");
      if (turn.accepted === true) {
        await consume(turn, abort.signal, { attach: true });
        return;
      }
      const state = await readChatTurnState(
        characterId,
        turn.conversationId,
        abort.signal,
        turn.requestId,
      ).catch(() => null);
      if (abort.signal.aborted) return;
      const action = resumeActionFor(state?.request ?? null);
      if (action === "attach") {
        await consume(turn, abort.signal, { attach: true });
        return;
      }
      if (action === "stopped") {
        // 以前に止めた受付。文を入力へ戻して終わる。
        restoreSentText(turn, withoutPending(bubblesRef.current, turn));
        setBusy(false);
        return;
      }
      // request が無い・調べが読めん時は、受付が届かんかった扱いで「送れなかった」へ。
      enterPhase(action, action === "send_failed" ? "connect" : "event");
      setBusy(false);
    },
    [characterId, consume, enterPhase, restoreSentText, setPhase],
  );

  // RIT-204: メッセージへの印（ブックマーク・いいね）。履歴読み込みのたび会話の印も追従する。
  const {
    marks,
    reload: reloadMarks,
    toggle: toggleMessageMark,
  } = useMessageMarks(characterId, conversationId);

  // RIT-202: 枝操作（張替・再生成・書き直し・戻る/進む）の後は履歴を1本読み直すだけ。
  const reloadHistory = useCallback(async () => {
    const targetConversationId = conversationId.current;
    if (!targetConversationId) return;
    await loadVisibleHistory(targetConversationId, new AbortController().signal);
    // 枝で表示位置が変わると伏線の解放状態も変わる。トレイが古いボタンを出したままにしない。
    setForeshadowReload((count) => count + 1);
    // 返事が入れ替わったので、止めた印は役目を終える。
    setStoppedNotice(null);
    // 同じ位置の返事が差し替わっても候補チップへ「進んだ」ことを伝える。
    setHistoryNonce((count) => count + 1);
    void reloadMarks();
  }, [loadVisibleHistory, reloadMarks]);

  const loadOlderHistoryPage = useCallback(async (): Promise<boolean> => {
    const targetConversationId = conversationId.current;
    const beforeTurn = nextBeforeTurnRef.current;
    if (!targetConversationId || beforeTurn === null || loadingOlderHistoryRef.current) {
      return false;
    }
    const pageGeneration = historyPageGeneration.current;
    loadingOlderHistoryRef.current = true;
    setLoadingOlderHistory(true);
    try {
      const older = await loadChatHistory(
        characterId,
        targetConversationId,
        new AbortController().signal,
        { beforeTurn },
      );
      if (
        conversationId.current !== targetConversationId ||
        historyPageGeneration.current !== pageGeneration
      ) {
        return false;
      }
      // 正規の履歴は描画を待たず先に進める。しおりや画像への移動が同じ待ちの中で
      // 次ページへ進めるようにするため。画面側は表示中の仮バブルも残して合成する。
      bubblesRef.current = prependOlderBubbles(bubblesRef.current, older.bubbles);
      setBubbles((previous) => prependOlderBubbles(previous, older.bubbles));
      nextBeforeTurnRef.current = older.nextBeforeTurn;
      setHasOlderHistory(older.hasMore);
      return true;
    } catch (cause) {
      setError(failureMessage(cause));
      return false;
    } finally {
      loadingOlderHistoryRef.current = false;
      setLoadingOlderHistory(false);
    }
  }, [characterId]);

  const loadOlderHistory = useCallback(async () => {
    await loadOlderHistoryPage();
  }, [loadOlderHistoryPage]);

  const ensureTurnLoaded = useCallback(
    async (targetTurn: number): Promise<boolean> => {
      const hasTurn = () => bubblesRef.current.some((bubble) => bubble.turn === targetTurn);
      while (!hasTurn() && nextBeforeTurnRef.current !== null) {
        const loaded = await loadOlderHistoryPage();
        if (!loaded) break;
      }
      return hasTurn();
    },
    [loadOlderHistoryPage],
  );

  // 台詞の在る返事だけ「声で聞く」を出す（台詞が無ければ鳴らす物が無い）。
  const listenFor = (bubble: ChatBubble, targetConversationId: string) => {
    const replyKey = bubbleReplyKey(targetConversationId, bubble);
    if (!isPlayableAssistant(bubble) || replyKey === null || !hasSpokenLine(bubble.text)) {
      return undefined;
    }
    return () => voice.listen(replyKey, bubble.text);
  };

  const reloadAfterAction = async () => {
    // 作り直し・戻すで返事が差し替わるので、鳴っている声は止める。
    voice.stop();
    try {
      await reloadHistory();
    } catch (cause) {
      setError(failureMessage(cause));
    }
  };

  const { regenerateReply, activateReply, rewindFrom, toggleMessage, rewrite } = useTalkAction({
    characterId,
    conversationId,
    bubbles: bubblesRef,
    failure: talkFailure,
    reload: reloadAfterAction,
    regenerate: regeneration.regenerate,
    stopVoice: voice.stop,
    toggleMark: toggleMessageMark,
    onRewound: setRewoundFrom,
  });

  // 欄を閉じたら、作り直しの返事が見えるように追従へ戻す。
  const rewriting = rewrite.edit !== null;
  const wasRewriting = useRef(false);
  useEffect(() => {
    if (wasRewriting.current && !rewriting) chatLogRef.current?.resumeFollowLatest();
    wasRewriting.current = rewriting;
  }, [rewriting]);

  const reportCopyFailure = (retry: () => void) => talkFailure.report("copy", retry);

  // 吹き出しの操作は永続行（id/turn あり・送信完了済み）にだけ出す。
  const bubbleControls = (bubble: ChatBubble, latestAssistant: boolean, speaking: boolean) => {
    const targetConversationId = conversationId.current;
    const { id, turn, role } = bubble;
    if (id === undefined || turn === undefined || bubble.pending || !targetConversationId)
      return { row: null, trailing: null };
    const { inRow, muted } = replyActionState(
      latestAssistant,
      pending,
      id === stoppedNotice?.replyId,
    );
    const locked = isTurnLocked(busy, pending, regeneration.running);
    const own = ownActions(role === "user" && !locked, {
      onRewrite: () => {
        // 末尾への追従を止めないと、開いた欄がすぐ画面の外へ送られる。
        chatLogRef.current?.suspendFollowLatest();
        rewrite.start(turn, bubble.text);
      },
      onRewind: () => void rewindFrom(turn),
    });
    const listen = (
      <ListenButton
        onStop={whenTrue(speaking, voice.stop)}
        onListen={muted ? undefined : listenFor(bubble, targetConversationId)}
      />
    );
    const actions = (
      <MessageActions
        inRow={inRow}
        messageId={id}
        role={role}
        text={outwardText(bubble)}
        marks={marks}
        onToggle={(kind, value, onFailed) => toggleMessage(id, kind, value, onFailed)}
        onCopyFailed={reportCopyFailure}
        {...own}
      />
    );
    const branch = inRow && role === "assistant" && (
      <BranchControls
        characterId={characterId}
        conversationId={targetConversationId}
        turn={turn}
        busy={locked}
        version={historyNonce}
        include={rewrite.replyFilter(turn)}
        onActivate={(messageId) => void activateReply(messageId)}
        onRegenerate={() => void regenerateReply(turn)}
      />
    );
    return placeControls(bubble, { listen, actions, branch });
  };

  const restoreRewound = async () => {
    if (rewoundFrom === null || !conversationId.current) return;
    talkFailure.clear("restore");
    setBusy(true);
    try {
      await runBranchAction(characterId, conversationId.current, {
        action: "restore",
        fromTurn: rewoundFrom,
      });
      setRewoundFrom(null);
      await reloadAfterAction();
    } catch {
      talkFailure.report("restore", () => void restoreRewound());
    } finally {
      setBusy(false);
    }
  };

  // 「入力に戻す」（部品 C・失敗の枠のどちらからもここへ）。受付の取り下げは部屋へ送り、
  // 作成中で断られた時は入力に戻さずその受付へつなぎ直す（FR-4）。
  const withdrawPending = () => {
    // resending の間も部品 C から呼べるように、follow の busy とは別の印で守る。
    if (!pending || withdrawing) return;
    const turn = pending;
    const cutOff = phase === "cut_off";
    setWithdrawing(true);
    setError(null);
    controller.current?.abort();
    const abort = new AbortController();
    controller.current = abort;

    // 取り下げの応答の画面移し。「保存済み」の時は入力に戻さず返事を出す（FR-4）。
    const finishWithdraw = (result: {
      bubbles: ChatBubble[];
      nextTurn: number;
      storedTurn: StoredTurn | null;
      hasMore: boolean;
      nextBeforeTurn: number | null;
    }) => {
      // 取り下げの応答はページング済みの履歴の置き換え。古いページを読んだままでも、
      // 先頭ターンをサーバへ送って同じ範囲を受け取る。
      historyPageGeneration.current += 1;
      setLoadPhase("idle");
      bubblesRef.current = result.bubbles;
      setHasOlderHistory(result.hasMore);
      nextBeforeTurnRef.current = result.nextBeforeTurn;
      if (isPendingSaved(turn, result.storedTurn)) {
        clearPendingTurn(turn.characterId, turn);
        setPending(null);
        nextTurn.current = result.nextTurn;
        setBubbles(result.bubbles);
        setPhase("idle");
        return;
      }
      restoreSentText(turn, result.bubbles, cutOff);
      nextTurn.current = result.nextTurn;
    };

    void (async () => {
      setBusy(true);
      try {
        const firstVisibleTurn = bubblesRef.current.find(
          (bubble) => bubble.turn !== undefined,
        )?.turn;
        const result = await withdrawChatTurn(
          turn.characterId,
          turn.conversationId,
          turn.requestId,
          abort.signal,
          firstVisibleTurn,
        );
        if (abort.signal.aborted) return;
        finishWithdraw(result);
      } catch (cause) {
        if (abort.signal.aborted) return;
        if (cause instanceof ChatTurnActiveError) {
          // まだ作成中: 戻すと返事が後から保存されて二重になる。待ちの表示に戻ってつなぎ直す。
          setPhase("writing");
          void consume(turn, abort.signal, { attach: true });
          return;
        }
        if (cause instanceof ChatRequestRejectedError) {
          // 会話もキャラも読めんので、保存されたかは確かめようがない。手元の情報だけで戻す。
          restoreSentText(turn, withoutPending(bubblesRef.current, turn), cutOff);
          return;
        }
        // 失敗の枠と保留は残して出口を保つ。黙ると押しても何も起きないように見える。
        setError("入力を戻せませんでした。再試行してください。");
      } finally {
        setWithdrawing(false);
        if (!abort.signal.aborted) setBusy(false);
      }
    })();
  };

  // 「もう一度」。失敗の形で中身を変える（FR-2）:
  // - send_failed・つなぎ直し系の no_reply: 同じ受付番号で POST を送り直す。
  // - 失敗の出来事を受けた no_reply・cut_off: 同じ受付番号で retry: true の作り直し。
  // - offline: 入力欄の文で送信をやり直す（オフラインのままなら変わらん）。
  // 通話の「もう一度」は終わりを待つので、送り直しの終わりと、送り直したかを返す。
  const retryTurn = async (): Promise<boolean> => {
    if (phase === "offline") {
      return (await sendText(input.trim())) === "sent";
    }
    if (!pending || busy) return false;
    const turn = pending;
    controller.current?.abort();
    const abort = new AbortController();
    controller.current = abort;
    const regenerate =
      lastFailure.current === "event" && (phase === "no_reply" || phase === "cut_off");
    setPhase("resending");
    await consume(turn, abort.signal, { attach: false, retry: regenerate });
    return true;
  };

  // 小出しの残りを直ちに全部出す。次の送信を足す前にも使い、前の返信の残りが新しい発言の
  // 後ろへ混ざったり、「…」の枠が取り残されたりせんようにする。出す物が無ければ false。
  const flushRevealRest = () => {
    const texts = revealTexts.current;
    if (texts === null) return false;
    revealCancel.current?.();
    revealCancel.current = null;
    revealTexts.current = null;
    activeTurn.current = null;
    setRevealActive(false);
    // setBubbles の更新は遅れて走る。中で shownCount.current を読むと、後続の
    // 代入（texts.length）が先に見えて残りの塊が全部落ちるので、ここで確定させる。
    const shown = shownCount.current;
    setBubbles((previous) => {
      let next = previous;
      for (let index = shown; index < texts.length; index += 1) {
        next = revealChunk(next, texts[index], index + 1 < texts.length);
      }
      return next;
    });
    shownCount.current = texts.length;
    return true;
  };

  // 「全部表示」で一度に出した塊も、出た時に鳴らす（小出しの予定を待たずに出ただけなので）。
  const showAllReveal = () => {
    const turn = activeTurn.current;
    const texts = revealTexts.current;
    const shown = shownCount.current;
    if (!flushRevealRest()) return;
    setPhase("idle");
    if (turn === null || texts === null) return;
    showSavedRows(turn.baseTurn);
    texts.slice(shown).forEach((text, offset) => autoplayChunk(turn, shown + offset, text));
  };

  // 「止める」（部品 D）。止めるの結果は押した時の状態で変わる（FR-9）。
  // 小出しの途中は保留が片付け済みなので、覚えておいた受付を使う。
  const stopTurn = () => {
    const turn = pending ?? activeTurn.current;
    if (!turn || stopping) return;
    const targetConversationId = conversationId.current;
    if (!targetConversationId) return;

    // 保存済み・切り詰めの時の画面移し（履歴を読み直して確かめる）。
    const finishSavedStop = async (outcome: "truncated" | "saved" | "failed") => {
      clearPendingTurn(turn.characterId, turn);
      setPending(null);
      activeTurn.current = null;
      revealTexts.current = null;
      const history = await loadChatHistory(
        turn.characterId,
        targetConversationId,
        new AbortController().signal,
        { fromTurn: turn.baseTurn },
      );
      nextTurn.current = history.nextTurn;
      setBubbles(() => {
        const mergedHistory = replaceTailBubbles(
          bubblesRef.current,
          history.bubbles,
          turn.baseTurn,
        );
        bubblesRef.current = mergedHistory;
        return mergedHistory;
      });
      rememberStoppedOpening(turn, outcome);
      if (outcome === "truncated") {
        const reply = history.bubbles.findLast(
          (bubble) => bubble.role === "assistant" && bubble.turn === turn.baseTurn,
        );
        setStoppedNotice({ replyId: reply?.id ?? null });
        setPhase("stopped");
      } else if (outcome === "saved") {
        setPhase("idle");
      } else {
        // outcome failed: 届いていた失敗の出来事のとおり（no_reply か rejected）。
        setPhase(dailyLimitMessage !== null ? "rejected" : "no_reply");
      }
    };

    // 小出しの途中で止めの POST が届かんかった時: 残りを直ちに全部出して通常へ（FR-9）。
    const flushReveal = () => {
      if (!flushRevealRest()) return;
      setPhase("idle");
      showSavedRows(turn.baseTurn);
    };

    setStopping(true);
    const abort = new AbortController();
    let halted = false;
    void (async () => {
      try {
        const shownSeq =
          shownCount.current > 0 ? (chunkSeqs.current[shownCount.current - 1] ?? null) : null;
        const result = await stopChatTurn(
          turn.characterId,
          targetConversationId,
          turn.requestId,
          shownSeq,
          abort.signal,
        );
        // 追いかけと小出しを止めてから、結果どおりの画面へ移す。
        controller.current?.abort();
        halted = true;
        revealCancel.current?.();
        revealCancel.current = null;
        if (result.outcome === "stopped") {
          // 保存される前（受付が部屋に無い 404 missing も同じ扱い）: 吹き出しを外し文を入力へ。
          restoreSentText(turn, withoutPending(bubblesRef.current, turn));
          return;
        }
        await finishSavedStop(result.outcome);
      } catch (cause) {
        // 止めるの POST が通信で失敗: 待ちの表示のまま「止める」を押せる状態に戻す（FR-9）。
        if (cause instanceof ChatConnectionError) {
          flushReveal();
          return;
        }
        setError(failureMessage(cause));
      } finally {
        // 止めるをサーバに断られた時は小出しが続くので、予定が残っている間は倒さない。
        if (revealCancel.current === null) setRevealActive(false);
        // 追いかけを打ち切ると受け取り側は busy を戻さないので、ここで戻す。
        if (halted) setBusy(false);
        setStopping(false);
      }
    })();
  };

  // オフラインの枠は、つながり直した時点で消す（自動では送らない・板 TalkError 7）。
  useEffect(() => {
    if (online && phase === "offline") setPhase("idle");
  }, [online, phase, setPhase]);

  useEffect(() => {
    const abort = new AbortController();
    controller.current = abort;
    const restore = async () => {
      const resolved = resolveInitialConversation(
        characterId,
        initialConversationId,
        newConversationKey,
      );
      if (resolved.storageError) {
        setError("この端末に保存した会話を確認できません。保存設定を確認してください。");
        return;
      }
      if (resolved.missingKey) {
        // 新しい会話は、始まり方を選ぶシートから始める（板 Start）。
        // 閉じた時は自分で書いて始める従来どおりの入口が残る。
        setStartOpen(true);
        return;
      }
      const targetConversationId = resolved.conversationId;
      const saved = readChatSession(characterId, targetConversationId);
      conversationId.current = saved.conversationId;
      setVisibleConversationId(saved.conversationId);
      setPending(saved.pending);
      if (!saved.conversationId) {
        setLoadPhase("idle");
        historyPageGeneration.current += 1;
        setHasOlderHistory(false);
        nextBeforeTurnRef.current = null;
        return;
      }
      setBusy(true);
      setError(null);
      setLoadPhase("loading");
      try {
        const history = await loadChatHistory(characterId, saved.conversationId, abort.signal);
        if (abort.signal.aborted) return;
        setLoadPhase("idle");
        nextTurn.current = history.nextTurn;
        setHasOlderHistory(history.hasMore);
        nextBeforeTurnRef.current = history.nextBeforeTurn;
        setRewoundFrom(history.rewoundFrom);
        // 確定済みの発言が残る会話へ「初回のひとこと」を足すと、あとから挨拶が混ざる。
        setGreeting((previous) => (history.bubbles.length === 0 ? previous : null));
        bubblesRef.current = history.bubbles;
        setBubbles(
          saved.pending
            ? withPending(history.bubbles, history.nextTurn, saved.pending)
            : history.bubbles,
        );
        if (saved.pending) await resumeSavedPending(saved.pending, abort);
        else {
          setBusy(false);
          setPhase("idle");
        }
        void reloadMarks();
      } catch (cause) {
        if (!abort.signal.aborted) {
          setLoadPhase(failedLoadPhase(cause));
          // 送りかけの文がある時だけ、入力へ戻す道を下に残す。
          if (saved.pending) setError("会話を再開できませんでした。再試行してください。");
          setBusy(false);
        }
      }
    };
    void restore();
    return () => {
      abort.abort();
      controller.current?.abort();
      revealCancel.current?.();
      revealCancel.current = null;
    };
  }, [
    characterId,
    consume,
    initialConversationId,
    loadAttempt,
    newConversationKey,
    reloadMarks,
    resumeSavedPending,
    setPhase,
  ]);

  // RIT-203: 候補チップからも同じ送信経路を使えるよう本文だけ受ける形に分ける。
  const sendText = async (
    text: string,
    options: { opening?: PendingTurn["opening"]; withdrawn?: boolean } = {},
  ): Promise<SendOutcome> => {
    // withdrawn: 直前の受付を取り下げた直後。state の pending はまだ前の値なので見ない。
    const regenerating = regeneration.running;
    if (isSendBlocked({ text, busy, regenerating, pending, withdrawn: options.withdrawn })) {
      return "skipped";
    }
    // 上限超えはカウンタの行（入力欄の上）が文を出しているので、ここでは止めるだけ。
    if (text.length > MAX_MESSAGE_LENGTH) return "skipped";
    // 板 TalkError 7: オフラインで送信を押した時は POST を出さん。文は入力欄に残す。
    if (!navigator.onLine) {
      setPhase("offline");
      return "offline";
    }
    setStoppedNotice(null);
    talkFailure.clearAll();
    rewrite.dropFlow();
    const turn: PendingTurn = {
      characterId,
      conversationId: conversationId.current ?? crypto.randomUUID(),
      storyId,
      requestId: crypto.randomUUID(),
      text,
      baseTurn: nextTurn.current,
      accepted: false,
      ...openingField(options.opening),
    };
    voice.beforeSend(turn);
    try {
      if (newConversationKey) {
        localStorage.setItem(
          `v2-new-chat:${characterId}:${newConversationKey}`,
          turn.conversationId,
        );
      }
      writeChatSession(characterId, {
        version: 1,
        conversationId: turn.conversationId,
        pending: turn,
      });
    } catch {
      setError("この端末に送信内容を保存できません。入力は保持されています。");
      return "skipped";
    }
    conversationId.current = turn.conversationId;
    setVisibleConversationId(turn.conversationId);
    flushRevealRest();
    setPending(turn);
    // 始まり方を送る時は、打ちかけの文を消さない。
    if (!options.opening) setInput("");
    setPhase("sending");
    setBubbles((previous) => withPending(previous, nextTurn.current, turn));
    controller.current?.abort();
    const abort = new AbortController();
    controller.current = abort;
    // HTTP 200 が返った時点で部屋の受付が確実に在る。開き直しの自動再接続に使う印。
    // 音声通話は sendText の解決を返答確定の合図に使うので、ここで consume を待ち切る（RIT-213）。
    await consume(turn, abort.signal);
    return "sent";
  };

  const openingForStart = (choice: StartChoice): PendingTurn["opening"] => ({
    relation: relationFromStart(choice),
    ...(choice.kind === "custom" ? { custom: true } : {}),
  });

  // 板 Start: 選んだ始まり方で会話を始める。場面・自分で決めるは文を畳んで初手にし、
  // ふつうに話しかける（文を組まない）はシートを閉じるだけで、自分で書いて始める。
  // 送れなかった時は false を返し、シート側が「始められなかった時」の状態に写る。
  const handleStartChoice = async (choice: StartChoice): Promise<boolean> => {
    const text = composeStartText(choice);
    if (text === null) {
      setStartOpen(false);
      return true;
    }
    // 前の始め方が送れなかった時は受付が残っているので、新しく送らず
    // トークの「もう一度」と同じ道で送り直す（二重の受付を作らない）。
    const outcome =
      pending !== null && pending.text === text
        ? (await retryTurn())
          ? "sent"
          : "skipped"
        : await sendText(text, { opening: openingForStart(choice) });
    // sendText は部屋の失敗（送れなかった・届かなかった・拒否）でも "sent" で解けるので、
    // 解けた時点の段を見る。cut_off は返事が途中まで届いた=会話は始まっているので閉じる。
    const phase = phaseRef.current;
    const startFailed =
      phase === "send_failed" ||
      phase === "no_reply" ||
      phase === "rejected" ||
      phase === "offline";
    if (outcome === "sent" && !startFailed) {
      setStartOpen(false);
      return true;
    }
    return false;
  };

  // 書けなかったはじまりを部屋から取り下げて、次の送信ができる形にする。
  // 取り下げを確かめられん時は送らない（後から両方の返事が保存されるのを防ぐ）。
  const discardOpening = async (turn: PendingTurn): Promise<boolean> => {
    let result: Awaited<ReturnType<typeof withdrawChatTurn>> | null = null;
    try {
      const firstVisibleTurn = bubblesRef.current.find((bubble) => bubble.turn !== undefined)?.turn;
      result = await withdrawChatTurn(
        turn.characterId,
        turn.conversationId,
        turn.requestId,
        new AbortController().signal,
        firstVisibleTurn,
      );
    } catch (cause) {
      // 会話がまだ無い（404）なら、保存された物も無い。
      if (!(cause instanceof ChatRequestRejectedError)) {
        setError(failureMessage(cause));
        return false;
      }
    }
    if (isPendingSaved(turn, result?.storedTurn) && result !== null) {
      // 取り下げのつもりでも返事まで保存されていた時は、新しい送信の土台を保存済みの履歴へ
      // 合わせる。消してしまうと、届いた返事が画面だけ無かったことになる
      historyPageGeneration.current += 1;
      setLoadPhase("idle");
      bubblesRef.current = result.bubbles;
      setHasOlderHistory(result.hasMore);
      nextBeforeTurnRef.current = result.nextBeforeTurn;
      nextTurn.current = result.nextTurn;
      setBubbles(result.bubbles);
      if (turn.opening) {
        rememberStartRelation(turn.characterId, turn.conversationId, turn.opening.relation);
      }
    } else {
      setBubbles((previous) => withoutPending(previous, turn));
    }
    clearPendingTurn(turn.characterId, turn);
    setPending(null);
    setPhase("idle");
    return true;
  };

  // 「先に話しかけても始められます」と、作り直せない失敗の「もう一度」。
  const replacingOpening = useRef(false);
  const replaceOpening = async (text: string) => {
    if (!pending || replacingOpening.current) return;
    const turn = pending;
    replacingOpening.current = true;
    try {
      if (!(await discardOpening(turn))) return;
    } finally {
      replacingOpening.current = false;
    }
    await sendText(text, {
      withdrawn: true,
      ...(text === turn.text ? { opening: turn.opening } : {}),
    });
  };
  const retryOpening = async () => {
    if (phase === "rejected" && pending) await replaceOpening(pending.text);
    else await retryTurn();
  };

  // RIT-213: 通話の画面へ渡す送信・読み上げの口。返事の失敗はトークと同じ段で見る。
  const callDeps = {
    sendText,
    retryReply: async (text: string): Promise<SendOutcome> => {
      // 同じ文の受付が残っていればトークの「もう一度」と同じ道で送り直す。別の文の受付だと
      // その返事を今の話への返事として読んでしまうので、送り直さず今の文を送る（受付中なら送れない）。
      if (pending !== null && pending.text === text) {
        // 送り直せなかった（前の返事を待っている）時は送れたことにしない。
        return (await retryTurn()) ? "sent" : "skipped";
      }
      return sendText(text);
    },
    replyFailed: () => isFailurePhase(phaseRef.current),
    latestAssistant,
    playVoice,
    stopVoice,
  };

  const send = async (event: React.FormEvent) => {
    event.preventDefault();
    const text = input.trim();
    if (text && text.length <= MAX_MESSAGE_LENGTH && openingFailed) await replaceOpening(text);
    else await sendText(text);
  };

  // 画像をもらった後は止めた所の続きではないので、読み直せた所で止めた印を消す。
  const reloadForImage = async (targetConversationId: string, signal: AbortSignal) => {
    await loadVisibleHistory(targetConversationId, signal);
    setStoppedNotice(null);
  };

  const requestImage = () =>
    void runImageRequest({
      characterId,
      conversationId,
      busy,
      imageBusy,
      pending,
      imageParamFields,
      ...(referenceImage
        ? { referenceImage, instruction: referenceInstruction.trim() || undefined }
        : {}),
      setError,
      setImageBusy,
      reloadHistory: reloadForImage,
      flushRevealRest: flushRevealRestForImage,
    }).then((ok) => {
      if (!ok || !referenceImage || referenceNow.current !== referenceImage) return;
      chooseReference(null);
      setReferenceInstruction("");
    });

  // 残りを出し切ったら phase も idle に戻す。戻さんと arriving のまま停止ボタンが残る。
  function flushRevealRestForImage(): boolean {
    const turn = activeTurn.current;
    const flushed = flushRevealRest();
    if (flushed) setPhase("idle");
    // 画像を待つ間も、出し切った返事は保存済みの行にしておく。
    if (flushed && turn !== null) showSavedRows(turn.baseTurn);
    return flushed;
  }

  const requestI2i = () => {
    if (!i2iTarget || !i2iInstruction.trim()) return;
    void runImageRequest({
      characterId,
      conversationId,
      busy,
      imageBusy,
      pending,
      imageParamFields,
      sourceMessageId: i2iTarget,
      instruction: i2iInstruction.trim(),
      setError,
      setImageBusy,
      reloadHistory: reloadForImage,
      flushRevealRest: flushRevealRestForImage,
    });
    setI2iTarget(null);
    setI2iInstruction("");
  };

  // 設定欄の1項目。label と入力だけの最小構造に留め、既定値は placeholder で示す。
  // 数値欄は type=number（spinbutton）にして会話入力の textbox とロールを分ける。
  const paramField = (
    key: keyof ImageParamFields,
    label: string,
    placeholder: string,
    type: "number" | "text" = "number",
    step = "1",
  ) => (
    <label className="v2-image-param">
      <span>{label}</span>
      <input
        type={type}
        step={step}
        value={imageParamFields[key]}
        placeholder={placeholder}
        aria-label={label}
        onChange={(event) =>
          setImageParamFields((previous) => ({ ...previous, [key]: event.target.value }))
        }
      />
    </label>
  );

  const scrollAfterRender = async (target: () => HTMLElement | undefined) => {
    // 古いページを足した直後は描画がまだなので、1 回イベントループを返してから探す。
    await new Promise((resolve) => setTimeout(resolve, 0));
    chatLogRef.current?.suspendFollowLatest();
    target()?.scrollIntoView({ block: "center" });
  };

  // ギャラリー（RIT-185）からの「会話へ」。バブルの data-image-src（=/api/media/<messageId>）で
  // 該当メッセージを見つけてスクロールする。属性値の照合なのでエスケープ問題を避ける。
  const jumpToMessage = (imageUrl: string, turn: number) => {
    void (async () => {
      if (!(await ensureTurnLoaded(turn))) return;
      await scrollAfterRender(() =>
        Array.from(rootRef.current?.querySelectorAll<HTMLElement>("[data-image-src]") ?? []).find(
          (element) => element.dataset.imageSrc === imageUrl,
        ),
      );
    })();
  };

  // ギャラリーから画像を消すとタイムラインの画像メッセージも消えるので、履歴を読み直す。
  const reloadAfterGalleryChange = async () => {
    const targetConversationId = conversationId.current;
    if (!targetConversationId) return;
    const abort = new AbortController();
    try {
      await loadVisibleHistory(targetConversationId, abort.signal);
    } catch (cause) {
      setError(failureMessage(cause));
    }
  };

  // SSR の HTML と初回描画を揃えるため、初期値は「表示」にして保存値は mount 後に反映する。
  const [showInner, setShowInner] = useState(true);
  useEffect(() => {
    setShowInner(readShowInner());
  }, []);
  const [menuOpen, setMenuOpen] = useState(false);
  const talkRestart = useTalkRestart(characterId, onRestart);
  // 返事の候補の入切（板 TalkTray「この会話」カードの行）。切った選択は端末へ残す。
  const [suggestOn, setSuggestOn] = useState(() => readSuggestOn(characterId));
  const toggleSuggest = () => {
    setSuggestOn((previous) => {
      const next = !previous;
      writeSuggestOn(characterId, next);
      return next;
    });
  };
  const jumpToMessageId = (messageId: string, turn: number) => {
    void (async () => {
      if (!(await ensureTurnLoaded(turn))) return;
      await scrollAfterRender(
        () =>
          rootRef.current?.querySelector<HTMLElement>(
            `[data-message-id="${CSS.escape(messageId)}"]`,
          ) ?? undefined,
      );
    })();
  };

  const visibleBubbles = bubblesForPhase(bubbles, phase, cutOffText);
  const keys = bubbleKeys(visibleBubbles);
  const currentReplyVisible = hasVisibleCurrentReply(visibleBubbles, showInner);
  const openingFailed = isOpeningFailed(phase, pending);
  const { marker, failure } = failureViewFor(phase, openingFailed, dailyLimitMessage);
  const failureActions = failureActionsFor(phase, retryTurn, withdrawPending);
  const actionBubbleIndex = actionIndexFor(phase, pendingForAction(phase, pending), visibleBubbles);
  const i2iDisabled = i2iLocked(busy, imageBusy, pending);
  // 「覚えた：…」は直近の確定した返事の下にだけ出す（RIT-92）。送信中・枝の
  // 古い行・pending 泡には付けん。key に会話+ターンを入れて、返事が進んだ時は
  // リンクごと作り直して問い直させる。index は描画に使う visibleBubbles の番号。
  const lastAssistantIndex = visibleBubbles.reduce(
    (last, bubble, index) =>
      bubble.role === "assistant" &&
      !bubble.pending &&
      bubble.turn !== undefined &&
      !isMediaRow(bubble)
        ? index
        : last,
    -1,
  );
  const latestAssistantTurn =
    lastAssistantIndex >= 0 ? visibleBubbles[lastAssistantIndex]?.turn : undefined;
  const stopped = stoppedView(stoppedNotice, visibleBubbles, suggestOn);
  const learnedLinkFor = (bubble: ChatBubble, index: number) => {
    if (index !== lastAssistantIndex) return null;
    if (pending !== null || bubble.turn === undefined || conversationId.current === null) {
      return null;
    }
    return (
      <LearnedMemoryLink
        key={`learned:${conversationId.current}:${bubble.turn}`}
        characterId={characterId}
        conversationId={conversationId.current}
        turn={bubble.turn}
      />
    );
  };

  // 「＋」の「声で聞く」は、いちばん新しい台詞の在る返事。小出しの途中は行の id が無いので画面の泡から取る。
  const lastSpokenIndex = visibleBubbles.findLastIndex(
    (bubble) => isPlayableAssistant(bubble) && hasSpokenLine(bubble.text),
  );
  const listenLatest = () => {
    const latest = visibleBubbles[lastSpokenIndex];
    const target = conversationId.current ?? "new";
    voice.listen(
      bubbleReplyKey(target, latest) ?? `${target}:${nextTurn.current}:latest`,
      latest.text,
      { latest: true },
    );
  };
  const replyKeyOfBubble = (bubble: ChatBubble) =>
    conversationId.current === null ? null : bubbleReplyKey(conversationId.current, bubble);
  const replyKeys = visibleBubbles.map(replyKeyOfBubble);
  const failedCardIndex = voice.failedCardIndex(replyKeys, lastSpokenIndex);
  const speakingIndex = voice.speakingIndex(replyKeys, lastSpokenIndex);
  const voiceCard = () => (
    <VoiceErrorCard
      afterStart={voice.state.status === "failed" && voice.state.failedAfterStart}
      onRetry={voice.retry}
    />
  );
  const voiceCardWhen = (shown: boolean) => (shown ? voiceCard() : null);
  // 初回のひとことは履歴の吹き出しに居ないので、鳴らした鍵で見分ける。
  // 鳴らし手は鍵の先頭 3 区切りを返事の鍵にするので、同じ形にする。
  const greetingKey = `greeting:${characterId}:first`;
  const greetingSpeaking = voice.isSpeaking(greetingKey);
  const greetingVoiceCard = () =>
    voiceCardWhen(voice.state.status === "failed" && voice.state.failedReplyKey === greetingKey);

  return (
    <div className="v2-chat" data-hide-inner={!showInner} ref={rootRef}>
      <TalkPortrait src={characterAvatar} />
      <header className="v2-talk-header">
        <div className="v2-talk-nameplate">
          <TalkBack slot={backSlot} />
          <span className="v2-talk-lamp" aria-hidden="true" />
          <h1>
            <ChatMessageText text={characterName} />
          </h1>
        </div>
        <div className="v2-talk-header-actions">
          <CallButton onOpen={onCallOpen} />
          <button type="button" aria-label="メニュー" onClick={() => setMenuOpen(true)}>
            <TalkIcon name="menu" />
          </button>
        </div>
      </header>
      <ShowWhen when={startOpen}>
        <StartSheet
          characterId={characterId}
          characterName={characterName}
          onStart={handleStartChoice}
          onClose={() => setStartOpen(false)}
        />
      </ShowWhen>
      <ShowWhen when={menuOpen}>
        <TalkMenuSheet
          characterId={characterId}
          characterName={characterName}
          conversationId={conversationId.current}
          onRestart={() => {
            setMenuOpen(false);
            talkRestart.ask();
          }}
          onJumpToMessage={jumpToMessage}
          onChanged={() => void reloadAfterGalleryChange()}
          onDeleted={() => {
            // 消した会話の画面へ残ると、履歴の読み直しや送信が 404/409 を追いかける。
            // 成功の板どおり一覧へ戻す。履歴を書き換える router 遷移より、保存済み状態を
            // 読み直す完全な遷移の方が確実なので location を使う。
            showToastAfterReload("会話を削除しました");
            window.location.assign("/");
          }}
          onClose={() => setMenuOpen(false)}
        />
      </ShowWhen>
      <ShowWhen when={loadPhase === "idle"}>
        <TalkSceneBar
          characterId={characterId}
          conversationId={conversationId.current}
          turn={nextTurn.current}
          busy={busy}
          reloadSignal={sceneReload}
          onMoodChanged={() => setSceneReload((count) => count + 1)}
        />
      </ShowWhen>
      <ChatMessageLog key={characterId} busy={busy} ref={chatLogRef}>
        <OlderHistoryRow
          visible={hasOlderHistory}
          loading={loadingOlderHistory}
          onLoad={() => void loadOlderHistory()}
        />
        <TalkLoadState
          key={loadAttempt}
          phase={loadPhase}
          onRetry={() => setLoadAttempt((count) => count + 1)}
        />
        <ShowWhen when={showsFirstLead(newConversationKey, loadPhase, bubbles.length)}>
          <TalkFirstLead
            characterId={characterId}
            characterName={characterName}
            tags={characterTags}
          />
        </ShowWhen>
        <GreetingRow
          name={characterName}
          avatar={characterAvatar}
          text={greetingWhenLoaded(loadPhase, greeting)}
          onListen={(text) => voice.listen(greetingKey, text)}
          onStop={whenTrue(greetingSpeaking, voice.stop)}
          voiceCard={greetingVoiceCard()}
        />
        {visibleBubbles.map((bubble, index) => {
          const controls = bubbleControls(
            bubble,
            index === lastAssistantIndex,
            index === speakingIndex,
          );
          return (
            <Fragment key={keys[index]}>
              <FlowMarker
                flow={rewrite.flow}
                bubble={bubble}
                disabled={isTurnLocked(busy, pending, regeneration.running)}
                onSwitch={() => void rewrite.switchFlow()}
              />
              {/* LINE 型の見た目に寄せるため、相手の発言はアイコン付きの行にする（本人専用の顔出し）。 */}
              <div className={`v2-turn-row ${bubble.role}`}>
                {bubble.role === "assistant" && (
                  <AssistantAvatar name={characterName} avatar={characterAvatar} />
                )}
                {index === actionBubbleIndex && hasMessageAction(phase) && (
                  // 部品 C: 発言の左の操作ボタン。押すと「入力に戻す」と同じ動き。
                  <TurnMessageAction onWithdraw={withdrawPending} />
                )}
                <div
                  className={`v2-bubble v2-message-turn ${bubble.role} ${bubble.pending ? "pending" : ""}`}
                  {...bubbleDataAttrs(bubble)}
                >
                  <BubbleMedia bubble={bubble} />
                  <I2iSlot
                    bubble={bubble}
                    open={i2iTarget}
                    instruction={i2iInstruction}
                    disabled={i2iDisabled}
                    onOpen={setI2iTarget}
                    onInstruction={setI2iInstruction}
                    onSubmit={requestI2i}
                  />
                  <BubbleBody
                    bubble={bubble}
                    characterName={characterName}
                    rewrite={rewrite}
                    disabled={isTurnLocked(busy, pending, regeneration.running)}
                    trailing={controls.trailing}
                  />
                  <RevealDots bubble={bubble} visible={currentReplyVisible} />
                  {learnedLinkFor(bubble, index)}
                  {/* 板は「ここで止めました」を「再生成」の行より上、止めた返事の下に置く。 */}
                  <ShowWhen when={index === stopped.markerIndex}>
                    <StoppedMarker />
                  </ShowWhen>
                </div>
                <ShowWhen when={showInner && index === lastAssistantIndex && hasInnerVoice(bubble)}>
                  <InnerVoiceErrorCard />
                </ShowWhen>
                <div className="v2-talk-bubble-controls">
                  {controls.row}
                  <ShowWhen
                    when={index === actionBubbleIndex && hasUnsavedMenu(phase) && !bubble.id}
                  >
                    <UnsavedMessageActions text={bubble.text} onRewrite={withdrawPending} />
                  </ShowWhen>
                </div>
                {voiceCardWhen(index === failedCardIndex)}
              </div>
            </Fragment>
          );
        })}
        <ShowWhen when={marker !== null}>
          <TurnMarker text={marker ?? ""} icon={phase !== "resending"} />
        </ShowWhen>
        <TurnWaitingSlot
          phase={phase}
          currentReplyVisible={currentReplyVisible}
          opening={isOpeningPending(pending)}
        />
        <ShowWhen when={regeneration.running}>
          <ChatWaiting phase="writing" label="別の返事を書いています" />
        </ShowWhen>
        <ShowWhen when={openingFailed}>
          <TalkNoticeCard
            kind="alert"
            title="はじまりを書けませんでした。"
            note="先に話しかけても始められます。"
            onRetry={() => void retryOpening()}
          />
        </ShowWhen>
        <ShowWhen when={stopped.markerAtEnd}>
          <StoppedMarker />
        </ShowWhen>
        {talkRestart.card}
        <TalkFailureCards failures={talkFailure.failures} onDismiss={talkFailure.clear} />
      </ChatMessageLog>
      {talkRestart.sheet}
      <RewriteConfirmSheet
        edit={rewrite.edit}
        onCommit={(fork) => void rewrite.commit(fork)}
        onCancel={rewrite.back}
      />
      <VoiceStatusBar
        state={voice.state}
        name={shortCharacterName(characterName)}
        onStop={stopForBar(greetingSpeaking, visibleBubbles[speakingIndex], voice.stop)}
      />
      <ShowWhen when={showsFooter(loadPhase, pending)}>
        <ChatFooter
          chipsPending={showsChipSkeleton({
            loadPhase,
            phase,
            pending,
            suggestOn,
            regenerating: regeneration.running,
          })}
          trayContent={
            <>
              <p className="v2-talk-caption">この会話</p>
              <div className="v2-talk-card">
                <TalkMood
                  characterId={characterId}
                  getConversationId={() => conversationId.current}
                  onChanged={() => setSceneReload((count) => count + 1)}
                  reloadSignal={sceneReload}
                  trigger={(label) => (
                    <>
                      <span>雰囲気</span>
                      <span className="v2-talk-row-value">{label}</span>
                    </>
                  )}
                />
                <ChatHeaderControls
                  showInner={showInner}
                  onToggleInner={() =>
                    setShowInner((previous) => {
                      const next = !previous;
                      writeShowInner(next);
                      return next;
                    })
                  }
                />
                <button type="button" aria-pressed={suggestOn} onClick={toggleSuggest}>
                  <span>返事の候補</span>
                  <span className="v2-talk-row-value">{suggestOn ? "オン" : "オフ"}</span>
                </button>
                <ConversationForeshadowPanel
                  key={visibleConversationId}
                  characterId={characterId}
                  conversationId={visibleConversationId}
                  disabled={busy}
                  refreshKey={foreshadowReload}
                />
              </div>
              <p className="v2-talk-caption">場面</p>
              <div className="v2-talk-card">
                <LedgerPanel
                  characterId={characterId}
                  getConversationId={() => conversationId.current}
                  onSaved={() => setSceneReload((count) => count + 1)}
                  trigger={
                    <>
                      <span>いまの場面</span>
                      <TalkIcon name="down" />
                    </>
                  }
                />
                <BookmarkPanel
                  characterId={characterId}
                  getConversationId={() => conversationId.current}
                  onJump={jumpToMessageId}
                />
                <details className="v2-image-params">
                  <summary>もらう画像の設定</summary>
                  <div className="v2-image-params-grid">
                    {paramField("cfg", "CFG", "5", "number", "0.5")}
                    {paramField("seed", "seed", "ランダム")}
                    {paramField("width", "幅", "832", "number", "8")}
                    {paramField("height", "高さ", "1216", "number", "8")}
                    {paramField("strength", "i2i強度", "0.45", "number", "0.05")}
                    {paramField("negativePrompt", "ネガティブプロンプト", "既定", "text")}
                  </div>
                  <ReferenceImagePicker
                    value={referenceImage}
                    instruction={referenceInstruction}
                    disabled={i2iDisabled}
                    onChange={chooseReference}
                    onInstruction={setReferenceInstruction}
                  />
                </details>
              </div>
            </>
          }
          busy={busy}
          imageBusy={imageBusy}
          pending={pending}
          phase={phase}
          error={error}
          failure={failure}
          failureActions={failureActions}
          rewoundFrom={rewoundFrom}
          onRestoreRewound={restoreRewound}
          onWithdraw={withdrawPending}
          onRetry={retryTurn}
          stopping={[stopping, regeneration.stopping].includes(true)}
          onStop={stopActionFor(regeneration, stopTurn)}
          regenerating={regeneration.running}
          revealing={revealActive}
          onShowAll={showAllReveal}
          input={input}
          onInput={setInput}
          onSubmit={send}
          onPick={sendText}
          onImage={requestImage}
          characterId={characterId}
          getConversationId={() => conversationId.current}
          // 返事の版は枝の位置ではなく、最新返事のターンで見る。さかのぼりで
          // 行の位置だけ動いても同じ返事の閉じた印を外さんため。nextTurn も混ぜるのは、
          // 小出しで追加される泡が turn を持たず latestAssistantTurn が進まん時があるため。
          historyVersion={`${latestAssistantTurn ?? "none"}.${nextTurn.current}.${historyNonce}`}
          choicesReady={lastAssistantIndex >= 0}
          suggestOn={stopped.suggestOn}
          replyStyle={replyStyle}
          handedness={handedness}
          onCall={() => onCallOpen?.()}
          onListenLatest={lastSpokenIndex < 0 ? null : listenLatest}
        />
      </ShowWhen>
      <CallLayer
        open={callOpen}
        characterName={characterName}
        characterAvatar={characterAvatar}
        deps={callDeps}
        onClose={onCallClose}
      />
    </div>
  );
};

export const ChatView = (props: ChatViewProps) => (
  <ChatViewInner {...props} replyStyle={props.replyStyle ?? "normal"} />
);
