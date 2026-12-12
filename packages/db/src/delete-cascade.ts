// #354: キャラ単位の解除とアカウント単位の削除のカスケード。
// D1 は外部キーの連鎖削除に頼れない（enforce されない場面がある）ので、
// 参照の深い方から順に明示的に消す。R2 の実体キーは行を消す前に集めて返し、
// 呼び出し側（server）がオブジェクトを消す。db 層は D1 だけを触る設計。
import { eq, inArray, or } from "drizzle-orm";

import { characterTable } from "../../../src/schema/character";
import { conversationTable } from "../../../src/schema/conversation";
import { messageTable } from "../../../src/schema/message";

import type { V2Db } from "./client";
import {
  characterRevisionTable,
  characterVersionTable,
  v2CatalogCommentTable,
  v2CatalogLikeTable,
  v2ChapterTable,
  v2CharacterDocumentChunkTable,
  v2CharacterDocumentTable,
  v2CharacterKeepTable,
  v2CharacterPublishTable,
  v2CharacterVoiceTable,
  v2ChunkTable,
  v2ClipTable,
  v2ConversationTable,
  v2FollowTable,
  v2BoardPostTable,
  v2ForeshadowTable,
  v2ForeshadowUnlockTable,
  v2GenerationMemoryTable,
  v2GenerationTable,
  v2GroupMemberTable,
  v2GroupMemoryTable,
  v2GroupTable,
  v2ImageGenerationTable,
  v2LedgerTable,
  v2LoreEntryTable,
  v2MemoryJobTable,
  v2MemorySourceTable,
  v2MemoryTable,
  v2MemoryTombstoneTable,
  v2MemoryUseTable,
  v2MessageMarkTable,
  v2MessageTable,
  v2PushSubscriptionTable,
  v2StoryTable,
  v2SummaryTable,
  v2UserSettingsTable,
  v2VideoGenerationTable,
} from "./v2-schema";

export type CharacterCascadeDeleteResult =
  | { ok: true; r2Keys: string[] }
  | { ok: false; reason: "not-found" | "not-owner" };

type CharacterTreeIds = {
  convIds: string[];
  legacyConvIds: string[];
  storyIds: string[];
  docIds: string[];
  msgIds: string[];
  genIds: string[];
  memIds: string[];
};

const selectIds = async (query: Promise<Record<string, string>[]>): Promise<string[]> =>
  (await query).map((row) => Object.values(row)[0]);

// キャラに紐づく id を木の浅い方から集める。削除の順と R2 キーの収集の両方がここにぶら下がる
const collectTreeIds = async (db: V2Db, characterId: string): Promise<CharacterTreeIds> => {
  const convIds = await selectIds(
    db
      .select({ id: v2ConversationTable.id })
      .from(v2ConversationTable)
      .where(eq(v2ConversationTable.characterId, characterId))
      .all(),
  );
  const legacyConvIds = await selectIds(
    db
      .select({ id: conversationTable.id })
      .from(conversationTable)
      .where(eq(conversationTable.characterId, characterId))
      .all(),
  );
  const storyIds = await selectIds(
    db
      .select({ id: v2StoryTable.id })
      .from(v2StoryTable)
      .where(eq(v2StoryTable.characterId, characterId))
      .all(),
  );
  const docIds = await selectIds(
    db
      .select({ id: v2CharacterDocumentTable.id })
      .from(v2CharacterDocumentTable)
      .where(eq(v2CharacterDocumentTable.characterId, characterId))
      .all(),
  );
  const msgIds = convIds.length
    ? await selectIds(
        db
          .select({ id: v2MessageTable.id })
          .from(v2MessageTable)
          .where(inArray(v2MessageTable.conversationId, convIds))
          .all(),
      )
    : [];
  const genIds = convIds.length
    ? await selectIds(
        db
          .select({ id: v2GenerationTable.id })
          .from(v2GenerationTable)
          .where(inArray(v2GenerationTable.conversationId, convIds))
          .all(),
      )
    : [];
  const memIds = convIds.length
    ? await selectIds(
        db
          .select({ id: v2MemoryTable.id })
          .from(v2MemoryTable)
          .where(inArray(v2MemoryTable.conversationId, convIds))
          .all(),
      )
    : [];
  return { convIds, legacyConvIds, storyIds, docIds, msgIds, genIds, memIds };
};

