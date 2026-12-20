// 通話の画面（板 Call、Linear RIT-213・GitHub #318）の状態と、状態を移す出来事の表。
// 副作用（聞き取り・送信・読み上げ・時計）は use-voice-call が状態の変化を見て行い、ここは純粋な表だけを持つ。
// 1 日の無料枠は持ち主の決定（2026-11-30「課金は完全削除で」、#358）で無くなったので、使い切りの状態は持たない。

// 通話の流れの段。消音は段ではなく旗（muted）で持ち、聞いている段の時だけ「消音中」と見せる。
// 消音は自分のマイクを止めるだけで、キャラの声は止めないため。
export type CallPhase =
  | "connecting"
  | "connecting_slow"
  | "listening"
  | "recognize_failed"
  | "thinking"
  | "thinking_slow"
  | "speaking"
  | "reply_failed"
  | "voice_failed"
  | "output_lost"
  | "mic_blocked"
  | "offline"
  | "unsupported"
  | "connect_failed"
  | "dropped";

// 画面に出す状態（板の状態の名前と 1 対 1）。消音中だけが旗から作られる。
export type CallView = CallPhase | "muted";

export type CallModel = {
  phase: CallPhase;
  muted: boolean;
  // 自分が話して送った文（考えている間と、返事が届かなかった時に見せる）。
  heard: string | null;
  // キャラの台詞（話している間・聞いている間の直前の台詞・声を出せなかった台詞）。
  line: string | null;
  // 車やイヤホンが外れた時に、続けると戻る段。
  resume: CallPhase | null;
};

export type CallEvent =
  // line は開いた時に見せる直前のキャラの台詞（板「開いた時」）。
  | { type: "OPEN"; supported: boolean; online: boolean; line?: string | null }
  | { type: "CONNECT_SLOW" }
  | { type: "CONNECT_TIMEOUT" }
  | { type: "LISTENING" }
  | { type: "MIC_DENIED" }
  | { type: "INPUT_LOST" }
  | { type: "HEARD"; text: string }
  | { type: "NO_SPEECH" }
  | { type: "RECOVER" }
  | { type: "MUTE" }
  | { type: "REPLY_SLOW" }
  | { type: "REPLY_OK"; line: string }
  | { type: "REPLY_EMPTY" }
  | { type: "REPLY_FAIL" }
  | { type: "SPEAK_DONE" }
  | { type: "SPEAK_FAIL" }
  | { type: "RETRY"; online: boolean }
  | { type: "OUTPUT_LOST" }
  | { type: "CONTINUE" }
  | { type: "OFFLINE" };

// つないでいる途中の段。
const CONNECTING: ReadonlySet<CallPhase> = new Set(["connecting", "connecting_slow"]);

// 通話がつながっている段。名前の札に「通話中」を出し、外れた・オフラインの知らせを受ける。
export const IN_CALL: ReadonlySet<CallPhase> = new Set([
  "listening",
  "recognize_failed",
  "thinking",
  "thinking_slow",
  "speaking",
  "reply_failed",
  "voice_failed",
]);

// 「もう一度」でつなぎ直す失敗の段。
const RECONNECTABLE: ReadonlySet<CallPhase> = new Set([
  "mic_blocked",
  "connect_failed",
  "dropped",
  "offline",
]);

export const initialCallModel: CallModel = {
  phase: "connecting",
  muted: false,
  heard: null,
  line: null,
  resume: null,
};

const to = (model: CallModel, phase: CallPhase, patch: Partial<CallModel> = {}): CallModel => ({
  ...model,
  ...patch,
  phase,
});

const openPhase = (supported: boolean, online: boolean): CallPhase => {
  if (!supported) return "unsupported";
  return online ? "connecting" : "offline";
};

const THINKING: ReadonlySet<CallPhase> = new Set(["thinking", "thinking_slow"]);
const HEARING: ReadonlySet<CallPhase> = new Set(["listening", "recognize_failed"]);

const when = (ok: boolean, model: CallModel, phase: CallPhase, patch: Partial<CallModel> = {}) =>
  ok ? to(model, phase, patch) : null;

// 返事が決まった時。考えている段なら移り、車やイヤホンが外れている間なら続けた後の段だけを
// 差し替える（外れた知らせの間に送り直すと、同じ文を二度送ることになるため）。
const settleReply = (model: CallModel, phase: CallPhase, patch: Partial<CallModel> = {}) => {
  if (THINKING.has(model.phase)) return to(model, phase, patch);
  if (model.phase === "output_lost" && model.resume !== null && THINKING.has(model.resume)) {
    return { ...model, ...patch, resume: phase };
  }
  return null;
};

