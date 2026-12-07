// 資料（ロアブック）のストア（#348）。語を登録し、会話にその語が出た時だけ生成へ渡す。
// 全操作を利用者×キャラで絞る。他の人の資料は読めず、直せず、消せん。
import { and, asc, eq, sql } from "drizzle-orm";

import { LORE_CONTENT_MAX, LORE_ENTRY_LIMIT, LORE_KEYWORD_MAX } from "./lore-limits";
import { v2LoreEntryTable } from "./v2-schema";

import type { V2Db } from "./client";

export type LoreScope = { userId: string; characterId: string };
export type LoreEntry = {
  id: string;
  keyword: string;
  content: string;
  createdAt: number;
  updatedAt: number;
};

export { LORE_CONTENT_MAX, LORE_ENTRY_LIMIT, LORE_KEYWORD_MAX };
// 1回の返答へ渡す資料の上限。指示文を資料で埋め尽くさんための床。
export const LORE_MATCH_LIMIT = 5;

export type LoreErrorCode = "invalid" | "duplicate_keyword" | "limit_reached" | "conflict";

export class LoreError extends Error {
  code: LoreErrorCode;
  constructor(code: LoreErrorCode) {
    super(`lore ${code}`);
    this.code = code;
  }
}

const normalize = ({ keyword, content }: { keyword: string; content: string }) => {
  const trimmedKeyword = keyword.trim();
  const trimmedContent = content.trim();
  if (
    trimmedKeyword.length === 0 ||
    trimmedKeyword.length > LORE_KEYWORD_MAX ||
    trimmedContent.length === 0 ||
    trimmedContent.length > LORE_CONTENT_MAX
  ) {
    throw new LoreError("invalid");
  }
  return { keyword: trimmedKeyword, content: trimmedContent };
};

const isUniqueViolation = (error: unknown): boolean => {
  const messages: string[] = [];
  for (let cursor: unknown = error; cursor instanceof Error; cursor = cursor.cause) {
    messages.push(cursor.message);
  }
  return messages.some((message) => message.includes("UNIQUE constraint failed"));
};

const columns = {
  id: v2LoreEntryTable.id,
  keyword: v2LoreEntryTable.keyword,
  content: v2LoreEntryTable.content,
  createdAt: v2LoreEntryTable.createdAt,
  updatedAt: v2LoreEntryTable.updatedAt,
} as const;

const scopeWhere = (scope: LoreScope) =>
  and(
    eq(v2LoreEntryTable.userId, scope.userId),
    eq(v2LoreEntryTable.characterId, scope.characterId),
  );

export const listLoreEntries = async (db: V2Db, scope: LoreScope): Promise<LoreEntry[]> =>
  db
    .select(columns)
    .from(v2LoreEntryTable)
    .where(scopeWhere(scope))
    .orderBy(asc(v2LoreEntryTable.createdAt), asc(v2LoreEntryTable.id))
    .limit(LORE_ENTRY_LIMIT);

export const addLoreEntry = async (
  db: V2Db,
  {
    scope,
    keyword,
    content,
    now = Date.now(),
  }: {
    scope: LoreScope;
    keyword: string;
    content: string;
    now?: number;
  },
): Promise<LoreEntry> => {
  const value = normalize({ keyword, content });
  const entry: LoreEntry = {
    ...value,
    id: crypto.randomUUID(),
    createdAt: now,
    updatedAt: now,
  };
  // 件数の確認と挿入を1文にする。別々の文だと並行する追加が両方とも上限未満と見て超過する。
  let inserted: unknown[];
  try {
    inserted = await db.all(sql`
      INSERT INTO v2_lore_entry (id, user_id, character_id, keyword, content, created_at, updated_at)
      SELECT ${entry.id}, ${scope.userId}, ${scope.characterId}, ${entry.keyword}, ${entry.content}, ${now}, ${now}
      WHERE (
        SELECT count(*) FROM v2_lore_entry
        WHERE user_id = ${scope.userId} AND character_id = ${scope.characterId}
      ) < ${LORE_ENTRY_LIMIT}
      RETURNING id
    `);
  } catch (error) {
    if (isUniqueViolation(error)) throw new LoreError("duplicate_keyword");
    throw error;
  }
  if (inserted.length === 0) throw new LoreError("limit_reached");
  return entry;
};