const pushIf = (keys: string[], ...candidates: (string | null | undefined)[]): void => {
  for (const key of candidates) if (key) keys.push(key);
};

const parseComicKeys = (comicKeys: string | null): string[] => {
  if (!comicKeys) return [];
  try {
    return (JSON.parse(comicKeys) as unknown[]).filter(
      (key): key is string => typeof key === "string",
    );
  } catch {
    // 壊れた JSON で消し残しを出すより、消せるものを優先する
    return [];
  }
};

const collectChapterKeys = async (db: V2Db, storyIds: string[]): Promise<string[]> => {
  if (!storyIds.length) return [];
  const keys: string[] = [];
  const chapters = await db
    .select({
      imageKey: v2ChapterTable.imageKey,
      comicKeys: v2ChapterTable.comicKeys,
      videoKey: v2ChapterTable.videoKey,
    })
    .from(v2ChapterTable)
    .where(inArray(v2ChapterTable.storyId, storyIds))
    .all();
  for (const row of chapters) {
    pushIf(keys, row.imageKey, row.videoKey, ...parseComicKeys(row.comicKeys));
  }
  return keys;
};

// R2 の実体キーを行の削除より先に全部集める
const collectR2Keys = async (
  db: V2Db,
  characterId: string,
  tree: CharacterTreeIds,
): Promise<string[]> => {
  const keys: string[] = [];
  if (tree.convIds.length) {
    const rows = await db
      .select({ imageKey: v2MessageTable.imageKey })
      .from(v2MessageTable)
      .where(inArray(v2MessageTable.conversationId, tree.convIds))
      .all();
    for (const row of rows) pushIf(keys, row.imageKey);
  }
  const images = await db
    .select({ imageKey: v2ImageGenerationTable.imageKey })
    .from(v2ImageGenerationTable)
    .where(eq(v2ImageGenerationTable.characterId, characterId))
    .all();
  for (const row of images) pushIf(keys, row.imageKey);
  const videos = await db
    .select({ videoKey: v2VideoGenerationTable.videoKey })
    .from(v2VideoGenerationTable)
    .where(eq(v2VideoGenerationTable.characterId, characterId))
    .all();
  for (const row of videos) pushIf(keys, row.videoKey);
  const clips = await db
    .select({ videoKey: v2ClipTable.videoKey })
    .from(v2ClipTable)
    .where(eq(v2ClipTable.characterId, characterId))
    .all();
  for (const row of clips) pushIf(keys, row.videoKey);
  const docs = await db
    .select({ r2Key: v2CharacterDocumentTable.r2Key })
    .from(v2CharacterDocumentTable)
    .where(eq(v2CharacterDocumentTable.characterId, characterId))
    .all();
  for (const row of docs) pushIf(keys, row.r2Key);
  for (const key of await collectChapterKeys(db, tree.storyIds)) keys.push(key);
  if (tree.legacyConvIds.length) {
    const rows = await db
      .select({ imageKey: messageTable.imageKey })
      .from(messageTable)
      .where(inArray(messageTable.conversationId, tree.legacyConvIds))
      .all();
    for (const row of rows) pushIf(keys, row.imageKey);
  }
  return [...new Set(keys)];
};

