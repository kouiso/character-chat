// 読み上げの API（RIT-210）。キャラの声の設定（試し聞きの時は送られた値）を合成の値と話者に直し、
// 読み上げ機へ中継する。失敗は理由ごとに符号を分け、画面が「声を出せませんでした」を出せるようにする。
import { TONES, type Tone } from "@v2/judge";
import { z } from "zod";

import { readJsonBody, readStoredVoice } from "./api-voice";
import { canAccessCharacter } from "./character-access";
import { getPlatform } from "./platform";
import { deadlineSignal, TtsFailure, ttsProviderFor, type TtsFailureCode } from "./tts-provider";
import { applyToneDelta } from "./tts-tone";
import {
  presetFor,
  scalesFor,
  voiceChoiceSchema,
  type VoicePreset,
  type VoiceScales,
} from "./voice-presets";

const json = (status: number, body: Record<string, unknown>): Response =>
  Response.json(body, { status });

// strict にしない: 古い画面の JS（PWA の控え）が送る layer は黙って捨てて合成する。
// 400 にすると、読み直すまで声が出ず利用者に失敗を見せる（RIT-212 もと未決 3）。
const ttsBodySchema = z.object({
  characterId: z.string().min(1).max(64),
  text: z.string().min(1).max(500),
  tone: z.enum(TONES).optional(),
  // 試し聞きは保存の前の値で鳴らす。
  preview: voiceChoiceSchema.optional(),
});

// 合成を打ち切る長さ（RIT-210 もと未決 3）。
export const TTS_TIMEOUT_MS = 15_000;

// 届かない（fetch が投げた）は 503。読み上げ機が答えて失敗した 502 と分ける（RIT-210 の API の表）。
const FAILURE_STATUS: Record<TtsFailureCode, number> = {
  tts_not_configured: 503,
  tts_engine_failed: 502,
  tts_timeout: 504,
  tts_unreachable: 503,
};

// 札は読み上げない。クライアントも剥がすが、サーバでも剥がして札の名前を声にしない。
const stripTags = (text: string): string => text.replace(/<[^>]*>/g, "").trim();

// 調子の別の話者が在る時は、その話者の型が調子そのものなので差分は重ねない（重ねると
// ささやきの型をさらに抑揚 0.7 倍にする等、二重に効く）。無い時は同じ話者に差分を当てる（RIT-212 FR-8）。
const voiceForTone = (
  preset: VoicePreset,
  scales: VoiceScales,
  tone: Tone | undefined,
): VoiceScales & { speakerId: string } => {
  const toneSpeaker = tone ? preset.toneSpeakers?.[tone] : undefined;
  if (toneSpeaker) return { speakerId: toneSpeaker, ...scales };
  return { speakerId: preset.speakerId, ...applyToneDelta(scales, tone) };
};

// POST /api/tts → audio/wav
export const handleTtsRequest = async (request: Request): Promise<Response> => {
  const parsed = ttsBodySchema.safeParse(await readJsonBody(request));
  if (!parsed.success) return json(400, { error: "invalid_body" });
  const { characterId, tone, preview } = parsed.data;
  const text = stripTags(parsed.data.text);
  if (!text) return json(400, { error: "empty_text" });
  const { env } = await getPlatform();
  if (!(await canAccessCharacter(env.DB, characterId))) return json(404, { error: "not_found" });
  const choice = preview ?? (await readStoredVoice(env.DB, characterId));
  const preset = presetFor(env.V2_TTS_VOICE_PRESETS, choice.voiceType);
  if (preset === null) return json(503, { error: "tts_not_configured" });
  try {
    return await ttsProviderFor(env).synthesize(
      { text, engine: preset.engine, tone, ...voiceForTone(preset, scalesFor(choice), tone) },
      deadlineSignal(TTS_TIMEOUT_MS),
    );
  } catch (error) {
    const code = error instanceof TtsFailure ? error.code : "tts_engine_failed";
    return json(FAILURE_STATUS[code], { error: code });
  }
};
