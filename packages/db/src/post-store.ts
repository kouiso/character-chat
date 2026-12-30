// つぶやき（v2_post・v2_post_seen）と日記（v2_diary）の読み書き（#335）。
import { and, asc, desc, eq, gte, inArray, lt, or, sql } from "drizzle-orm";

import { deadTurnExclusionSql } from "./turn-dead-sql";
import {
  v2ConversationTable,
  v2DiaryTable,
  v2MessageTable,
  v2PostSeenTable,
  v2PostTable,
} from "./v2-schema";

import type { V2Db } from "./client";

export type PostScope = { userId: string; characterId: string };

export type PostRow = {
  id: string;
  body: string;
  imageKey: string | null;
  createdAt: number;
  seen: boolean;
};

export type DiaryRow = {
  day: string;
  body: string;
  inner: string;
  // 会話が削除された日は null（日記だけは読める）
  conversationId: string | null;
  // 書いた時刻。画面の「きょう 3:02」に使う
  createdAt: number;
};

const ownPost = (scope: PostScope) =>
  and(eq(v2PostTable.userId, scope.userId), eq(v2PostTable.characterId, scope.characterId));

// 同じ時刻の行が並んでも取りこぼさないように、時刻と id の組で続きを指す
const parsePostCursor = (cursor: string): { createdAt: number; id: string } | null => {
  const at = cursor.indexOf("_");
  const createdAt = Number(cursor.slice(0, at));
  return at > 0 && Number.isSafeInteger(createdAt) ? { createdAt, id: cursor.slice(at + 1) } : null;
};

export const listPosts = async (
  db: V2Db,
  scope: PostScope,
  page: { cursor?: string | null; limit: number },
): Promise<{ posts: PostRow[]; nextCursor: string | null }> => {
  const after = page.cursor ? parsePostCursor(page.cursor) : null;
  const rows = await db
    .select({
      id: v2PostTable.id,
      body: v2PostTable.body,
      imageKey: v2PostTable.imageKey,
      createdAt: v2PostTable.createdAt,
      seenAt: v2PostSeenTable.createdAt,
    })
    .from(v2PostTable)
    .leftJoin(
      v2PostSeenTable,
      and(eq(v2PostSeenTable.postId, v2PostTable.id), eq(v2PostSeenTable.userId, scope.userId)),
    )
    .where(
      and(
        ownPost(scope),
        after
          ? or(
              lt(v2PostTable.createdAt, after.createdAt),
              and(eq(v2PostTable.createdAt, after.createdAt), lt(v2PostTable.id, after.id)),
            )
          : undefined,
      ),
    )
    .orderBy(desc(v2PostTable.createdAt), desc(v2PostTable.id))
    .limit(page.limit + 1);
  const posts = rows.slice(0, page.limit).map(({ seenAt, ...row }) => ({
    ...row,
    seen: seenAt !== null,
  }));
  const last = posts.at(-1);
  return {
    posts,
    nextCursor: rows.length > page.limit && last ? `${last.createdAt}_${last.id}` : null,
  };
};

// 同じ id がもう在る時は書かずに false。alarm が重なっても 1 件のままになる
export const insertPost = async (
  db: V2Db,
  input: PostScope & { id: string; body: string; imageKey?: string | null; createdAt: number },
): Promise<boolean> => {
  const inserted = await db
    .insert(v2PostTable)
    .values(input)
    .onConflictDoNothing()
    .returning({ id: v2PostTable.id });
  return inserted.length > 0;
};

export const findPost = async (
  db: V2Db,
  scope: PostScope,
  postId: string,
): Promise<{ imageKey: string | null } | null> => {
  const [row] = await db
    .select({ imageKey: v2PostTable.imageKey })
    .from(v2PostTable)
    .where(and(ownPost(scope), eq(v2PostTable.id, postId)))
    .limit(1);
  return row ?? null;
};

export const markPostSeen = async (
  db: V2Db,
  scope: PostScope,
  postId: string,
  now: number,
): Promise<boolean> => {
  if (!(await findPost(db, scope, postId))) return false;
  await db
    .insert(v2PostSeenTable)
    .values({ userId: scope.userId, postId, createdAt: now })
    .onConflictDoNothing();
  return true;
};

const ownDiary = (scope: PostScope) =>
  and(eq(v2DiaryTable.userId, scope.userId), eq(v2DiaryTable.characterId, scope.characterId));

