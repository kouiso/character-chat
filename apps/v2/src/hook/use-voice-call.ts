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

interface VoiceCallDeps {
  sendText: (text: string) => Promise<void>;
  latestAssistant: () => { text: string; id?: string; turn?: number } | undefined;
  playVoice: (key: string, text: string) => void;
}

export const useVoiceCall = (deps: VoiceCallDeps) => {
  const [state, setState] = useState<VoiceCallState>("idle");
  // 許可が無い等で通話を止めた理由。黙って止まると押した人に分からんので見せる。
  const [error, setError] = useState<string | null>(null);
  const active = useRef(false);
  const input = useRef<SpeechInput | null>(null);
  const depsRef = useRef(deps);

  const setPhase = (next: VoiceCallState) => setState(next);

  const stop = useCallback(() => {
    active.current = false;
    input.current?.abort();
    input.current = null;
    setPhase("idle");
  }, []);

  // 自己再帰するため ref 実体＋安定ラッパの組合せにする。実体は毎レンダ後に最新化。
  const listenRef = useRef<() => void>(() => {});
  const listen = useCallback(() => listenRef.current(), []);

  const respond = async (transcript: string) => {
    setPhase("thinking");
    // 送信前の返答を覚えておく。失敗時に sendText が解けても古い返事を読み直さんため。
    const before = depsRef.current.latestAssistant();
    const beforeKey = before ? (before.id ?? `t${before.turn ?? 0}`) : null;
    await depsRef.current.sendText(transcript);
    if (!active.current) return;
    const last = depsRef.current.latestAssistant();
    const lastKey = last ? (last.id ?? `t${last.turn ?? 0}`) : null;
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
    const next = createSpeechInput();
    if (!next) {
      setError(new SpeechInputError("unsupported").message);
      stop();
      return;
    }
    input.current = next;
    setPhase("listening");
    next.listen().then(
      (transcript) => {
        if (!active.current || input.current !== next) return;
        input.current = null;
        if (!transcript) {
          // 聞き取れずに区切っただけなので、少し置いて聞き直す。
          setTimeout(() => listenRef.current(), 300);
          return;
        }
        void respond(transcript);
      },
      (failure: unknown) => {
        if (!active.current || input.current !== next) return;
        input.current = null;
        if (failure instanceof SpeechInputError) {
          setError(failure.message);
          stop();
          return;
        }
        setTimeout(() => listenRef.current(), 800);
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
      input.current?.abort();
      setVoiceAutoplaySuppressed(false);
    },
    [],
  );

  return { state, error, start, stop, onPlaybackEnded };
};
