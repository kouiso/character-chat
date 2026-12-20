// 通話の画面の動き（RIT-213、板 Call）。聞き取り→送信→読み上げを回し、画面の状態を call-machine で持つ。
// 聞き取りはウェブなら Web Speech API、アプリならネイティブの部品（#462 段階 3、lib/speech-input）。
// 副作用は出来事を表へ通した後、移った先の段を見て一か所（drive）で起こす。React の effect で段を
// 追いかけると、速い出来事の続きで同じ送信や再生が二度走るため。
import { useCallback, useEffect, useRef, useState } from "react";

import {
  callReducer,
  callView,
  CONNECT_SLOW_MS,
  CONNECT_TIMEOUT_MS,
  initialCallModel,
  RECOVER_MS,
  REPLY_SLOW_MS,
  REPLY_TIMEOUT_MS,
  shouldListen,
  type CallEvent,
  type CallModel,
  type CallPhase,
} from "../lib/call-machine";
import {
  createSpeechInput,
  SpeechInputError,
  speechInputSupported,
  type SpeechInput,
} from "../lib/speech-input";
import { spokenText, type VoiceResult } from "../lib/tts";

export const voiceCallSupported = (): boolean => speechInputSupported();

// 送信の結果。通話は「送れた」「オフライン」「それ以外で送れなかった」を分けて見せる。
export type SendOutcome = "sent" | "offline" | "skipped";

type AssistantMessage = { text: string; id?: string; turn?: number };

export interface VoiceCallDeps {
  sendText: (text: string) => Promise<SendOutcome>;
  // 返事が届かなかった回をやり直す。トークの「もう一度」と同じ道を通る。
  retryReply: (text: string) => Promise<SendOutcome>;
  // 直前の送信が失敗の段で終わったか。
  replyFailed: () => boolean;
  latestAssistant: () => AssistantMessage | undefined;
  playVoice: (key: string, text: string, onDone: (result: VoiceResult) => void) => void;
  stopVoice: () => void;
  // 車やイヤホンの「切る」ボタン。画面を閉じるのは呼び手なので、閉じ方を渡してもらう。
  onRemoteHangUp: () => void;
}

const assistantKey = (message: AssistantMessage | undefined): string | null =>
  message ? (message.id ?? `t${message.turn ?? 0}`) : null;

// 一時的な失敗の後、聞き直すまでの間。すぐ張り直すと失敗が続く端末で回り続ける。
const RELISTEN_AFTER_FAILURE_MS = 800;
// 何も聞き取れずに区切った後、聞き直すまでの間。
const RELISTEN_AFTER_SILENCE_MS = 300;

const isOnline = () => typeof navigator === "undefined" || navigator.onLine;

const THINKING: ReadonlySet<CallPhase> = new Set(["thinking", "thinking_slow"]);
const CONNECTING: ReadonlySet<CallPhase> = new Set(["connecting", "connecting_slow"]);

type Timers = Partial<Record<"connect" | "slow" | "reply" | "recover" | "relisten", number[]>>;

// 車やイヤホンの切断を、音の出口の数が減ったことで見る。数を出さない端末では何もしない。
const countAudioOutputs = async (): Promise<number | null> => {
  try {
    const devices = await navigator.mediaDevices?.enumerateDevices();
    if (!devices) return null;
    return devices.filter((device) => device.kind === "audiooutput").length;
  } catch {
    return null;
  }
};

const MUTE_ACTIONS = ["togglemicrophone", "pause"];
const END_ACTIONS = ["hangup", "stop"];

// TypeScript の型は togglemicrophone・hangup をまだ知らないので、動作名を文字列で渡せる形で受ける。
type MediaActionSink = {
  setActionHandler(action: string, handler: (() => void) | null): void;
};

// 車やイヤホンのボタン。対応しない動作名は例外で断られるので、一つずつ試す。
const setMediaAction = (action: string, handler: (() => void) | null) => {
  const session: MediaActionSink | undefined = navigator.mediaSession;
  try {
    session?.setActionHandler(action, handler);
  } catch {
    // この端末では使えない動作。
  }
};

