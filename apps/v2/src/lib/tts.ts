// TTS クライアント（RIT-211/212）。レイヤ毎に声色を変えて合成し、順に再生する。
// タグ自体は読み上げない（レイヤ分割で本文だけ残る）。
// サーバの /api/tts は音声エンジン（VOICEVOX 系）が env で指定されている時だけ
// 応答する。Workers 上では localhost エンジンへ届かんので、本番では基本ブラウザ
// 内蔵 TTS（Web Speech API。v1 と同じ方式）へ倒す。アプリの中では端末の読み上げ部品を使う
// （#462 段階 3）。Android の WebView には Web Speech API の読み上げが無いため。
import type { TextToSpeechPlugin } from "@capacitor-community/text-to-speech";
import { registerPlugin } from "@capacitor/core";

import { messageLayers } from "./message-layers";
import { nativePluginAvailable } from "./native-platform";

// レイヤ分割に失敗した時の保険としてタグ剥がしも残す。
const stripTags = (text: string): string => text.replace(/<[^>]*>/g, "").trim();

// 読み終えたか、声を出せずに終わったか。通話は「声を出せませんでした」を分けて見せる。
export type VoiceResult = "ended" | "failed";

type ClipEnded = (result: VoiceResult) => void;

interface Clip {
  play: () => Promise<void>;
  stop: () => void;
}

// サーバ合成が一度失敗したら短時間は再試行せず、各レイヤ往復の無駄を省く。
// エンジンが後から立ち上がった場合もこの秒数で自動復帰する。
const SERVER_TTS_RETRY_MS = 30_000;
let serverTtsDownUntil = 0;

const notConfigured = async (res: Response): Promise<boolean> => {
  if (res.status === 501) return true;
  const body: unknown = await res.json().catch(() => null);
  return (
    typeof body === "object" &&
    body !== null &&
    "error" in body &&
    body.error === "tts_not_configured"
  );
};

const requestServerClip = async (
  characterId: string,
  text: string,
  onEnded: ClipEnded,
): Promise<Clip | null> => {
  if (Date.now() < serverTtsDownUntil) return null;
  let res: Response;
  try {
    res = await fetch("/api/tts", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ characterId, text: stripTags(text).slice(0, 500) }),
    });
  } catch {
    serverTtsDownUntil = Date.now() + SERVER_TTS_RETRY_MS;
    return null;
  }
  if (!res.ok) {
    // tts_not_configured = サーバに読み上げ機が置かれていない（本番の今の状態、RIT-210）。
    // 以後このセッションでは /api/tts を叩かず端末の読み上げへ直行する。届かない・失敗・打ち切り
    // だけがクールダウン再試行の対象（手元の読み上げ機を後から起動した時を拾うため）。
    // 400・404（空の文・見えない子）はこの文だけの事なので、次の文はまたサーバへ投げる。
    if (await notConfigured(res)) serverTtsDownUntil = Number.POSITIVE_INFINITY;
    else if (res.status >= 500) serverTtsDownUntil = Date.now() + SERVER_TTS_RETRY_MS;
    return null;
  }
  const url = URL.createObjectURL(await res.blob());
  const audio = new Audio(url);
  let done = false;
  const end = (result: VoiceResult) => {
    if (done) return;
    done = true;
    URL.revokeObjectURL(url);
    onEnded(result);
  };
  audio.onended = () => end("ended");
  // 鳴らし始めた後の失敗も知らせる。知らせないと通話が「話しています」のまま止まる。
  audio.onerror = () => end("failed");
  return {
    play: () => audio.play(),
    stop: () => {
      done = true;
      audio.pause();
      URL.revokeObjectURL(url);
    },
  };
};

// macOS/iOS の日本語女性ボイス優先順位（v1 の use-speech-synthesis と同じ系統）。
const JA_VOICE_PREFERENCE = [/kyoko/i, /o-ren/i, /nanami/i, /sayaka/i, /mei-jia/i, /haruka/i];

const pickJaVoice = (): SpeechSynthesisVoice | null => {
  const ja = speechSynthesis
    .getVoices()
    .filter((voice) => voice.lang.replace("_", "-").startsWith("ja"));
  for (const pattern of JA_VOICE_PREFERENCE) {
    const hit = ja.find((v) => pattern.test(v.name) || pattern.test(v.voiceURI));
    if (hit) return hit;
  }
  return ja[0] ?? null;
};

// ブラウザ内蔵 TTS。iOS Safari は自然終了で onend が来ないことがあるので
// speaking 監視の watchdog を併用する（v1 と同じ対策）。
const browserClip = (text: string, onEnded: ClipEnded): Clip | null => {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return null;
  const utterance = new SpeechSynthesisUtterance(stripTags(text).slice(0, 500));
  utterance.lang = "ja-JP";
  const voice = pickJaVoice();
  if (voice) utterance.voice = voice;
  let finished = false;
  let watchdog: ReturnType<typeof setInterval> | null = null;
  const finish = (result: VoiceResult) => {
    if (finished) return;
    finished = true;
    if (watchdog !== null) clearInterval(watchdog);
    onEnded(result);
  };
  utterance.onend = () => finish("ended");
  utterance.onerror = () => finish("failed");
  return {
    play: () => {
      speechSynthesis.speak(utterance);
      watchdog = setInterval(() => {
        if (!speechSynthesis.speaking && !speechSynthesis.pending) finish("ended");
      }, 500);
      return Promise.resolve();
    },
    stop: () => {
      finished = true;
      if (watchdog !== null) clearInterval(watchdog);
      speechSynthesis.cancel();
    },
  };
};

