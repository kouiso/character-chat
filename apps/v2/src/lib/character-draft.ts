import { z } from "zod";

// 未完成・上限超過の入力も、保存エラー後に端末から復元できるようにする。
const draftContentSchema = z.object({
  name: z.string(),
  tagline: z.string().default(""),
  openingScenes: z.array(z.string()).default([]),
  lookHair: z.string().default(""),
  lookEyes: z.string().default(""),
  lookBody: z.string().default(""),
  lookOutfit: z.string().default(""),
  bio: z.string(),
  personality: z.string(),
  speechStyle: z.string(),
  appearance: z.string(),
  background: z.string(),
  worldSetting: z.string(),
  prologue: z.string(),
  greeting: z.string(),
  privateNotes: z.string(),
  // 追加前の下書きを捨てんよう、無い場合は初期値で復元する。
  userCallName: z.string().default(""),
  userRelationship: z.string().default(""),
  memoryInstruction: z.string().default(""),
  memoryKinds: z.array(z.enum(["fact", "preference"])).default(["fact", "preference"]),
  tags: z.array(z.string()),
  voiceRef: z.string().nullable(),
  avatarRef: z.string().nullable(),
  visibility: z.enum(["private", "shared", "public"]),
  legacyReconstructed: z.literal(true).optional(),
});
const draftSchema = z.object({
  schemaVersion: z.literal(1),
  expectedRevision: z.number().int().nonnegative(),
  content: draftContentSchema,
  // まだ作っていない子の作成 ID。読み込み直した後の保存でも同じ子になるように残す
  createId: z.uuid().optional(),
  // 札にする前の下書きだけが持つ。今の形では書かない。
  tagsText: z.string().optional(),
});
export type CharacterDraft = z.infer<typeof draftSchema>;

export const characterDraftKey = (ownerUserId: string, characterId?: string): string =>
  `v2-character-draft:${encodeURIComponent(ownerUserId)}:${encodeURIComponent(characterId ?? "new")}`;

export const readCharacterDraft = (key: string): CharacterDraft | null => {
  const raw = localStorage.getItem(key);
  if (!raw) return null;
  try {
    const result = draftSchema.safeParse(JSON.parse(raw));
    return result.success ? result.data : null;
  } catch {
    return null;
  }
};

// 新しい子の入力欄の初期値。おまかせの下書きもここへ重ねて、確認画面と同じ形で復元させる。
export const EMPTY_CHARACTER_CONTENT: CharacterDraft["content"] = {
  name: "",
  tagline: "",
  openingScenes: [],
  lookHair: "",
  lookEyes: "",
  lookBody: "",
  lookOutfit: "",
  bio: "",
  personality: "",
  speechStyle: "",
  appearance: "",
  background: "",
  worldSetting: "",
  prologue: "",
  greeting: "",
  privateNotes: "",
  userCallName: "",
  userRelationship: "",
  memoryInstruction: "",
  memoryKinds: ["fact", "preference"],
  tags: [],
  voiceRef: null,
  avatarRef: null,
  visibility: "private",
};

export type GeneratedCharacterFields = Pick<
  CharacterDraft["content"],
  "name" | "bio" | "personality" | "speechStyle" | "greeting"
> & {
  prologue?: string;
};

// 確認画面（CharacterForm）は端末の下書きを最優先で復元するので、生成結果は下書きとして書く。
export const writeGeneratedCharacterDraft = (
  key: string,
  generated: GeneratedCharacterFields,
): void => {
  const draft: CharacterDraft = {
    schemaVersion: 1,
    expectedRevision: 0,
    content: { ...EMPTY_CHARACTER_CONTENT, ...generated },
  };
  localStorage.setItem(key, JSON.stringify(draft));
};
