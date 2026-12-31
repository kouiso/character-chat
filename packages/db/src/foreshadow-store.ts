// 伏線の定義のストア（#372）。全操作をストーリーの持ち主で絞り、他人のストーリーの伏線は読めず、直せず、消せん。
import { and, asc, desc, eq, lt, or, sql } from "drizzle-orm";

import { shownTurnSql } from "./turn-dead-sql";
import { splitDeadTurns } from "./turn-dead-split";
import {
  FORESHADOW_CONDITION_MAX,
  FORESHADOW_HINT_MAX,
  FORESHADOW_LIMIT,
  FORESHADOW_PROMPT_LIMIT,
  FORESHADOW_REVEAL_MAX,
} from "./foreshadow-limits";
import {
  v2ConversationTable,
  v2ForeshadowTable,
  v2ForeshadowUnlockTable,
  v2MessageTable,
  v2StoryTable,
} from "./v2-schema";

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

// 生成へ渡す形。未解放は hint と condition だけ、解放済みは reveal だけに分けて、
// 解放前の伏線の中身が指示文へ紛れんようにする。
export type ForeshadowPromptContext = {
  candidates: { id: string; hint: string; condition: string }[];
  revealed: { id: string; reveal: string }[];
};

// 会話画面へ出す形。未解放の reveal は生成どころか API の応答にも載せず、
// 画面の実装ミスで先に見える事故をここで止める。
export type ConversationForeshadow = {
  id: string;
  hint: string;
  condition: string;
  reveal: string | null;
  ord: number;
  unlockedTurn: number | null;
  unlockedBy: "model" | "manual" | null;
};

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

// 行が 1 つも無い番号は効かせたままにする。会話が始まる前の解放（turn 0）や、
// 画像の番号へ手で解放した後に画像を消した場合で、戻して眠った番号には行が残る。
export const shownUnlockSql = (conversationId: string) =>
  sql`(${or(
    shownTurnSql(conversationId, v2ForeshadowUnlockTable.unlockedTurn),
    sql`not exists (
      select 1 from v2_message any_scope
      where any_scope.conversation_id = ${conversationId}
        and any_scope.turn = ${v2ForeshadowUnlockTable.unlockedTurn}
    )`,
  )})`;

const readOwnedConversationStory = async (
  db: V2Db,
  {
    userId,
    conversationId,
    characterId,
  }: { userId: string; conversationId: string; characterId?: string },
): Promise<{ storyId: string | null } | null> => {
  const conditions = [eq(v2ConversationTable.id, conversationId)];
  if (characterId !== undefined) conditions.push(eq(v2ConversationTable.characterId, characterId));
  const [conversation] = await db
    .select({ userId: v2ConversationTable.userId, storyId: v2ConversationTable.storyId })
    .from(v2ConversationTable)
    .where(and(...conditions));
  if (!conversation || conversation.userId !== userId) return null;
  return { storyId: conversation.storyId };
};

// 画面に見えている履歴から次のターンを数える。失敗ターンを送り直す時は
// turn-store と同じ番号へ揃えんと、手での解放が消えた失敗ターンへ置かれる。
const readConversationNextTurn = async (db: V2Db, conversationId: string): Promise<number> => {
  const [latest] = await db
    .select({ turn: v2MessageTable.turn })
    .from(v2MessageTable)
    .where(and(eq(v2MessageTable.conversationId, conversationId), eq(v2MessageTable.active, 1)))
    .orderBy(desc(v2MessageTable.turn))
    .limit(1);
  if (!latest) return 1;
  const rows = await db
    .select({
      turn: v2MessageTable.turn,
      role: v2MessageTable.role,
      content: v2MessageTable.content,
    })
    .from(v2MessageTable)
    .where(
      and(
        eq(v2MessageTable.conversationId, conversationId),
        eq(v2MessageTable.active, 1),
        eq(v2MessageTable.turn, latest.turn),
      ),
    );
  return splitDeadTurns(rows).nextTurn;
};

