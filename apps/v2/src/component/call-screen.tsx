// 全画面の通話（RIT-213・#318、板 Call の 15 状態）。トークの上に重ね、開いている間だけ通話を回す。
// 1 日の無料枠の状態は持ち主の決定（2026-11-30、#358）で無くなったので持たない。
import { useEffect, useRef } from "react";

import { useVoiceCall, type VoiceCallDeps } from "../hook/use-voice-call";
import { IN_CALL, type CallModel, type CallView } from "../lib/call-machine";
import { shortCharacterName } from "../lib/character-name";

import "./call-screen.css";

const Icon = ({ children, size = 20 }: { children: React.ReactNode; size?: number }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.75"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    {children}
  </svg>
);

const PhoneIcon = () => (
  <Icon>
    <path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2z" />
  </Icon>
);

const RetryIcon = () => (
  <Icon size={18}>
    <path d="M20 11a8 8 0 1 0-2.3 6.3" />
    <path d="M20 5v6h-6" />
  </Icon>
);

const CheckIcon = () => (
  <Icon size={18}>
    <path d="M5 12.5l4.5 4.5L19 7.5" />
  </Icon>
);

type Mark = "live" | "quiet" | "wait" | "speaker" | "warn";

const MARKS: Record<Mark, React.ReactNode> = {
  live: <span className="v2-call-mark-dot" data-live="true" />,
  quiet: <span className="v2-call-mark-dot" />,
  wait: (
    <span className="v2-call-mark-wait">
      <span />
      <span />
      <span />
    </span>
  ),
  speaker: (
    <span className="v2-call-mark-icon" data-tone="peach">
      <Icon>
        <path d="M4 10v4h3l5 4V6L7 10H4z" />
        <path d="M16 9a4 4 0 0 1 0 6" />
        <path d="M18.5 6.5a7.5 7.5 0 0 1 0 11" />
      </Icon>
    </span>
  ),
  warn: (
    <span className="v2-call-mark-icon" data-tone="danger">
      <Icon>
        <circle cx="12" cy="12" r="8.5" />
        <path d="M12 7.5v5.5" />
        <path d="M12 16v.5" />
      </Icon>
    </span>
  ),
};

// 各状態の見出し・副の文・印。文言は板 Call のまま。〈名〉は呼び名へ差し替える。
const COPY: Record<CallView, (name: string) => { title: string; note?: string; mark: Mark }> = {
  connecting: () => ({ title: "つないでいます", mark: "wait" }),
  connecting_slow: () => ({
    title: "つないでいます",
    note: "少し時間がかかっています",
    mark: "wait",
  }),
  listening: () => ({ title: "聞いています", note: "どうぞ、話しかけてください。", mark: "live" }),
  muted: (name) => ({ title: "消音中", note: `${name}には聞こえていません。`, mark: "quiet" }),
  recognize_failed: () => ({
    title: "聞き取れませんでした",
    note: "もう一度、話しかけてください。",
    mark: "live",
  }),
  thinking: () => ({ title: "考えています", note: "ことばを探しています。", mark: "wait" }),
  thinking_slow: () => ({ title: "考えています", note: "少し時間がかかっています", mark: "wait" }),
  speaking: (name) => ({ title: `${name}が話しています`, mark: "speaker" }),
  reply_failed: () => ({ title: "返事が届きませんでした", mark: "warn" }),
  voice_failed: () => ({ title: "声を出せませんでした", mark: "warn" }),
  output_lost: (name) => ({
    title: "車やイヤホンが外れました",
    note: `${name}の声を止めています。\n続けると、スマホから声が出ます。`,
    mark: "quiet",
  }),
  mic_blocked: () => ({
    title: "マイクが止められています",
    note: "スマホの設定で許可すると、話せます。",
    mark: "warn",
  }),
  offline: () => ({
    title: "オフラインです",
    note: "つながったら、もう一度話せます。",
    mark: "warn",
  }),
  unsupported: () => ({
    title: "ここでは通話を使えません",
    note: "文字のトークは、そのまま使えます。",
    mark: "warn",
  }),
  connect_failed: () => ({ title: "通話がつながりませんでした", mark: "warn" }),
  dropped: () => ({
    title: "通話が切れました",
    note: "ここまでの話は、トークに残っています。",
    mark: "warn",
  }),
};

// 自分の文を見せる段と、キャラの台詞を見せる段。
const SHOWS_HEARD: ReadonlySet<CallView> = new Set(["thinking", "thinking_slow", "reply_failed"]);
const SHOWS_LINE: ReadonlySet<CallView> = new Set([
  "listening",
  "muted",
  "recognize_failed",
  "speaking",
  "voice_failed",
]);
// 消音と終えるの 2 つが並ぶ段（板の「通話中」の行）。
const HAS_MUTE: ReadonlySet<CallView> = new Set([
  "listening",
  "muted",
  "recognize_failed",
  "thinking",
  "thinking_slow",
  "speaking",
  "reply_failed",
  "voice_failed",
]);
// 「もう一度」でつなぎ直す段。
const RECONNECT: ReadonlySet<CallView> = new Set([
  "mic_blocked",
  "offline",
  "connect_failed",
  "dropped",
]);

