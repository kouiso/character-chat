// 声の設定の API の口（RIT-210）。失敗は種類を分けて返し、画面が板 Voice の状態を選べるようにする。
import { z } from "zod";

export const VOICE_TYPES = ["calm", "soft", "bright", "low", "crisp"] as const;
export type VoiceType = (typeof VOICE_TYPES)[number];

export const VOICE_TYPE_LABELS: Record<VoiceType, string> = {
  calm: "落ち着いた",
  soft: "やわらかい",
  bright: "明るい",
  low: "低め",
  crisp: "はきはき",
};

const stepSchema = z.number().int().min(1).max(5);

export const voiceChoiceSchema = z.object({
  voiceType: z.enum(VOICE_TYPES),
  speedStep: stepSchema,
  pitchStep: stepSchema,
  intonationStep: stepSchema,
});
export type VoiceChoice = z.infer<typeof voiceChoiceSchema>;

export const storedVoiceSchema = voiceChoiceSchema.extend({
  isDecided: z.boolean(),
  updatedAt: z.number().nullable(),
});
export type StoredVoice = z.infer<typeof storedVoiceSchema>;

// 通信が無い・届かない（fetch が投げた）と、サーバが断ったを分ける。
export class VoiceRequestError extends Error {
  readonly offline: boolean;
  constructor(offline: boolean, message: string) {
    super(message);
    this.name = "VoiceRequestError";
    this.offline = offline;
  }
}

const voiceUrl = (characterId: string): string =>
  `/api/characters/${encodeURIComponent(characterId)}/voice`;

const request = async (url: string, init?: RequestInit): Promise<Response> => {
  if (typeof navigator !== "undefined" && !navigator.onLine) {
    throw new VoiceRequestError(true, "offline");
  }
  try {
    return await fetch(url, init);
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    throw new VoiceRequestError(true, "network");
  }
};

const readStored = async (res: Response): Promise<StoredVoice> => {
  if (!res.ok) throw new VoiceRequestError(false, `voice ${res.status}`);
  return storedVoiceSchema.parse(await res.json());
};

export const getVoice = async (characterId: string): Promise<StoredVoice> =>
  readStored(await request(voiceUrl(characterId)));

export const putVoice = async (characterId: string, choice: VoiceChoice): Promise<StoredVoice> =>
  readStored(
    await request(voiceUrl(characterId), {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(choice),
    }),
  );

export const deleteVoice = async (characterId: string): Promise<StoredVoice> =>
  readStored(await request(voiceUrl(characterId), { method: "DELETE" }));

// 試し聞きの声を作る。保存の前の値で鳴らす。
export const previewVoice = async (
  characterId: string,
  text: string,
  choice: VoiceChoice,
  signal: AbortSignal,
): Promise<Blob> => {
  const res = await request("/api/tts", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ characterId, text, preview: choice }),
    signal,
  });
  if (!res.ok) throw new VoiceRequestError(false, `tts ${res.status}`);
  return res.blob();
};

export const sameChoice = (a: VoiceChoice, b: VoiceChoice): boolean =>
  a.voiceType === b.voiceType &&
  a.speedStep === b.speedStep &&
  a.pitchStep === b.pitchStep &&
  a.intonationStep === b.intonationStep;

export const choiceOf = (stored: StoredVoice): VoiceChoice => ({
  voiceType: stored.voiceType,
  speedStep: stored.speedStep,
  pitchStep: stored.pitchStep,
  intonationStep: stored.intonationStep,
});