// その会話へ結ばれたストーリーの伏線だけを返す。他人の会話・ストーリー未連携は空で、
// 有無を生成経路へ漏らさん。未解放は並び順の先頭 5 件、解放済みは新しい解放から 5 件。
export const readForeshadowPromptContext = async (
  db: V2Db,
  {
    userId,
    conversationId,
    beforeTurn,
  }: { userId: string; conversationId: string; beforeTurn: number },
): Promise<ForeshadowPromptContext> => {
  const conversation = await readOwnedConversationStory(db, { userId, conversationId });
  if (!conversation?.storyId) {
    return { candidates: [], revealed: [] };
  }
  const rows = await db
    .select({
      id: v2ForeshadowTable.id,
      hint: v2ForeshadowTable.hint,
      condition: v2ForeshadowTable.condition,
      reveal: v2ForeshadowTable.reveal,
      ord: v2ForeshadowTable.ord,
      unlockedTurn: v2ForeshadowUnlockTable.unlockedTurn,
      unlockedCreatedAt: v2ForeshadowUnlockTable.createdAt,
      unlockRowid: sql<number | null>`v2_foreshadow_unlock.rowid`,
    })
    .from(v2ForeshadowTable)
    .innerJoin(
      v2StoryTable,
      and(eq(v2StoryTable.id, v2ForeshadowTable.storyId), eq(v2StoryTable.userId, userId)),
    )
    .leftJoin(
      v2ForeshadowUnlockTable,
      and(
        eq(v2ForeshadowUnlockTable.foreshadowId, v2ForeshadowTable.id),
        eq(v2ForeshadowUnlockTable.conversationId, conversationId),
        // 過去のターンを書き直す時は未来の解放を見せない。reveal は解放ターンの次から出す。
        lt(v2ForeshadowUnlockTable.unlockedTurn, beforeTurn),
        shownUnlockSql(conversationId),
      ),
    )
    .where(eq(v2ForeshadowTable.storyId, conversation.storyId))
    .orderBy(
      asc(v2ForeshadowTable.ord),
      asc(v2ForeshadowTable.createdAt),
      asc(v2ForeshadowTable.id),
    )
    .limit(FORESHADOW_LIMIT);

  const candidates = rows
    .filter((row) => row.unlockedTurn === null)
    .slice(0, FORESHADOW_PROMPT_LIMIT)
    .map(({ id, hint, condition }) => ({ id, hint, condition }));
  const revealed = rows
    .filter((row) => row.unlockedTurn !== null)
    .sort(
      (a, b) =>
        (b.unlockedTurn ?? 0) - (a.unlockedTurn ?? 0) ||
        (b.unlockedCreatedAt ?? 0) - (a.unlockedCreatedAt ?? 0) ||
        (b.unlockRowid ?? 0) - (a.unlockRowid ?? 0) ||
        a.ord - b.ord,
    )
    .slice(0, FORESHADOW_PROMPT_LIMIT)
    .map(({ id, reveal }) => ({ id, reveal }));
  return { candidates, revealed };
};

// 会話画面の一覧。生成の絞り込みとは別に、その会話で今見えている解放状態を全部返す。
// 他人の会話・ストーリー未連携は null で、所有者以外へ有無を漏らさない。
export const listConversationForeshadows = async (
  db: V2Db,
  {
    userId,
    conversationId,
    characterId,
  }: { userId: string; conversationId: string; characterId: string },
): Promise<ConversationForeshadow[] | null> => {
  const conversation = await readOwnedConversationStory(db, {
    userId,
    conversationId,
    characterId,
  });
  if (!conversation?.storyId) return null;
  const nextTurn = await readConversationNextTurn(db, conversationId);
  const rows = await db
    .select({
      id: v2ForeshadowTable.id,
      hint: v2ForeshadowTable.hint,
      condition: v2ForeshadowTable.condition,
      reveal: v2ForeshadowTable.reveal,
      ord: v2ForeshadowTable.ord,
      unlockedTurn: v2ForeshadowUnlockTable.unlockedTurn,
      unlockedBy: v2ForeshadowUnlockTable.unlockedBy,
    })
    .from(v2ForeshadowTable)
    .innerJoin(
      v2StoryTable,
      and(eq(v2StoryTable.id, v2ForeshadowTable.storyId), eq(v2StoryTable.userId, userId)),
    )
    .leftJoin(
      v2ForeshadowUnlockTable,
      and(
        eq(v2ForeshadowUnlockTable.foreshadowId, v2ForeshadowTable.id),
        eq(v2ForeshadowUnlockTable.conversationId, conversationId),
        // 巻き戻した会話では未来の解放を出さない。生成の絞り込みと同じく、
        // 今の履歴から見た次ターンより前の解放だけを画面へ返す。
        lt(v2ForeshadowUnlockTable.unlockedTurn, nextTurn),
        shownUnlockSql(conversationId),
      ),
    )
    .where(eq(v2ForeshadowTable.storyId, conversation.storyId))
    .orderBy(
      asc(v2ForeshadowTable.ord),
      asc(v2ForeshadowTable.createdAt),
      asc(v2ForeshadowTable.id),
    )
    .limit(FORESHADOW_LIMIT);
  return rows.map((row) => ({
    id: row.id,
    hint: row.hint,
    condition: row.condition,
    reveal: row.unlockedTurn === null ? null : row.reveal,
    ord: row.ord,
    unlockedTurn: row.unlockedTurn,
    unlockedBy: row.unlockedBy,
  }));
};

