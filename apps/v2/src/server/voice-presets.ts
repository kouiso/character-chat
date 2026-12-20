// 声の種類と 5 段のつまみ（RIT-210、板 Voice）。画面は段だけを持ち、合成の値はここで決める。
// 値は RIT-210 の「もと未決 4」の既定の案。VOICEVOX が受け付ける範囲の中で隣の段と聞き分けられる幅。
import { TONES } from "@v2/judge";
import { z } from "zod";

export const VOICE_TYPES = ["calm", "soft", "bright", "low", "crisp"] as const;
export type VoiceType = (typeof VOICE_TYPES)[number];

// まだ声を決めていない子は、はじめの声（落ち着いた・全部ふつう）で話す。
export const DEFAULT_VOICE_TYPE: VoiceType = "calm";
export const DEFAULT_STEP = 3;

export const voiceStepSchema = z.number().int().min(1).max(5);

export const voiceChoiceSchema = z
  .object({
    voiceType: z.enum(VOICE_TYPES),
    speedStep: voiceStepSchema,
    pitchStep: voiceStepSchema,
    intonationStep: voiceStepSchema,
  })
  .strict();

export type VoiceChoice = z.infer<typeof voiceChoiceSchema>;

export const defaultVoiceChoice = (): VoiceChoice => ({
  voiceType: DEFAULT_VOICE_TYPE,
  speedStep: DEFAULT_STEP,
  pitchStep: DEFAULT_STEP,
  intonationStep: DEFAULT_STEP,
});

const SPEED_SCALE = [0.8, 0.9, 1.0, 1.1, 1.2] as const;
const PITCH_SCALE = [-0.06, -0.03, 0, 0.03, 0.06] as const;
const INTONATION_SCALE = [0.7, 0.85, 1.0, 1.15, 1.3] as const;

const scaleAt = (table: readonly number[], step: number): number =>
  table[Math.min(Math.max(Math.round(step), 1), 5) - 1] ?? table[2] ?? 1;

export interface VoiceScales {
  speedScale: number;
  pitchScale: number;
  intonationScale: number;
}

export const scalesFor = (choice: VoiceChoice): VoiceScales => ({
  speedScale: scaleAt(SPEED_SCALE, choice.speedStep),
  pitchScale: scaleAt(PITCH_SCALE, choice.pitchStep),
  intonationScale: scaleAt(INTONATION_SCALE, choice.intonationStep),
});

export const VOICE_ENGINES = ["voicevox", "aivisspeech"] as const;
export type VoiceEngine = (typeof VOICE_ENGINES)[number];

const presetSchema = z.object({
  engine: z.enum(VOICE_ENGINES).default("voicevox"),
  speakerId: z.string().min(1).max(64),
  // 声の調子ごとの別の話者（RIT-212）。VOICEVOX の 1 人の話者が持つ「ささやき」などの型は
  // 別の番号なので、差分だけでは出せない声をここで選ぶ。無い調子は speakerId に差分を当てる。
  toneSpeakers: z.partialRecord(z.enum(TONES), z.string().min(1).max(64)).optional(),
});

export type VoicePreset = z.infer<typeof presetSchema>;

const presetsSchema = z.record(z.string(), presetSchema);

// 声の種類→話者（wrangler の V2_TTS_VOICE_PRESETS、JSON の文字列）。話者は読み上げ機に入っている
// 話者から持ち主が選ぶ（RIT-210 未決 2）。読めない・その種類が欠けている時は null（合成しない）。
export const presetFor = (raw: string | undefined, voiceType: VoiceType): VoicePreset | null => {
  if (!raw?.trim()) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  const presets = presetsSchema.safeParse(parsed);
  if (!presets.success) return null;
  return presets.data[voiceType] ?? null;
};
