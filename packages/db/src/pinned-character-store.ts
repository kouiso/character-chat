// 「いつもの子」（#308）。欄は v2_user_settings.pinned_character_id で、ホームも同じ値を読む。
// drizzle 二重版の型衝突を避けて生 D1 で読み書きする。
export const readPinnedCharacterId = async (
  db: D1Database,
  userId: string,
): Promise<string | null> => {
  const row = await db
    .prepare("SELECT pinned_character_id FROM v2_user_settings WHERE user_id = ?")
    .bind(userId)
    .first<{ pinned_character_id: string | null }>();
  return row?.pinned_character_id ?? null;
};

export const pinCharacter = async (
  db: D1Database,
  userId: string,
  characterId: string,
  now: number,
): Promise<void> => {
  await db
    .prepare(
      "INSERT INTO v2_user_settings (user_id, pinned_character_id, updated_at) VALUES (?, ?, ?) " +
        "ON CONFLICT(user_id) DO UPDATE SET pinned_character_id = excluded.pinned_character_id, updated_at = excluded.updated_at",
    )
    .bind(userId, characterId, now)
    .run();
};

// 外すのは自分がいつもの子の時だけ。古い画面の操作で、後から選んだ別の子を外さない
export const unpinCharacter = async (
  db: D1Database,
  userId: string,
  characterId: string,
  now: number,
): Promise<void> => {
  await db
    .prepare(
      "UPDATE v2_user_settings SET pinned_character_id = NULL, updated_at = ? " +
        "WHERE user_id = ? AND pinned_character_id = ?",
    )
    .bind(now, userId, characterId)
    .run();
};
