// 会話の名前の一覧。削除の確かめで「何が消えるか」を名指しするために使う。
import { conversationDisplayTitle } from "../lib/conversation-meta";

export type ConversationListItem = { id: string; name: string; updatedAt: number };

// 名前はメニュー・ホーム・アルバムと同じ決め方にする（同じ会話が画面で別の名前にならないように）
export const listCharacterConversations = async (
  db: D1Database,
  characterId: string,
  userId: string,
): Promise<ConversationListItem[]> => {
  const { results } = await db
    .prepare(
      "SELECT conv.id, conv.title, conv.created_at AS createdAt, conv.updated_at AS updatedAt, " +
        "c.name AS characterName " +
        "FROM v2_conversation conv LEFT JOIN character c ON c.id = conv.character_id " +
        "WHERE conv.character_id = ? AND conv.user_id = ? ORDER BY conv.updated_at DESC",
    )
    .bind(characterId, userId)
    .all<{
      id: string;
      title: string;
      createdAt: number;
      updatedAt: number;
      characterName: string | null;
    }>();
  return (results ?? []).map((row) => ({
    id: row.id,
    name: conversationDisplayTitle(row.title, row.characterName ?? "削除された子", row.createdAt),
    updatedAt: row.updatedAt,
  }));
};