const Bubbles = ({
  view,
  model,
  onRetry,
}: {
  view: CallView;
  model: CallModel;
  onRetry: () => void;
}) => {
  const retry = (
    <button type="button" className="v2-call-small" onClick={onRetry}>
      <RetryIcon />
      <span>もう一度</span>
    </button>
  );
  if (SHOWS_HEARD.has(view) && model.heard) {
    return (
      <div className="v2-call-bubbles" data-side="own">
        <p className="v2-call-bubble" data-own="true">
          {model.heard}
        </p>
        {view === "reply_failed" && retry}
      </div>
    );
  }
  if (SHOWS_LINE.has(view) && model.line) {
    return (
      <div className="v2-call-bubbles">
        <p className="v2-call-bubble">{model.line}</p>
        {view === "voice_failed" && retry}
      </div>
    );
  }
  // 台詞が無い回でも、声を出せなかった時のやり直しは残す。
  if (view === "voice_failed" || view === "reply_failed") {
    return <div className="v2-call-bubbles">{retry}</div>;
  }
  return <div className="v2-call-bubbles" />;
};

const EndButton = ({ onEnd }: { onEnd: () => void }) => (
  <button type="button" className="v2-call-end" onClick={onEnd}>
    <span className="v2-call-end-icon">
      <PhoneIcon />
    </span>
    <span>通話を終える</span>
  </button>
);

const Actions = ({
  view,
  muted,
  onMute,
  onRetry,
  onContinue,
  onEnd,
}: {
  view: CallView;
  muted: boolean;
  onMute: () => void;
  onRetry: () => void;
  onContinue: () => void;
  onEnd: () => void;
}) => {
  if (view === "unsupported") {
    return (
      <div className="v2-call-actions">
        <button type="button" className="v2-call-back" onClick={onEnd}>
          トークに戻る
        </button>
      </div>
    );
  }
  return (
    <div className="v2-call-actions">
      {HAS_MUTE.has(view) && (
        <button type="button" className="v2-call-side" aria-pressed={muted} onClick={onMute}>
          {muted && (
            <span className="v2-call-side-check">
              <CheckIcon />
            </span>
          )}
          {muted ? "消音中" : "消音"}
        </button>
      )}
      {RECONNECT.has(view) && (
        <button type="button" className="v2-call-side" onClick={onRetry}>
          <RetryIcon />
          <span>もう一度</span>
        </button>
      )}
      {view === "output_lost" && (
        <button type="button" className="v2-call-side" data-plain="true" onClick={onContinue}>
          続ける
        </button>
      )}
      <EndButton onEnd={onEnd} />
    </div>
  );
};

export type CallScreenProps = {
  characterName: string;
  characterAvatar?: string | null;
  deps: Omit<VoiceCallDeps, "onRemoteHangUp">;
  onClose: () => void;
};

export const CallScreen = ({ characterName, characterAvatar, deps, onClose }: CallScreenProps) => {
  const call = useVoiceCall({ ...deps, onRemoteHangUp: onClose });
  const { open, hangUp } = call;

  // 開いている間だけ通話を回す。閉じた（戻る操作を含む）時は必ず切る。
  useEffect(() => {
    open();
    return hangUp;
  }, [open, hangUp]);

  const dialogRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });
  // 重ねている間は下のトークを操作・読み上げの対象から外し、手元を通話の操作へ移す。
  // Escape でも閉じられるようにする（キーボードと読み上げで使う人のため）。
  useEffect(() => {
    const dialog = dialogRef.current;
    const siblings = Array.from(dialog?.parentElement?.children ?? []).filter(
      (element) => element !== dialog && !element.hasAttribute("inert"),
    );
    for (const element of siblings) element.setAttribute("inert", "");
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialog?.querySelector<HTMLButtonElement>("button")?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onCloseRef.current();
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      for (const element of siblings) element.removeAttribute("inert");
      previous?.focus();
    };
  }, []);

  const view = call.view;
  const name = shortCharacterName(characterName);
  const copy = COPY[view](name);
  const inCall = IN_CALL.has(call.model.phase) || view === "output_lost";

  return (
    <div
      ref={dialogRef}
      className="v2-call"
      role="dialog"
      aria-modal="true"
      aria-label={`${characterName}と通話`}
    >
      <div className="v2-call-portrait" aria-hidden="true">
        {characterAvatar && <img src={characterAvatar} alt="" />}
      </div>
      <div className="v2-call-plate">
        <h1>{characterName}</h1>
        {inCall && <span className="v2-call-plate-live">通話中</span>}
      </div>
      <section className="v2-call-sheet">
        <div role="status" className="v2-call-status">
          <div className="v2-call-title">
            <span className="v2-call-mark" aria-hidden="true">
              {MARKS[copy.mark]}
            </span>
            <span>{copy.title}</span>
          </div>
          {copy.note && <p className="v2-call-note">{copy.note}</p>}
        </div>
        <Bubbles view={view} model={call.model} onRetry={call.retry} />
        <div className="v2-call-space" aria-hidden="true" />
        <Actions
          view={view}
          muted={call.model.muted}
          onMute={call.toggleMute}
          onRetry={call.retry}
          onContinue={call.continueCall}
          onEnd={onClose}
        />
        {HAS_MUTE.has(view) && (
          <p className="v2-call-hint">車やイヤホンのボタンでも、消音と終了ができます</p>
        )}
      </section>
    </div>
  );
};
