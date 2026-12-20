// 読み上げ機の口（RIT-210）。どこで声を作るかは V2_TTS_PROVIDER で切り替える。
// voicevox: VOICEVOX 互換 API（AivisSpeech も同じ形）。none: 合成しない（本番は読み上げ機の置き場が
// 決まるまでこれ。画面は「声を出せませんでした」を出す）。有料の API を足す時は口を 1 つ足すだけにする。
import type { Tone } from "@v2/judge";

import type { VoiceEngine, VoiceScales } from "./voice-presets";

export interface SynthesizeInput extends VoiceScales {
  text: string;
  engine: VoiceEngine;
  speakerId: string;
  // 声の調子は RIT-212 が差分を当てる。この口では受けて渡すだけ。
  tone?: Tone;
}

export type TtsUnavailableReason = "not_configured" | "unreachable" | "engine_failed";

export type TtsStatus = { available: true } | { available: false; reason: TtsUnavailableReason };

// 合成の失敗。code は /api/tts の答えの error にそのまま使う。
export type TtsFailureCode =
  | "tts_not_configured"
  | "tts_engine_failed"
  | "tts_timeout"
  | "tts_unreachable";

export class TtsFailure extends Error {
  readonly code: TtsFailureCode;
  constructor(code: TtsFailureCode) {
    super(code);
    this.name = "TtsFailure";
    this.code = code;
  }
}

export interface TtsProvider {
  synthesize: (input: SynthesizeInput, signal: AbortSignal) => Promise<Response>;
  status: (signal: AbortSignal) => Promise<TtsStatus>;
}

export interface TtsEnv {
  V2_TTS_PROVIDER?: string;
  V2_TTS_VOICEVOX_URL?: string;
  V2_TTS_AIVIS_URL?: string;
  V2_TTS_ACCESS_CLIENT_ID?: string;
  V2_TTS_ACCESS_CLIENT_SECRET?: string;
}

const noneProvider: TtsProvider = {
  synthesize: async () => {
    throw new TtsFailure("tts_not_configured");
  },
  status: async () => ({ available: false, reason: "not_configured" }),
};

// 空の接続先は「無い」と同じ。localhost の既定値は持たない（Workers では Worker 自身を指し、
// 本番で届かない fetch が走り続けるため）。手元で使う時は wrangler の開発用の値に書く。
const baseUrlOf = (env: TtsEnv, engine: VoiceEngine): string | null => {
  const raw = engine === "aivisspeech" ? env.V2_TTS_AIVIS_URL : env.V2_TTS_VOICEVOX_URL;
  const url = raw?.trim();
  return url ? url.replace(/\/+$/, "") : null;
};

// 読み上げ機を Cloudflare Access の内側に置く時の鍵。在る時だけ付ける。
const accessHeaders = (env: TtsEnv): Record<string, string> =>
  env.V2_TTS_ACCESS_CLIENT_ID && env.V2_TTS_ACCESS_CLIENT_SECRET
    ? {
        "CF-Access-Client-Id": env.V2_TTS_ACCESS_CLIENT_ID,
        "CF-Access-Client-Secret": env.V2_TTS_ACCESS_CLIENT_SECRET,
      }
    : {};

const isAbort = (error: unknown): boolean =>
  error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError");

// fetch の投げ方を、打ち切り（timeout）と届かない（unreachable）に分ける。
const engineFetch = async (url: string, init: RequestInit, signal: AbortSignal) => {
  try {
    return await fetch(url, { ...init, signal });
  } catch (error) {
    throw new TtsFailure(isAbort(error) || signal.aborted ? "tts_timeout" : "tts_unreachable");
  }
};

const voicevoxProvider = (env: TtsEnv): TtsProvider => ({
  synthesize: async (input, signal) => {
    const baseUrl = baseUrlOf(env, input.engine);
    if (baseUrl === null) throw new TtsFailure("tts_not_configured");
    const headers = accessHeaders(env);
    const speaker = encodeURIComponent(input.speakerId);
    // 2 段の合成（audio_query→synthesis）。音声は毎回作り、どこにも残さない。
    const queryRes = await engineFetch(
      `${baseUrl}/audio_query?text=${encodeURIComponent(input.text)}&speaker=${speaker}`,
      { method: "POST", headers },
      signal,
    );
    if (!queryRes.ok) throw new TtsFailure("tts_engine_failed");
    const query: unknown = await queryRes.json().catch(() => null);
    if (signal.aborted) throw new TtsFailure("tts_timeout");
    if (typeof query !== "object" || query === null) throw new TtsFailure("tts_engine_failed");
    const synthRes = await engineFetch(
      `${baseUrl}/synthesis?speaker=${speaker}`,
      {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({
          ...query,
          speedScale: input.speedScale,
          pitchScale: input.pitchScale,
          intonationScale: input.intonationScale,
        }),
      },
      signal,
    );
    if (!synthRes.ok || synthRes.body === null) throw new TtsFailure("tts_engine_failed");
    return new Response(synthRes.body, {
      status: 200,
      headers: { "content-type": "audio/wav", "cache-control": "no-store" },
    });
  },
  status: async (signal) => {
    const baseUrl = baseUrlOf(env, "voicevox");
    if (baseUrl === null) return { available: false, reason: "not_configured" };
    try {
      const res = await engineFetch(`${baseUrl}/version`, { headers: accessHeaders(env) }, signal);
      void res.body?.cancel().catch(() => {});
      return res.ok ? { available: true } : { available: false, reason: "engine_failed" };
    } catch {
      return { available: false, reason: "unreachable" };
    }
  },
});

export const ttsProviderFor = (env: TtsEnv): TtsProvider =>
  env.V2_TTS_PROVIDER?.trim() === "voicevox" ? voicevoxProvider(env) : noneProvider;