export const listDiaries = async (
  db: V2Db,
  scope: PostScope,
  page: { cursor?: string | null; limit: number },
): Promise<{ diaries: DiaryRow[]; nextCursor: string | null }> => {
  const rows = await db
    .select({
      day: v2DiaryTable.day,
      body: v2DiaryTable.body,
      inner: v2DiaryTable.inner,
      createdAt: v2DiaryTable.createdAt,
      // 日記の行は会話を消しても残るので、今ある会話とだけ結ぶ
      conversationId: v2ConversationTable.id,
    })
    .from(v2DiaryTable)
    .leftJoin(v2ConversationTable, eq(v2ConversationTable.id, v2DiaryTable.conversationId))
    .where(and(ownDiary(scope), page.cursor ? lt(v2DiaryTable.day, page.cursor) : undefined))
    .orderBy(desc(v2DiaryTable.day))
    .limit(page.limit + 1);
  const diaries = rows.slice(0, page.limit);
  return {
    diaries,
    nextCursor: rows.length > page.limit ? (diaries.at(-1)?.day ?? null) : null,
  };
};

export const hasDiary = async (db: V2Db, scope: PostScope, day: string): Promise<boolean> => {
  const rows = await db
    .select({ day: v2DiaryTable.day })
    .from(v2DiaryTable)
    .where(and(ownDiary(scope), eq(v2DiaryTable.day, day)))
    .limit(1);
  return rows.length > 0;
};

export const insertDiary = async (
  db: V2Db,
  input: PostScope & DiaryRow & { day: string },
): Promise<boolean> => {
  const inserted = await db
    .insert(v2DiaryTable)
    .values(input)
    .onConflictDoNothing()
    .returning({ day: v2DiaryTable.day });
  return inserted.length > 0;
};

export type DayTalk = {
  conversationId: string;
  messages: { role: "user" | "assistant"; content: string }[];
};

// その期間に利用者が話した中で、いちばん新しい会話のやり取り。話していなければ null。
export const loadDayTalk = async (
  db: V2Db,
  scope: PostScope,
  range: { from: number; to: number; limit: number },
): Promise<DayTalk | null> => {
  const inRange = and(
    gte(v2MessageTable.createdAt, range.from),
    lt(v2MessageTable.createdAt, range.to),
    eq(v2MessageTable.active, 1),
  );
  const [latest] = await db
    .select({ conversationId: v2ConversationTable.id })
    .from(v2MessageTable)
    .innerJoin(v2ConversationTable, eq(v2ConversationTable.id, v2MessageTable.conversationId))
    .where(
      and(
        eq(v2ConversationTable.userId, scope.userId),
        eq(v2ConversationTable.characterId, scope.characterId),
        eq(v2MessageTable.role, "user"),
        inRange,
      ),
    )
    .orderBy(desc(v2MessageTable.createdAt))
    .limit(1);
  if (!latest) return null;
  const rows = await db
    .select({ role: v2MessageTable.role, content: v2MessageTable.content })
    .from(v2MessageTable)
    .where(
      and(
        eq(v2MessageTable.conversationId, latest.conversationId),
        inRange,
        inArray(v2MessageTable.role, ["user", "assistant"]),
        deadTurnExclusionSql({ conversationId: latest.conversationId }),
      ),
    )
    .orderBy(desc(v2MessageTable.turn), asc(sql`${v2MessageTable.role} = 'user'`))
    .limit(range.limit);
  return { conversationId: latest.conversationId, messages: rows.reverse() };
};

// その期間に利用者が話した子。つぶやきと日記を書く相手はここから決める。
export const listTalkedCharacterIds = async (
  db: V2Db,
  userId: string,
  range: { from: number; to: number },
): Promise<string[]> => {
  const rows = await db
    .selectDistinct({ characterId: v2ConversationTable.characterId })
    .from(v2MessageTable)
    .innerJoin(v2ConversationTable, eq(v2ConversationTable.id, v2MessageTable.conversationId))
    .where(
      and(
        eq(v2ConversationTable.userId, userId),
        eq(v2MessageTable.role, "user"),
        eq(v2MessageTable.active, 1),
        gte(v2MessageTable.createdAt, range.from),
        lt(v2MessageTable.createdAt, range.to),
      ),
    );
  return rows.map((row) => row.characterId);
};
