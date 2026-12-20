// キャラ別の声の設定 API（RIT-210）。v2_character_voice に 1 行。voice_type が NULL・行が無い時は
// 「まだ決めていない」とし、はじめの声を返す。話者の番号は持たない（合成の時に声の種類から引く）。
import { canAccessCharacter } from "./character-access";
import { getPlatform } from "./platform";
import {
  DEFAULT_STEP,
  defaultVoiceChoice,
  scalesFor,
  VOICE_TYPES,
  voiceChoiceSchema,
  type VoiceChoice,
  type VoiceType,
} from "./voice-presets";

const json = (status: number, body: Record<string, unknown>): Response =>
  Response.json(body, { status });

export type StoredVoice = VoiceChoice & { isDecided: boolean; updatedAt: number | null };

type VoiceRow = {
  voice_type: string | null;
  speed_step: number | null;
  pitch_step: number | null;
  intonation_step: number | null;
  updated_at: number | null;
};

const isVoiceType = (value: string | null): value is VoiceType =>
  value !== null && (VOICE_TYPES as readonly string[]).includes(value);

const stepOf = (value: number | null): number =>
  typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 5
    ? value
    : DEFAULT_STEP;

// 声の設定を読む。前の実装で作られた行（voice_type が NULL）も「決めていない」に倒す。
export const readStoredVoice = async (
  db: D1Database,
  characterId: string,
): Promise<StoredVoice> => {
  const row = await db
    .prepare(
      "SELECT voice_type, speed_step, pitch_step, intonation_step, updated_at FROM v2_character_voice WHERE character_id = ?",
    )
    .bind(characterId)
    .first<VoiceRow>();
  if (!row || !isVoiceType(row.voice_type)) {
    return { ...defaultVoiceChoice(), isDecided: false, updatedAt: null };
  }
  return {
    voiceType: row.voice_type,
    speedStep: stepOf(row.speed_step),
    pitchStep: stepOf(row.pitch_step),
    intonationStep: stepOf(row.intonation_step),
    isDecided: true,
    updatedAt: row.updated_at,
  };
};

// 本文は文字で受けて自分で読む。JSON でない本文で 500 にせず 400 を返すため。
export const readJsonBody = async (request: Request): Promise<unknown> => {
  try {
    return JSON.parse(await request.text());
  } catch {
    return undefined;
  }
};

export const handleVoiceGet = async (characterId: string): Promise<Response> => {
  const { env } = await getPlatform();
  if (!(await canAccessCharacter(env.DB, characterId))) return json(404, { error: "not_found" });
  return json(200, await readStoredVoice(env.DB, characterId));
};

export const handleVoicePut = async (characterId: string, request: Request): Promise<Response> => {
  const { env } = await getPlatform();
  if (!(await canAccessCharacter(env.DB, characterId))) return json(404, { error: "not_found" });
  const parsed = voiceChoiceSchema.safeParse(await readJsonBody(request));
  if (!parsed.success) return json(400, { error: "invalid_body" });
  const choice = parsed.data;
  const scales = scalesFor(choice);
  // 古い列（engine・speaker_id・speed・pitch・intonation）は NOT NULL なので、段から決まる値を書く。
  // 話者は合成の時に声の種類から引くので、ここでは空にする（presets の無い環境でも保存できる）。
  await env.DB.prepare(
    `INSERT INTO v2_character_voice
       (character_id, engine, speaker_id, speed, pitch, intonation, updated_at,
        voice_type, speed_step, pitch_step, intonation_step)
     VALUES (?, 'voicevox', '', ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(character_id) DO UPDATE SET
       engine = excluded.engine, speaker_id = excluded.speaker_id,
       speed = excluded.speed, pitch = excluded.pitch, intonation = excluded.intonation,
       updated_at = excluded.updated_at, voice_type = excluded.voice_type,
       speed_step = excluded.speed_step, pitch_step = excluded.pitch_step,
       intonation_step = excluded.intonation_step`,
  )
    .bind(
      characterId,
      scales.speedScale,
      scales.pitchScale,
      scales.intonationScale,
      Date.now(),
      choice.voiceType,
      choice.speedStep,
      choice.pitchStep,
      choice.intonationStep,
    )
    .run();
  return json(200, await readStoredVoice(env.DB, characterId));
};

// 「元に戻す」で前が「決めていない」だった時に使う。行が無くても 200。
export const handleVoiceDelete = async (characterId: string): Promise<Response> => {
  const { env } = await getPlatform();
  if (!(await canAccessCharacter(env.DB, characterId))) return json(404, { error: "not_found" });
  await env.DB.prepare("DELETE FROM v2_character_voice WHERE character_id = ?")
    .bind(characterId)
    .run();
  return json(200, { ...defaultVoiceChoice(), isDecided: false, updatedAt: null });
};
