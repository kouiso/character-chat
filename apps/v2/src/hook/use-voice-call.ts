// 音声通話モード（RIT-213）。STT(Web Speech API)→送信→TTS 再生のループ。
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

import { setVoiceAutoplaySuppressed } from "../lib/tts";

export type VoiceCallState = "idle" | "listening" | "thinking" | "speaking";

// Web Speech API は型定義が無い環境があるため必要分だけ宣言する。
interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onend: (() => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

const recognitionCtor = (): SpeechRecognitionCtor | null => {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
};

export const voiceCallSupported = (): boolean => recognitionCtor() !== null;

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
  const active = useRef(false);
  const phase = useRef<VoiceCallState>("idle");
  const recognition = useRef<SpeechRecognitionLike | null>(null);
  const depsRef = useRef(deps);

  const setPhase = (next: VoiceCallState) => {
    phase.current = next;
    setState(next);
  };

  const stop = useCallback(() => {
    active.current = false;
    recognition.current?.abort();
    recognition.current = null;
    setPhase("idle");
  }, []);

  // 自己再帰するため ref 実体＋安定ラッパの組合せにする。実体は毎レンダ後に最新化。
  const listenRef = useRef<() => void>(() => {});
  const listen = useCallback(() => listenRef.current(), []);
  const listenBody = () => {
    if (!active.current) return;
    const Ctor = recognitionCtor();
    if (!Ctor) {
      stop();
      return;
    }
    const rec = new Ctor();
    rec.lang = "ja-JP";
    rec.continuous = false;
    rec.interimResults = false;
    rec.onresult = (event) => {
      const transcript = [...new Array(event.results.length).keys()]
        .map((i) => event.results[i]?.[0]?.transcript ?? "")
        .join("")
        .trim();
      if (!transcript) return;
      setPhase("thinking");
      void (async () => {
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
      })();
    };
    rec.onend = () => {
      // listening のまま切れた時だけ再起動（無音で途切れる端末対策）。
      if (active.current && phase.current === "listening") {
        try {
          rec.start();
        } catch {
          // start 済み例外は握り潰して次の onend に任せる。
        }
      }
    };
    rec.onerror = () => {
      if (active.current) setTimeout(() => listenRef.current(), 800);
    };
    recognition.current = rec;
    setPhase("listening");
    try {
      rec.start();
    } catch {
      setTimeout(() => listenRef.current(), 300);
    }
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
      recognition.current?.abort();
      setVoiceAutoplaySuppressed(false);
    },
    [],
  );

  return { state, start, stop, onPlaybackEnded };
};
