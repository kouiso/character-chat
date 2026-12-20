// GET /api/tts/status（RIT-210）。読み上げ機に届くかを 3 秒以内に答える。
// 通話の「ここでは通話を使えません」と声の画面の判断に使う（RIT-213）。
import { getPlatform } from "./platform";
import { ttsProviderFor, type TtsStatus } from "./tts-provider";
import { presetFor, VOICE_TYPES } from "./voice-presets";

export const TTS_STATUS_TIMEOUT_MS = 3_000;

export const handleTtsStatus = async (): Promise<Response> => {
  const { env } = await getPlatform();
  // 声の種類の話者が欠けていると /api/tts は合成しないので、届いても「使えない」と答える。
  const presetsReady = VOICE_TYPES.every((type) => presetFor(env.V2_TTS_VOICE_PRESETS, type));
  const notReady: TtsStatus = { available: false, reason: "not_configured" };
  const status = presetsReady
    ? await ttsProviderFor(env).status(AbortSignal.timeout(TTS_STATUS_TIMEOUT_MS))
    : notReady;
  return Response.json(status, { headers: { "cache-control": "no-store" } });
};
