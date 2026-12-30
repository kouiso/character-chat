// 会話の名前と「ふたりの関係」の読み書き。必ず持ち主とキャラで絞る。
import { and, eq } from "drizzle-orm";

import { v2ConversationTable } from "./v2-schema";

import type { V2Db } from "./client";

export type ConversationKey = { id: string; userId: string; characterId: string };

const owned = (key: ConversationKey) =>
  and(
    eq(v2ConversationTable.id, key.id),
    eq(v2ConversationTable.userId, key.userId),
    eq(v2ConversationTable.characterId, key.characterId),
  );

export const readConversationMeta = async (db: V2Db, key: ConversationKey) => {
  const [row] = await db
    .select({
      title: v2ConversationTable.title,
      relation: v2ConversationTable.relation,
      createdAt: v2ConversationTable.createdAt,
    })
    .from(v2ConversationTable)
    .where(owned(key));
  return row ?? null;
};

// updated_at は触らない。一覧の並びと日付は「最後に話した時」なので、名前の付け替えで動かさない。
export const updateConversationMeta = async (
  db: V2Db,
  key: ConversationKey,
  patch: { title?: string; relation?: string },
): Promise<boolean> => {
  const rows = await db
    .update(v2ConversationTable)
    .set(patch)
    .where(owned(key))
    .returning({ id: v2ConversationTable.id });
  return rows.length > 0;
};