// 会話木の葉（generation・記憶の連結）を消す
const deleteGenerationMemoryLinks = async (db: V2Db, tree: CharacterTreeIds): Promise<void> => {
  const conditions = [];
  if (tree.genIds.length)
    conditions.push(inArray(v2GenerationMemoryTable.generationId, tree.genIds));
  if (tree.memIds.length) conditions.push(inArray(v2GenerationMemoryTable.memoryId, tree.memIds));
  if (conditions.length) {
    await db
      .delete(v2GenerationMemoryTable)
      .where(or(...conditions))
      .run();
  }
  if (tree.memIds.length) {
    await db
      .delete(v2MemorySourceTable)
      .where(inArray(v2MemorySourceTable.memoryId, tree.memIds))
      .run();
  }
};

// 会話に直接ぶら下がる行を消す
const deleteConversationRows = async (db: V2Db, convIds: string[]): Promise<void> => {
  if (!convIds.length) return;
  await db.delete(v2MemoryUseTable).where(inArray(v2MemoryUseTable.conversationId, convIds)).run();
  await db
    .delete(v2MemoryTombstoneTable)
    .where(inArray(v2MemoryTombstoneTable.conversationId, convIds))
    .run();
  await db
    .delete(v2ForeshadowUnlockTable)
    .where(inArray(v2ForeshadowUnlockTable.conversationId, convIds))
    .run();
  await db
    .delete(v2MessageMarkTable)
    .where(inArray(v2MessageMarkTable.conversationId, convIds))
    .run();
  await db.delete(v2SummaryTable).where(inArray(v2SummaryTable.conversationId, convIds)).run();
  await db.delete(v2LedgerTable).where(inArray(v2LedgerTable.conversationId, convIds)).run();
  await db
    .delete(v2GenerationTable)
    .where(inArray(v2GenerationTable.conversationId, convIds))
    .run();
  await db.delete(v2MemoryTable).where(inArray(v2MemoryTable.conversationId, convIds)).run();
  await db.delete(v2MessageTable).where(inArray(v2MessageTable.conversationId, convIds)).run();
};

// キャラの id で直接引ける行を消す
const deleteCharacterOwnedRows = async (db: V2Db, characterId: string): Promise<void> => {
  await db
    .delete(v2ImageGenerationTable)
    .where(eq(v2ImageGenerationTable.characterId, characterId))
    .run();
  await db
    .delete(v2VideoGenerationTable)
    .where(eq(v2VideoGenerationTable.characterId, characterId))
    .run();
  await db
    .delete(v2CharacterDocumentTable)
    .where(eq(v2CharacterDocumentTable.characterId, characterId))
    .run();
  await db.delete(v2StoryTable).where(eq(v2StoryTable.characterId, characterId)).run();
  await db.delete(v2MemoryJobTable).where(eq(v2MemoryJobTable.characterId, characterId)).run();
  await db.delete(v2LoreEntryTable).where(eq(v2LoreEntryTable.characterId, characterId)).run();
  await db.delete(v2ClipTable).where(eq(v2ClipTable.characterId, characterId)).run();
  await db
    .delete(v2CharacterVoiceTable)
    .where(eq(v2CharacterVoiceTable.characterId, characterId))
    .run();
  await db
    .delete(v2CharacterKeepTable)
    .where(eq(v2CharacterKeepTable.characterId, characterId))
    .run();
  await db
    .delete(v2CharacterPublishTable)
    .where(eq(v2CharacterPublishTable.characterId, characterId))
    .run();
  await db.delete(v2CatalogLikeTable).where(eq(v2CatalogLikeTable.characterId, characterId)).run();
  await db
    .delete(v2CatalogCommentTable)
    .where(eq(v2CatalogCommentTable.characterId, characterId))
    .run();
  await db.delete(v2GroupMemoryTable).where(eq(v2GroupMemoryTable.characterId, characterId)).run();
  await db.delete(v2GroupMemberTable).where(eq(v2GroupMemberTable.characterId, characterId)).run();
};

