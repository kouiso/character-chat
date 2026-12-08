// 伏線の定義のストア（#372）。全操作をストーリーの持ち主で絞り、他人のストーリーの伏線は読めず、直せず、消せん。
import { and, asc, eq, sql } from "drizzle-orm";

import {
  FORESHADOW_CONDITION_MAX,
  FORESHADOW_HINT_MAX,
  FORESHADOW_LIMIT,
  FORESHADOW_REVEAL_MAX,
} from "./foreshadow-limits";
import { v2ForeshadowTable, v2StoryTable } from "./v2-schema";

import type { V2Db } from "./client";

export type ForeshadowScope = { userId: string; storyId: string };
export type Foreshadow = {
  id: string;
  hint: string;
  condition: string;
  reveal: string;
  ord: number;
  createdAt: number;
  updatedAt: number;
};
export type ForeshadowInput = { hint: string; condition: string; reveal: string };

export { FORESHADOW_CONDITION_MAX, FORESHADOW_HINT_MAX, FORESHADOW_LIMIT, FORESHADOW_REVEAL_MAX };

export type ForeshadowErrorCode = "invalid" | "limit_reached" | "conflict" | "not_found";

export class ForeshadowError extends Error {
  code: ForeshadowErrorCode;
  constructor(code: ForeshadowErrorCode) {
    super(`foreshadow ${code}`);
    this.code = code;
  }
}

const normalize = ({ hint, condition, reveal }: ForeshadowInput): ForeshadowInput => {
  const value = { hint: hint.trim(), condition: condition.trim(), reveal: reveal.trim() };
  if (
    value.hint.length === 0 ||
    value.hint.length > FORESHADOW_HINT_MAX ||
    value.condition.length === 0 ||
    value.condition.length > FORESHADOW_CONDITION_MAX ||
    value.reveal.length === 0 ||
    value.reveal.length > FORESHADOW_REVEAL_MAX
  ) {
    throw new ForeshadowError("invalid");
  }
  return value;
};

const columns = {
  id: v2ForeshadowTable.id,
  hint: v2ForeshadowTable.hint,
  condition: v2ForeshadowTable.condition,
  reveal: v2ForeshadowTable.reveal,
  ord: v2ForeshadowTable.ord,
  createdAt: v2ForeshadowTable.createdAt,
  updatedAt: v2ForeshadowTable.updatedAt,
} as const;

// 持ち主は v2_story 側にしか無いので、副問い合わせで絞る。
const ownsStory = (scope: ForeshadowScope) =>
  sql`exists (select 1 from ${v2StoryTable} where ${v2StoryTable.id} = ${scope.storyId} and ${v2StoryTable.userId} = ${scope.userId})`;

const scopeWhere = (scope: ForeshadowScope) =>
  and(eq(v2ForeshadowTable.storyId, scope.storyId), ownsStory(scope));

// 自分のストーリーでなければ not_found（他人のストーリーの有無は漏らさん）。
export const listForeshadows = async (db: V2Db, scope: ForeshadowScope): Promise<Foreshadow[]> => {
  const rows = await db
    .select(columns)
    .from(v2ForeshadowTable)
    .where(scopeWhere(scope))
    .orderBy(
      asc(v2ForeshadowTable.ord),
      asc(v2ForeshadowTable.createdAt),
      asc(v2ForeshadowTable.id),
    )
    .limit(FORESHADOW_LIMIT);
  if (rows.length > 0) return rows;
  const [story] = await db
    .select({ id: v2StoryTable.id })
    .from(v2StoryTable)
    .where(and(eq(v2StoryTable.id, scope.storyId), eq(v2StoryTable.userId, scope.userId)));
  if (!story) throw new ForeshadowError("not_found");
  return [];
};

export const addForeshadow = async (
  db: V2Db,
  {
    scope,
    input,
    now = Date.now(),
  }: { scope: ForeshadowScope; input: ForeshadowInput; now?: number },
): Promise<Foreshadow> => {
  const value = normalize(input);
  const id = crypto.randomUUID();
  // 持ち主の確認・件数の確認・並びの採番・挿入を1文にする。別々の文だと並行する追加が両方とも上限未満と見て超過する。
  const inserted = await db.all<{ ord: number }>(sql`
    INSERT INTO v2_foreshadow (id, story_id, hint, condition, reveal, ord, created_at, updated_at)
    SELECT ${id}, ${scope.storyId}, ${value.hint}, ${value.condition}, ${value.reveal},
      (SELECT coalesce(max(ord), -1) + 1 FROM v2_foreshadow WHERE story_id = ${scope.storyId}),
      ${now}, ${now}
    WHERE EXISTS (SELECT 1 FROM v2_story WHERE id = ${scope.storyId} AND user_id = ${scope.userId})
      AND (SELECT count(*) FROM v2_foreshadow WHERE story_id = ${scope.storyId}) < ${FORESHADOW_LIMIT}
    RETURNING ord
  `);
  const row = inserted[0];
  if (!row) {
    const [story] = await db
      .select({ id: v2StoryTable.id })
      .from(v2StoryTable)
      .where(and(eq(v2StoryTable.id, scope.storyId), eq(v2StoryTable.userId, scope.userId)));
    throw new ForeshadowError(story ? "limit_reached" : "not_found");
  }
  return { id, ...value, ord: row.ord, createdAt: now, updatedAt: now };
};

const existsInScope = async (db: V2Db, scope: ForeshadowScope, id: string): Promise<boolean> => {
  const [row] = await db
    .select({ id: v2ForeshadowTable.id })
    .from(v2ForeshadowTable)
    .where(and(scopeWhere(scope), eq(v2ForeshadowTable.id, id)));
  return Boolean(row);
};

// 自分のストーリーの伏線でなければ null。expectedUpdatedAt が食い違えば conflict。
export const updateForeshadow = async (
  db: V2Db,
  {
    scope,
    id,
    input,
    now = Date.now(),
    expectedUpdatedAt,
  }: {
    scope: ForeshadowScope;
    id: string;
    input: ForeshadowInput;
    now?: number;
    expectedUpdatedAt?: number;
  },
): Promise<Foreshadow | null> => {
  const value = normalize(input);
  const [row] = await db
    .update(v2ForeshadowTable)
    .set({ ...value, updatedAt: sql`max(${now}, ${v2ForeshadowTable.updatedAt} + 1)` })
    .where(
      and(
        scopeWhere(scope),
        eq(v2ForeshadowTable.id, id),
        ...(expectedUpdatedAt === undefined
          ? []
          : [eq(v2ForeshadowTable.updatedAt, expectedUpdatedAt)]),
      ),
    )
    .returning(columns);
  if (row) return row;
  if (expectedUpdatedAt !== undefined && (await existsInScope(db, scope, id))) {
    throw new ForeshadowError("conflict");
  }
  return null;
};

export const deleteForeshadow = async (
  db: V2Db,
  {
    scope,
    id,
    expectedUpdatedAt,
  }: { scope: ForeshadowScope; id: string; expectedUpdatedAt?: number },
): Promise<boolean> => {
  const rows = await db
    .delete(v2ForeshadowTable)
    .where(
      and(
        scopeWhere(scope),
        eq(v2ForeshadowTable.id, id),
        ...(expectedUpdatedAt === undefined
          ? []
          : [eq(v2ForeshadowTable.updatedAt, expectedUpdatedAt)]),
      ),
    )
    .returning({ id: v2ForeshadowTable.id });
  if (rows.length > 0) return true;
  if (expectedUpdatedAt !== undefined && (await existsInScope(db, scope, id))) {
    throw new ForeshadowError("conflict");
  }
  return false;
};