// 「もう一度」。返事・声の失敗はその回をやり直し、つながりの失敗はつなぎ直す。
const retry = (model: CallModel, online: boolean): CallModel | null => {
  if (model.phase === "reply_failed") return to(model, "thinking");
  if (model.phase === "voice_failed") return to(model, "speaking");
  if (!RECONNECTABLE.has(model.phase)) return null;
  // オフラインのまま押しても、つなぎに行かずオフラインの画面に残る。
  // つなぎ直しは新しい通話として消音を外す（つなぐ間の画面に消音のボタンは無い）。
  return online ? to(model, "connecting", { muted: false }) : to(model, "offline");
};

type Handler = (model: CallModel, event: CallEvent) => CallModel | null;

// 出来事ごとの移り先。null はその段では受けない（状態を変えない）。
const HANDLERS: Record<CallEvent["type"], Handler> = {
  OPEN: (_, event) =>
    event.type === "OPEN"
      ? {
          ...initialCallModel,
          phase: openPhase(event.supported, event.online),
          line: event.line ?? null,
        }
      : null,
  CONNECT_SLOW: (model) => when(model.phase === "connecting", model, "connecting_slow"),
  CONNECT_TIMEOUT: (model) => when(CONNECTING.has(model.phase), model, "connect_failed"),
  LISTENING: (model) => when(CONNECTING.has(model.phase), model, "listening"),
  MIC_DENIED: (model) => when(model.phase !== "unsupported", model, "mic_blocked"),
  // つなぐ途中で聞き取りの口が使えなくなったら、つながらなかったとして見せる。
  INPUT_LOST: (model) =>
    CONNECTING.has(model.phase)
      ? to(model, "connect_failed")
      : when(IN_CALL.has(model.phase), model, "dropped"),
  OUTPUT_LOST: (model) =>
    when(IN_CALL.has(model.phase), model, "output_lost", { resume: model.phase }),
  HEARD: (model, event) => {
    const text = event.type === "HEARD" ? event.text.trim() : "";
    return when(HEARING.has(model.phase) && !model.muted && text !== "", model, "thinking", {
      heard: text,
    });
  },
  NO_SPEECH: (model) =>
    when(model.phase === "listening" && !model.muted, model, "recognize_failed"),
  RECOVER: (model) => when(model.phase === "recognize_failed", model, "listening"),
  // 消音はつながっている間だけ。つなぐ途中の消音（車やイヤホンのボタン）でマイクを入れ続けんため。
  MUTE: (model) => (IN_CALL.has(model.phase) ? { ...model, muted: !model.muted } : null),
  REPLY_SLOW: (model) => when(model.phase === "thinking", model, "thinking_slow"),
  REPLY_OK: (model, event) =>
    event.type === "REPLY_OK" ? settleReply(model, "speaking", { line: event.line }) : null,
  REPLY_EMPTY: (model) => settleReply(model, "listening"),
  REPLY_FAIL: (model) => settleReply(model, "reply_failed"),
  SPEAK_DONE: (model) => when(model.phase === "speaking", model, "listening"),
  SPEAK_FAIL: (model) => when(model.phase === "speaking", model, "voice_failed"),
  RETRY: (model, event) => (event.type === "RETRY" ? retry(model, event.online) : null),
  CONTINUE: (model) =>
    model.phase === "output_lost" ? to(model, model.resume ?? "listening", { resume: null }) : null,
  OFFLINE: (model) =>
    when(
      CONNECTING.has(model.phase) || IN_CALL.has(model.phase) || model.phase === "output_lost",
      model,
      "offline",
    ),
};

export const callReducer = (model: CallModel, event: CallEvent): CallModel =>
  HANDLERS[event.type](model, event) ?? model;

// 画面に出す状態。消音は聞いている段の時だけ「消音中」として見せる。
export const callView = (model: CallModel): CallView =>
  model.muted && HEARING.has(model.phase) ? "muted" : model.phase;

// マイクで聞き取りを動かしてよい段か。消音中・考えている間・話している間は聞かない。
export const shouldListen = (model: CallModel): boolean => !model.muted && HEARING.has(model.phase);

// 時間の値（RIT-213 の「もと未決 4」）。
// つなぐのは 5 秒で「少し時間がかかっています」、15 秒であきらめる。
export const CONNECT_SLOW_MS = 5_000;
export const CONNECT_TIMEOUT_MS = 15_000;
// 返事を待つ長さの知らせは、会話画面（板 TalkWaiting-3）と同じ 15 秒。
export const REPLY_SLOW_MS = 15_000;
// 返事を待ち切る長さ（RIT-213 NFR-7）。過ぎたら「返事が届きませんでした」にしてやり直せるようにする。
export const REPLY_TIMEOUT_MS = 120_000;
// 「聞き取れませんでした」を見せておく長さ。
export const RECOVER_MS = 4_000;