// キャラに紐づく行を全部消す。会話・記憶・画像はもちろん、版管理・カタログ・
// グループの所属など片付けられるものは全部片付ける。残すもの:
// - グループの会話そのもの（他のキャラとの共有の履歴なので、キャラの解除で消えない）
// - v2_legacy_import の台帳（スキーマに「消す側も台帳は残す約束」と明記されている）
// - アカウントの設定などキャラに紐づかないもの
export const deleteCharacterCascade = async (
  db: V2Db,
  characterId: string,
  userId: string,
): Promise<CharacterCascadeDeleteResult> => {
  const character = await db
    .select({ id: characterTable.id, userId: characterTable.userId })
    .from(characterTable)
    .where(eq(characterTable.id, characterId))
    .get();
  if (!character) return { ok: false, reason: "not-found" };
  if (character.userId !== userId) return { ok: false, reason: "not-owner" };

  const tree = await collectTreeIds(db, characterId);
  const r2Keys = await collectR2Keys(db, characterId, tree);

  if (tree.msgIds.length) {
    await db.delete(v2ChunkTable).where(inArray(v2ChunkTable.messageId, tree.msgIds)).run();
  }
  await deleteGenerationMemoryLinks(db, tree);
  await deleteConversationRows(db, tree.convIds);
  await deleteCharacterOwnedRows(db, characterId);
  if (tree.convIds.length) {
    await db
      .delete(v2ConversationTable)
      .where(eq(v2ConversationTable.characterId, characterId))
      .run();
  }
  if (tree.docIds.length) {
    await db
      .delete(v2CharacterDocumentChunkTable)
      .where(inArray(v2CharacterDocumentChunkTable.documentId, tree.docIds))
      .run();
  }
  if (tree.storyIds.length) {
    await db.delete(v2ChapterTable).where(inArray(v2ChapterTable.storyId, tree.storyIds)).run();
    await db
      .delete(v2ForeshadowTable)
      .where(inArray(v2ForeshadowTable.storyId, tree.storyIds))
      .run();
  }
  if (tree.legacyConvIds.length) {
    await db
      .delete(messageTable)
      .where(inArray(messageTable.conversationId, tree.legacyConvIds))
      .run();
    await db.delete(conversationTable).where(eq(conversationTable.characterId, characterId)).run();
  }
  await db
    .delete(characterRevisionTable)
    .where(eq(characterRevisionTable.characterId, characterId))
    .run();
  await db
    .delete(characterVersionTable)
    .where(eq(characterVersionTable.characterId, characterId))
    .run();
  await db.delete(characterTable).where(eq(characterTable.id, characterId)).run();

  return { ok: true, r2Keys };
};

// アカウント単位の削除。ユーザーのキャラを全部カスケードで消した上で、
// ユーザーに直接紐づく行（グループ・設定・購読・フォロー・掲示板）も消す。
export const deleteAccountCascade = async (
  db: V2Db,
  userId: string,
): Promise<{ r2Keys: string[] }> => {
  const characterIds = (
    await db
      .select({ id: characterTable.id })
      .from(characterTable)
      .where(eq(characterTable.userId, userId))
      .all()
  ).map((row) => row.id);

  const r2Keys: string[] = [];
  for (const characterId of characterIds) {
    const result = await deleteCharacterCascade(db, characterId, userId);
    if (result.ok) r2Keys.push(...result.r2Keys);
  }

  await db.delete(v2GroupTable).where(eq(v2GroupTable.userId, userId)).run();
  await db.delete(v2UserSettingsTable).where(eq(v2UserSettingsTable.userId, userId)).run();
  await db.delete(v2PushSubscriptionTable).where(eq(v2PushSubscriptionTable.userId, userId)).run();
  await db.delete(v2FollowTable).where(eq(v2FollowTable.userId, userId)).run();
  await db.delete(v2BoardPostTable).where(eq(v2BoardPostTable.userId, userId)).run();

  return { r2Keys: [...new Set(r2Keys)] };
};