export const useVoiceCall = (deps: VoiceCallDeps) => {
  const [model, setModel] = useState<CallModel>(initialCallModel);
  const modelRef = useRef(initialCallModel);
  const depsRef = useRef(deps);
  const active = useRef(false);
  const input = useRef<SpeechInput | null>(null);
  // 聞き取り・送信・再生のそれぞれに番号を振り、古い回の結果を捨てる。
  const listenToken = useRef(0);
  const listening = useRef(false);
  const turnToken = useRef(0);
  const voiceToken = useRef(0);
  // 読み上げる返事の全文。画面には台詞だけを出し、読み上げは全文から台詞を選ぶ。
  const replyText = useRef<string | null>(null);
  const timers = useRef<Timers>({});
  const driveRef = useRef<(prev: CallModel, next: CallModel, event: CallEvent) => void>(() => {});

  useEffect(() => {
    depsRef.current = deps;
  });

  const later = (name: keyof Timers, ms: number, run: () => void) => {
    const id = window.setTimeout(() => {
      timers.current[name] = (timers.current[name] ?? []).filter((t) => t !== id);
      run();
    }, ms);
    timers.current[name] = [...(timers.current[name] ?? []), id];
  };
  const clear = (name: keyof Timers) => {
    for (const id of timers.current[name] ?? []) window.clearTimeout(id);
    timers.current[name] = [];
  };

  const send = useCallback((event: CallEvent) => {
    if (!active.current) return;
    const prev = modelRef.current;
    const next = callReducer(prev, event);
    if (next === prev) return;
    modelRef.current = next;
    setModel(next);
    driveRef.current(prev, next, event);
  }, []);

  const stopListening = () => {
    clear("relisten");
    listenToken.current += 1;
    if (listening.current) input.current?.cancel();
    listening.current = false;
  };

  // つないでいる間と、聞いている段（消音でない）の間だけ聞く。
  const mayListen = () =>
    active.current &&
    !listening.current &&
    (shouldListen(modelRef.current) || CONNECTING.has(modelRef.current.phase));

  const listen = () => {
    if (!mayListen()) return;
    const speech = input.current ?? createSpeechInput();
    if (!speech) {
      send({ type: "INPUT_LOST" });
      return;
    }
    input.current = speech;
    clear("relisten");
    listenToken.current += 1;
    const token = listenToken.current;
    listening.current = true;
    const stale = () => !active.current || token !== listenToken.current;
    speech
      .listen(() => {
        if (!stale()) send({ type: "LISTENING" });
      })
      .then(
        (text) => {
          if (stale()) return;
          listening.current = false;
          if (text.trim()) {
            send({ type: "HEARD", text });
            return;
          }
          later("relisten", RELISTEN_AFTER_SILENCE_MS, listen);
        },
        (failure: unknown) => {
          if (stale()) return;
          listening.current = false;
          if (failure instanceof SpeechInputError) {
            send({ type: failure.reason === "permission" ? "MIC_DENIED" : "INPUT_LOST" });
            return;
          }
          send({ type: "NO_SPEECH" });
          later("relisten", RELISTEN_AFTER_FAILURE_MS, listen);
        },
      );
  };

  // 送った結果を通話の出来事へ。新しい返事が載っていれば、その全文を読み上げ用に残す。
  const settle = (outcome: SendOutcome, before: string | null): CallEvent => {
    if (outcome === "offline") return { type: "OFFLINE" };
    if (outcome !== "sent" || depsRef.current.replyFailed()) return { type: "REPLY_FAIL" };
    const last = depsRef.current.latestAssistant();
    if (!last || assistantKey(last) === before) return { type: "REPLY_EMPTY" };
    replyText.current = last.text;
    return { type: "REPLY_OK", line: spokenText(last.text) ?? "" };
  };

  const respond = async (text: string, retry: boolean) => {
    turnToken.current += 1;
    const token = turnToken.current;
    const current = depsRef.current;
    const before = assistantKey(current.latestAssistant());
    // 送信が例外で落ちても「返事が届きませんでした」へ移し、もう一度を押せるようにする。
    const outcome = await (retry ? current.retryReply(text) : current.sendText(text)).catch(
      (): SendOutcome => "skipped",
    );
    if (!active.current || token !== turnToken.current) return;
    send(settle(outcome, before));
  };

  const speak = () => {
    const text = replyText.current;
    voiceToken.current += 1;
    const token = voiceToken.current;
    if (!text) {
      send({ type: "SPEAK_DONE" });
      return;
    }
    depsRef.current.playVoice(`call-${token}`, text, (result) => {
      if (!active.current || token !== voiceToken.current) return;
      send({ type: result === "ended" ? "SPEAK_DONE" : "SPEAK_FAIL" });
    });
  };

  const stopSpeaking = () => {
    voiceToken.current += 1;
    depsRef.current.stopVoice();
  };

  const startConnecting = () => {
    clear("connect");
    clear("slow");
    // つなぎ直す時は聞き取りの口も作り直す。前の口が失敗で止まったままのことがあるため。
    listenToken.current += 1;
    input.current?.abort();
    input.current = null;
    listening.current = false;
    later("slow", CONNECT_SLOW_MS, () => send({ type: "CONNECT_SLOW" }));
    later("connect", CONNECT_TIMEOUT_MS, () => send({ type: "CONNECT_TIMEOUT" }));
    listen();
  };

  // 前の段を離れた時の片付け。
  const leave = (prev: CallModel, next: CallModel) => {
    if (CONNECTING.has(prev.phase) && !CONNECTING.has(next.phase)) {
      clear("connect");
      clear("slow");
    }
    if (THINKING.has(prev.phase) && !THINKING.has(next.phase)) {
      clear("reply");
      // 外れた知らせの間は返事を待ち続ける（表が続けた後の段を差し替える）。それ以外で
      // 考えている段を離れたら、後から届いた返事は読まない。
      if (next.phase !== "output_lost") turnToken.current += 1;
    }
    if (prev.phase === "recognize_failed") clear("recover");
    if (prev.phase === "speaking") stopSpeaking();
  };

  // 次の段に入った時の始め。
  const enter = (prev: CallModel, next: CallModel, event: CallEvent) => {
    if (next.phase === "recognize_failed") {
      later("recover", RECOVER_MS, () => send({ type: "RECOVER" }));
    }
    if (THINKING.has(next.phase) && !THINKING.has(prev.phase)) {
      later("reply", REPLY_SLOW_MS, () => send({ type: "REPLY_SLOW" }));
      later("reply", REPLY_TIMEOUT_MS, () => send({ type: "REPLY_FAIL" }));
      // 続けて戻った時は送らない。送ったのは外れる前で、返事はまだ待っている。
      if ((event.type === "HEARD" || event.type === "RETRY") && next.heard) {
        void respond(next.heard, event.type === "RETRY");
      }
    }
    if (next.phase === "speaking") speak();
  };

  // 段が移った後の副作用。前の段の片付け→聞き取りの入切→次の段の始め、の順に一か所で行う。
  const drive = (prev: CallModel, next: CallModel, event: CallEvent) => {
    if (prev.phase !== next.phase) leave(prev, next);
    if (next.phase === "connecting" && (event.type === "OPEN" || event.type === "RETRY")) {
      startConnecting();
      return;
    }
    // 聞き取れなかった直後は間を置いて聞き直す（聞き直しの時計は聞き取りの側が持つ）。
    if (event.type !== "NO_SPEECH" && mayListen()) listen();
    else if (!CONNECTING.has(next.phase) && !shouldListen(next)) stopListening();
    if (prev.phase !== next.phase) enter(prev, next, event);
  };

  useEffect(() => {
    driveRef.current = drive;
  });

  const open = useCallback(() => {
    active.current = true;
    replyText.current = null;
    const last = depsRef.current.latestAssistant();
    send({
      type: "OPEN",
      supported: voiceCallSupported(),
      online: isOnline(),
      line: last ? spokenText(last.text) : null,
    });
  }, [send]);

  const hangUp = useCallback(() => {
    if (!active.current) return;
    active.current = false;
    for (const ids of Object.values(timers.current)) {
      for (const id of ids ?? []) window.clearTimeout(id);
    }
    timers.current = {};
    listenToken.current += 1;
    turnToken.current += 1;
    voiceToken.current += 1;
    listening.current = false;
    input.current?.abort();
    input.current = null;
    depsRef.current.stopVoice();
    modelRef.current = initialCallModel;
  }, []);

  // 画面を開いている間だけ、オフライン・音の出口・車やイヤホンのボタンを見る。
  useEffect(() => {
    const onOffline = () => send({ type: "OFFLINE" });
    window.addEventListener("offline", onOffline);
    let outputs: number | null = null;
    let disposed = false;
    void countAudioOutputs().then((count) => {
      if (!disposed) outputs = count;
    });
    const onDeviceChange = () => {
      void countAudioOutputs().then((count) => {
        if (disposed || count === null) return;
        if (outputs !== null && count < outputs) send({ type: "OUTPUT_LOST" });
        outputs = count;
      });
    };
    const devices = typeof navigator === "undefined" ? undefined : navigator.mediaDevices;
    devices?.addEventListener?.("devicechange", onDeviceChange);
    // 車やイヤホンのボタン（RIT-213 FR-6）: マイクの切り替え・一時停止で消音、切る・停止で終える。
    const toggleMute = () => send({ type: "MUTE" });
    const hangUpRemote = () => depsRef.current.onRemoteHangUp();
    for (const action of MUTE_ACTIONS) setMediaAction(action, toggleMute);
    for (const action of END_ACTIONS) setMediaAction(action, hangUpRemote);
    return () => {
      disposed = true;
      window.removeEventListener("offline", onOffline);
      devices?.removeEventListener?.("devicechange", onDeviceChange);
      for (const action of [...MUTE_ACTIONS, ...END_ACTIONS]) setMediaAction(action, null);
    };
  }, [send]);

  return {
    model,
    view: callView(model),
    open,
    hangUp,
    toggleMute: () => send({ type: "MUTE" }),
    retry: () => send({ type: "RETRY", online: isOnline() }),
    continueCall: () => send({ type: "CONTINUE" }),
  };
};
