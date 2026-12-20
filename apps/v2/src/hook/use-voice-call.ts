// 音声通話モード（RIT-213）。聞き取り→送信→読み上げのループ。
// 聞き取りはウェブなら Web Speech API、アプリならネイティブの部品（#462 段階 3、lib/speech-input）。
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

import {
  createSpeechInput,
  SpeechInputError,
  speechInputSupported,
  type SpeechInput,
} from "../lib/speech-input";
import { setVoiceAutoplaySuppressed } from "../lib/tts";

export type VoiceCallState = "idle" | "listening" | "thinking" | "speaking";

export const voiceCallSupported = (): boolean => speechInputSupported();

// SSR と最初の hydrate では非対応にそろえ、乗った後に端末の能力を見る。
// 直接 render 中に読むとサーバー（常時非対応）とブラウザで枝が変わり hydration mismatch になる。
export const useVoiceCallSupported = (): boolean =>
  useSyncExternalStore(
    () => () => {},
    () => voiceCallSupported(),
    () => false,
  );

type AssistantMessage = { text: string; id?: string; turn?: number };

const assistantKey = (message: AssistantMessage | undefined): string | null =>
  message ? (message.id ?? `t${message.turn ?? 0}`) : null;

interface VoiceCallDeps {
  sendText: (text: string) => Promise<void>;
  latestAssistant: () => AssistantMessage | undefined;
  playVoice: (key: string, text: string) => void;
}

export const useVoiceCall = (deps: VoiceCallDeps) => {
  const [state, setState] = useState<VoiceCallState>("idle");
  // 許可が無い等で通話を止めた理由。黙って止まると押した人に分からんので見せる。
  const [error, setError] = useState<string | null>(null);
  const active = useRef(false);
  // 聞き取りの口は通話 1 本につき 1 つ。アプリの部品は端末に 1 つしか無く、作り直すと取り合う。
  const input = useRef<SpeechInput | null>(null);
  // 聞くたびに進める番号。切った後や次の回に、古い回の結果と時計を混ぜんため。
  const round = useRef(0);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const depsRef = useRef(deps);

  const setPhase = (next: VoiceCallState) => setState(next);

  const clearRetry = () => {
    if (retryTimer.current !== null) clearTimeout(retryTimer.current);
    retryTimer.current = null;
  };

  const stop = useCallback(() => {
    active.current = false;
    round.current += 1;
    clearRetry();
    input.current?.abort();
    input.current = null;
    setPhase("idle");
  }, []);

  // 自己再帰するため ref 実体＋安定ラッパの組合せにする。実体は毎レンダ後に最新化。
  const listenRef = useRef<() => void>(() => {});
  const listen = useCallback(() => listenRef.current(), []);

  const listenLater = (ms: number) => {
    clearRetry();
    retryTimer.current = setTimeout(() => {
      retryTimer.current = null;
      listenRef.current();
    }, ms);
  };

  const respond = async (transcript: string, current: number) => {
    setPhase("thinking");
    // 送信前の返答を覚えておく。失敗時に sendText が解けても古い返事を読み直さんため。
    const beforeKey = assistantKey(depsRef.current.latestAssistant());
    await depsRef.current.sendText(transcript);
    if (!active.current || round.current !== current) return;
    const last = depsRef.current.latestAssistant();
    const lastKey = assistantKey(last);
    if (last && lastKey !== beforeKey) {
      setPhase("speaking");
      depsRef.current.playVoice(`call-${Date.now()}`, last.text);
      // 再生完了は onPlaybackEnded 経由で listen へ戻る。
    } else {
      listenRef.current();
    }
  };

  const listenBody = () => {
    if (!active.current) return;
    clearRetry();
    const speech = input.current ?? createSpeechInput();
    if (!speech) {
      setError(new SpeechInputError("unsupported").message);
      stop();
      return;
    }
    input.current = speech;
    round.current += 1;
    const current = round.current;
    setPhase("listening");
    speech.listen().then(
      (transcript) => {
        if (!active.current || round.current !== current) return;
        if (!transcript) {
          // 聞き取れずに区切っただけなので、少し置いて聞き直す。
          listenLater(300);
          return;
        }
        void respond(transcript, current);
      },
      (failure: unknown) => {
        if (!active.current || round.current !== current) return;
        if (failure instanceof SpeechInputError) {
          setError(failure.message);
          stop();
          return;
        }
        listenLater(800);
      },
    );
  };

  useEffect(() => {
    depsRef.current = deps;
    listenRef.current = listenBody;
  });

  // TTS 再生が終わったらマイクへ戻る（ChatView 側の playVoice onEnded から呼ばれる）。
  const onPlaybackEnded = useCallback(() => {
    if (active.current) listen();
  }, [listen]);

  const start = useCallback(() => {
    if (active.current) return;
    active.current = true;
    setError(null);
    listen();
  }, [listen]);

  // 通話中は通常の自動再生を抑止（通話ループ側が再生を握る）。
  useEffect(() => {
    setVoiceAutoplaySuppressed(
      state === "listening" || state === "thinking" || state === "speaking",
    );
  }, [state]);

  useEffect(
    () => () => {
      active.current = false;
      round.current += 1;
      if (retryTimer.current !== null) clearTimeout(retryTimer.current);
      input.current?.abort();
      setVoiceAutoplaySuppressed(false);
    },
    [],
  );

  return { state, error, start, stop, onPlaybackEnded };
};