const isConversationForeshadow = async (
  db: V2Db,
  {
    userId,
    conversationId,
    foreshadowId,
    characterId,
  }: { userId: string; conversationId: string; foreshadowId: string; characterId: string },
): Promise<boolean> => {
  const conversation = await readOwnedConversationStory(db, {
    userId,
    conversationId,
    characterId,
  });
  if (!conversation?.storyId) return false;
  const [row] = await db
    .select({ id: v2ForeshadowTable.id })
    .from(v2ForeshadowTable)
    .innerJoin(
      v2StoryTable,
      and(eq(v2StoryTable.id, v2ForeshadowTable.storyId), eq(v2StoryTable.userId, userId)),
    )
    .where(
      and(
        eq(v2ForeshadowTable.id, foreshadowId),
        eq(v2ForeshadowTable.storyId, conversation.storyId),
      ),
    );
  return Boolean(row);
};

// 手での解放は「次に送るターンから効く」必要がある。次ターンのひとつ前へ置けば、
// 生成側の `< beforeTurn` に合ってそのターンの指示文へ入る。失敗ターンの送り直しでは
// 失敗ターン自身へ置くと `< beforeTurn` から外れるので、画面の次ターンから逆算する。
export const unlockConversationForeshadow = async (
  db: V2Db,
  {
    userId,
    conversationId,
    foreshadowId,
    now = Date.now(),
    characterId,
  }: {
    userId: string;
    conversationId: string;
    foreshadowId: string;
    characterId: string;
    now?: number;
  },
): Promise<boolean> => {
  if (!(await isConversationForeshadow(db, { userId, conversationId, foreshadowId, characterId })))
    return false;
  const nextTurn = await readConversationNextTurn(db, conversationId);
  const unlockedTurn = Math.max(0, nextTurn - 1);
  const [existing] = await db
    .select({ unlockedTurn: v2ForeshadowUnlockTable.unlockedTurn })
    .from(v2ForeshadowUnlockTable)
    .where(
      and(
        eq(v2ForeshadowUnlockTable.conversationId, conversationId),
        eq(v2ForeshadowUnlockTable.foreshadowId, foreshadowId),
        shownUnlockSql(conversationId),
      ),
    )
    .limit(1);
  // 既に表示位置から効いている解放を押し直しても、効き始めを今の末尾へ遅らせない。
  // 巻き戻しで隠れた解放だけ、今の位置へ付け直す。
  if (existing && existing.unlockedTurn < nextTurn) return true;
  await db
    .insert(v2ForeshadowUnlockTable)
    .values({
      conversationId,
      foreshadowId,
      unlockedTurn,
      unlockedBy: "manual",
      createdAt: now,
    })
    .onConflictDoUpdate({
      target: [v2ForeshadowUnlockTable.conversationId, v2ForeshadowUnlockTable.foreshadowId],
      set: { unlockedTurn, unlockedBy: "manual", createdAt: now },
    });
  return true;
};

// 取り消しは model/manual の区別なく消す。誤判断の逃げ道なので、
// 解放を付けた経路ごとに戻せない形にはしない。既に取り消し済みでも
// 最終状態は同じなので成功へ揃え、画面の再送を失敗扱いにしない。
export const lockConversationForeshadow = async (
  db: V2Db,
  {
    userId,
    conversationId,
    foreshadowId,
    characterId,
  }: { userId: string; conversationId: string; foreshadowId: string; characterId: string },
): Promise<boolean> => {
  if (!(await isConversationForeshadow(db, { userId, conversationId, foreshadowId, characterId })))
    return false;
  await db
    .delete(v2ForeshadowUnlockTable)
    .where(
      and(
        eq(v2ForeshadowUnlockTable.conversationId, conversationId),
        eq(v2ForeshadowUnlockTable.foreshadowId, foreshadowId),
      ),
    );
  return true;
};
