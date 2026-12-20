// GET /api/tts/status（RIT-210）。読み上げ機に届くかを 3 秒以内に答える。
// 通話の「ここでは通話を使えません」と声の画面の判断に使う（RIT-213）。
import { getPlatform } from "./platform";
import { deadlineSignal, ttsProviderFor, type TtsStatus } from "./tts-provider";
import { presetFor, VOICE_TYPES } from "./voice-presets";

export const TTS_STATUS_TIMEOUT_MS = 3_000;

export const handleTtsStatus = async (): Promise<Response> => {
  const { env } = await getPlatform();
  // 声の種類の話者が欠けていると /api/tts は合成しないので、届いても「使えない」と答える。
  // 届くかは、話者が使う読み上げ機ごとに確かめる（合成が選ぶ接続先と揃える）。
  const presets = VOICE_TYPES.map((type) => presetFor(env.V2_TTS_VOICE_PRESETS, type));
  const engines = presets.flatMap((preset) => (preset === null ? [] : [preset.engine]));
  const notReady: TtsStatus = { available: false, reason: "not_configured" };
  const status =
    engines.length === presets.length
      ? await ttsProviderFor(env).status(engines, deadlineSignal(TTS_STATUS_TIMEOUT_MS))
      : notReady;
  return Response.json(status, { headers: { "cache-control": "no-store" } });
};
