// この子との画像の設定（#319、v2_character_preference）。app 側の drizzle と型が二重にならんよう生 D1 で読み書きする。
export const IMAGE_FREQUENCIES = ["low", "normal", "high"] as const;
export type ImageFrequency = (typeof IMAGE_FREQUENCIES)[number];
export type CharacterPreference = { imageMix: boolean; imageFrequency: ImageFrequency };

export const DEFAULT_CHARACTER_PREFERENCE: CharacterPreference = {
  imageMix: true,
  imageFrequency: "normal",
};

const isImageFrequency = (value: string): value is ImageFrequency =>
  IMAGE_FREQUENCIES.some((frequency) => frequency === value);

export const readCharacterPreference = async (
  d1: D1Database,
  userId: string,
  characterId: string,
): Promise<CharacterPreference> => {
  const row = await d1
    .prepare(
      "SELECT image_mix, image_frequency FROM v2_character_preference WHERE user_id = ? AND character_id = ?",
    )
    .bind(userId, characterId)
    .first<{ image_mix: number; image_frequency: string }>();
  if (!row) return { ...DEFAULT_CHARACTER_PREFERENCE };
  return {
    imageMix: row.image_mix === 1,
    imageFrequency: isImageFrequency(row.image_frequency)
      ? row.image_frequency
      : DEFAULT_CHARACTER_PREFERENCE.imageFrequency,
  };
};

export const saveCharacterPreference = async (
  d1: D1Database,
  input: CharacterPreference & { userId: string; characterId: string; now: number },
): Promise<void> => {
  await d1
    .prepare(
      `INSERT INTO v2_character_preference (user_id, character_id, image_mix, image_frequency, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(user_id, character_id) DO UPDATE SET
       image_mix = excluded.image_mix, image_frequency = excluded.image_frequency,
       updated_at = excluded.updated_at`,
    )
    .bind(input.userId, input.characterId, input.imageMix ? 1 : 0, input.imageFrequency, input.now)
    .run();
};