// 自分の資料でなければ null（存在の有無は漏らさん）。同じ値の再保存でも updatedAt は更新する。
export const updateLoreEntry = async (
  db: V2Db,
  {
    scope,
    id,
    keyword,
    content,
    now = Date.now(),
    expectedUpdatedAt,
  }: {
    scope: LoreScope;
    id: string;
    keyword: string;
    content: string;
    now?: number;
    expectedUpdatedAt?: number;
  },
): Promise<LoreEntry | null> => {
  const value = normalize({ keyword, content });
  try {
    const [row] = await db
      .update(v2LoreEntryTable)
      .set({ ...value, updatedAt: sql`max(${now}, ${v2LoreEntryTable.updatedAt} + 1)` })
      .where(
        and(
          scopeWhere(scope),
          eq(v2LoreEntryTable.id, id),
          ...(expectedUpdatedAt === undefined
            ? []
            : [eq(v2LoreEntryTable.updatedAt, expectedUpdatedAt)]),
        ),
      )
      .returning(columns);
    if (row) return row;
    if (expectedUpdatedAt !== undefined) {
      const [current] = await db
        .select({ id: v2LoreEntryTable.id })
        .from(v2LoreEntryTable)
        .where(and(scopeWhere(scope), eq(v2LoreEntryTable.id, id)));
      if (current) throw new LoreError("conflict");
    }
    return null;
  } catch (error) {
    if (isUniqueViolation(error)) throw new LoreError("duplicate_keyword");
    throw error;
  }
};

export const deleteLoreEntry = async (
  db: V2Db,
  {
    scope,
    id,
    expectedUpdatedAt,
  }: {
    scope: LoreScope;
    id: string;
    expectedUpdatedAt?: number;
  },
): Promise<boolean> => {
  const rows = await db
    .delete(v2LoreEntryTable)
    .where(
      and(
        scopeWhere(scope),
        eq(v2LoreEntryTable.id, id),
        ...(expectedUpdatedAt === undefined
          ? []
          : [eq(v2LoreEntryTable.updatedAt, expectedUpdatedAt)]),
      ),
    )
    .returning({ id: v2LoreEntryTable.id });
  if (rows.length > 0) return true;
  if (expectedUpdatedAt !== undefined) {
    const [current] = await db
      .select({ id: v2LoreEntryTable.id })
      .from(v2LoreEntryTable)
      .where(and(scopeWhere(scope), eq(v2LoreEntryTable.id, id)));
    if (current) throw new LoreError("conflict");
  }
  return false;
};

// 会話の文に登録語が出ていれば、その資料だけ返す。語の一致は登録済みの語との完全一致
// （部分文字列として含まれること）に限る。大文字小文字・表記ゆれ・言い換えは見ん。
// 語の長い順に並べ、上限で切る（長い語ほど具体的な指定だとみなす）。上限は LORE_MATCH_LIMIT が固定で、limit はそれより絞る時だけ効く。
export const matchLoreEntries = ({
  entries,
  text,
  limit = LORE_MATCH_LIMIT,
}: {
  entries: readonly LoreEntry[];
  text: string;
  limit?: number;
}): LoreEntry[] => {
  if (!Number.isInteger(limit) || limit < 0) throw new LoreError("invalid");
  return entries
    .filter((entry) => entry.keyword.length > 0 && text.includes(entry.keyword))
    .toSorted((a, b) => b.keyword.length - a.keyword.length || a.createdAt - b.createdAt)
    .slice(0, Math.min(limit, LORE_MATCH_LIMIT));
};
