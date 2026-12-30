// 会話の名前の一覧。削除の確かめで「何が消えるか」を名指しするために使う。
import { z } from "zod";

export type ConversationListItem = { id: string; name: string; updatedAt: number };

const sceneSchema = z.object({ time: z.string().catch(""), location: z.string().catch("") });

const sceneName = (ledgerJson: string | null): string => {
  if (!ledgerJson) return "";
  try {
    const scene = sceneSchema.parse(JSON.parse(ledgerJson));
    return [scene.time, scene.location].filter(Boolean).join("・");
  } catch {
    // 壊れた台帳は名無し扱いにする。削除の確かめを止めない
    return "";
  }
};

// 名前は、付けた題 → 会話の上に出ている場面 → 「{子}との会話」の順
export const listCharacterConversations = async (
  db: D1Database,
  characterId: string,
  userId: string,
): Promise<ConversationListItem[]> => {
  const { results } = await db
    .prepare(
      "SELECT conv.id, conv.title, conv.updated_at AS updatedAt, c.name AS characterName, " +
        "(SELECT l.ledger_json FROM v2_ledger l WHERE l.conversation_id = conv.id " +
        "ORDER BY l.turn DESC LIMIT 1) AS ledgerJson " +
        "FROM v2_conversation conv LEFT JOIN character c ON c.id = conv.character_id " +
        "WHERE conv.character_id = ? AND conv.user_id = ? ORDER BY conv.updated_at DESC",
    )
    .bind(characterId, userId)
    .all<{
      id: string;
      title: string;
      updatedAt: number;
      characterName: string | null;
      ledgerJson: string | null;
    }>();
  return (results ?? []).map((row) => ({
    id: row.id,
    name:
      row.title || sceneName(row.ledgerJson) || `${row.characterName ?? "削除された子"}との会話`,
    updatedAt: row.updatedAt,
  }));
};