// 部品の入口は読み込んだだけで window に触り、Workers の SSR で全ページが落ちる。
// 呼び口だけを作り、部品の JavaScript は読み込まない（アプリの中では呼び口が本体へつながる）。
const TextToSpeech = registerPlugin<TextToSpeechPlugin>("TextToSpeech");

// アプリの読み上げ。speak は読み終えた時に解決する。
const nativeClip = (text: string, onEnded: ClipEnded): Clip | null => {
  if (!nativePluginAvailable("TextToSpeech")) return null;
  let started = false;
  let finished = false;
  const finish = (result: VoiceResult) => {
    if (finished) return;
    finished = true;
    onEnded(result);
  };
  return {
    play: () => {
      started = true;
      void TextToSpeech.speak({
        text: stripTags(text).slice(0, 500),
        lang: "ja-JP",
      }).then(
        () => finish("ended"),
        () => finish("failed"),
      );
      return Promise.resolve();
    },
    stop: () => {
      // 端末の読み上げは 1 つを共有する。まだ鳴らしていない札を止める時に stop を呼ぶと、
      // 後から鳴り始めた別の台詞まで止めてしまうので、鳴らした札だけが止める。
      const speaking = started && !finished;
      finished = true;
      if (speaking) void TextToSpeech.stop().catch(() => {});
    },
  };
};

const requestVoiceClip = (
  characterId: string,
  text: string,
  onEnded: ClipEnded,
): Promise<Clip | null> =>
  requestServerClip(characterId, text, onEnded).then(
    (clip) => clip ?? nativeClip(text, onEnded) ?? browserClip(text, onEnded),
  );

export interface VoicePlayback {
  stop: () => void;
}

// 読み上げる台詞のレイヤ（描写・心の声は音声にしない）。
const spokenLayers = (text: string) =>
  messageLayers(text, false).filter(
    (layer) => layer.kind === "dialogue" && layer.text.trim().length > 0,
  );

// 通話の画面に出す台詞。読み上げる分と同じ物だけを見せる。台詞が無ければ null。
export const spokenText = (text: string): string | null => {
  const lines = spokenLayers(text).map((layer) => stripTags(layer.text));
  return lines.length > 0 ? lines.join("\n") : null;
};

// 台詞の層ごとに /api/tts で合成し、順に再生する。
// 読み上げるのは台詞だけ。途中で stop() されたら次の合成へ進まず、onEnded も呼ばない。
// 合成できない・鳴らせない時はその場で "failed" で終える。
export const playVoiceText = (
  characterId: string,
  text: string,
  onEnded: (result: VoiceResult) => void,
): VoicePlayback => {
  const layers = spokenLayers(text);
  let stopped = false;
  let finished = false;
  let current: Clip | null = null;
  // 鳴らせなかった知らせ（error と play の失敗）が両方来ても、終わりは 1 度だけ伝える。
  const finish = (result: VoiceResult) => {
    if (finished) return;
    finished = true;
    current = null;
    onEnded(result);
  };
  const playNext = async (index: number) => {
    if (stopped) return;
    if (index >= layers.length) {
      finish("ended");
      return;
    }
    try {
      const layer = layers[index];
      const clip = await requestVoiceClip(characterId, layer.text, (result) =>
        result === "failed" ? finish("failed") : void playNext(index + 1),
      );
      if (stopped) {
        clip?.stop();
        return;
      }
      if (!clip) {
        finish("failed");
        return;
      }
      current = clip;
      await clip.play();
    } catch {
      finish("failed");
    }
  };
  void playNext(0);
  return {
    stop: () => {
      stopped = true;
      current?.stop();
      current = null;
    },
  };
};

// 通話モード中は通常の自動再生を抑止する（通話ループが再生を握るため二重発話を防ぐ）。
let autoplaySuppressed = false;
export const setVoiceAutoplaySuppressed = (on: boolean): void => {
  autoplaySuppressed = on;
};

// 自動再生の設定値。失敗時は OFF 扱い（鳴らない方向へ倒す）。
export const readVoiceAutoplay = async (): Promise<boolean> => {
  if (autoplaySuppressed) return false;
  try {
    const res = await fetch("/api/settings");
    if (!res.ok) return false;
    const body: unknown = await res.json();
    return (
      typeof body === "object" &&
      body !== null &&
      "voiceAutoplay" in body &&
      (body as { voiceAutoplay?: unknown }).voiceAutoplay === true
    );
  } catch {
    return false;
  }
};
