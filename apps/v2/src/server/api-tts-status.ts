// GET /api/tts/status（RIT-210）。読み上げ機に届くかを 3 秒以内に答える。
// 通話の「ここでは通話を使えません」と声の画面の判断に使う（RIT-213）。
import { getPlatform } from "./platform";
import { ttsProviderFor } from "./tts-provider";

export const TTS_STATUS_TIMEOUT_MS = 3_000;

export const handleTtsStatus = async (): Promise<Response> => {
  const { env } = await getPlatform();
  const status = await ttsProviderFor(env).status(AbortSignal.timeout(TTS_STATUS_TIMEOUT_MS));
  return Response.json(status, { headers: { "cache-control": "no-store" } });
};
