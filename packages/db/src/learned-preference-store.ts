// AI がおぼえた好み（v2_learned_preference）の読み書き。人物像の手書きだけは
// 既にある v2_user_settings.user_persona を正本にして、同じ物を 2 か所へ持たん。
import { and, eq, inArray, isNotNull, isNull, like, not, or } from "drizzle-orm";
import { characterTable } from "../../../src/schema/character";

import { storedCharacterContentSchema } from "./character-version";
import { assertAdultOnly } from "./character-version-store";
import { createDb } from "./client";
import { MEMORY_RESTORE_WINDOW_MS } from "./memory-crud-store";
import { loadMemoryExtractionPolicy } from "./memory-extraction-store";
import { isAboutUserOnly, sourceOnActiveBranch, userWideMemoryConditions } from "./memory-scope";
import { findV2MinorViolation } from "./minor-wording";
import {
  characterVersionTable,
  v2ConversationTable,
  v2MemorySourceTable,
  v2MemoryTable,
} from "./v2-schema";

export const LEARNED_KEYS = [
  "callName",
  "persona",
  "likedTags",
  "avoidedTags",
  "scenes",
  "voice",
] as const;
export type LearnedKey = (typeof LEARNED_KEYS)[number];
export type LearnedSource = "talk" | "meet" | "manual";
export type LearnedEntry = {
  value: string;
  source: LearnedSource | "default";
  // 画面の「きのうの会話から」を出すための日時。日時を持たん値は null
  updatedAt: number | null;
};
export type LearnedPreference = Record<LearnedKey, LearnedEntry | null>;

export const CALL_NAME_MAX_CHARS = 10;
export const LEARNED_TEXT_MAX_CHARS = 500;
// 指示文の人物像の層は見出し込み 2,011 字まで（engine の PROMPT_LAYER_BUDGET）。engine は db に
// 依存するので向こうから読めず、本文の上限だけをここに持つ
export const LEARNED_PROMPT_MAX_CHARS = 2_000;
// 「最初に戻す」の時刻を残す行。よく選ぶ札の日時は手直しで進むので、区切りには使えん
const RESET_KEY = "reset";
// 出会うの札の集計に使う語。出会うの好みの札と、板にある「年上」
const MEET_TAG_CHOICES = [
  "同棲",
  "職場",
  "禁断",
  "再会",
  "初対面",
  "年上",
  "甘々",
  "強気",
  "受け身",
  "ツンデレ",
  "そっけない",
];
const LIKED_TAG_COUNT = 2;
// 会話の記憶を写す欄と、写し元の記憶の区分
const TALK_LINE_KEYS = [
  ["persona", "long"],
  ["scenes", "relation"],
] as const;
type TalkCategory = (typeof TALK_LINE_KEYS)[number][1];
// D1 の束縛数の上限を超えんよう、写しの行数を抑える
const TALK_LINE_LIMIT = 20;

type Row = { key: string; value: string; source: LearnedSource; updated_at: number };

const isLearnedKey = (key: string): key is LearnedKey => LEARNED_KEYS.some((k) => k === key);

const readUserPersonaText = async (d1: D1Database, userId: string): Promise<string> => {
  const row = await d1
    .prepare("SELECT user_persona FROM v2_user_settings WHERE user_id = ?")
    .bind(userId)
    .first<{ user_persona: string | null }>();
  return row?.user_persona ?? "";
};

// 会話が固定した版の名前。版が無い・壊れている会話はキャラ行の名前だけで見る。
const versionName = (contentJson: string | null): string => {
  if (!contentJson) return "";
  try {
    const parsed = storedCharacterContentSchema.safeParse(JSON.parse(contentJson));
    return parsed.success ? parsed.data.name : "";
  } catch {
    return "";
  }
};

// 別の子の名前が出る行も、その子との話なので、この利用者が話した子みんなの名前で見る。
// 話していない子や別の利用者の子の名前で、関係の無い行を落とさない。
const readTalkedNames = async (d1: D1Database, userId: string): Promise<string[]> => {
  const characters = await createDb(d1)
    .selectDistinct({ name: characterTable.name })
    .from(characterTable)
    .innerJoin(v2ConversationTable, eq(v2ConversationTable.characterId, characterTable.id))
    .where(eq(v2ConversationTable.userId, userId));
  return characters.map((character) => character.name);
};

type Line = { id: string; content: string };
type DatedLine = Line & { validFrom: string | null; validUntil: string | null };

// 期限は日本時間の日付で切る（記憶の検索と同じ判定）
const todayKey = (): string => new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
const isExpired = (line: DatedLine, today: string): boolean =>
  line.validUntil !== null && line.validUntil < today;
const isInPeriod = (line: DatedLine, today: string): boolean =>
  !isExpired(line, today) && (line.validFrom === null || line.validFrom <= today);

// 子をまたいで出してよい行だけを返す。記憶は直すと中身も区分も変わるので、読むたびに確かめる。
const readUserWideLines = async (
  d1: D1Database,
  userId: string,
  ids: string[],
  category: TalkCategory,
): Promise<DatedLine[]> => {
  if (ids.length === 0) return [];
  const rows = await createDb(d1)
    .select({
      id: v2MemoryTable.id,
      content: v2MemoryTable.content,
      versionJson: characterVersionTable.contentJson,
      validFrom: v2MemorySourceTable.validFrom,
      validUntil: v2MemorySourceTable.validUntil,
    })
    .from(v2MemoryTable)
    .innerJoin(v2ConversationTable, eq(v2ConversationTable.id, v2MemoryTable.conversationId))
    // 手で足した記憶には出どころの行が無い事もある
    .leftJoin(v2MemorySourceTable, eq(v2MemorySourceTable.memoryId, v2MemoryTable.id))
    .leftJoin(
      characterVersionTable,
      eq(characterVersionTable.id, v2ConversationTable.characterVersionId),
    )
    .where(
      and(
        userWideMemoryConditions(userId),
        eq(v2MemoryTable.category, category),
        inArray(v2MemoryTable.id, ids),
      ),
    );
  if (rows.length === 0) return [];
  // 指示文に入るのは人物像（long）だけ。場面は利用者の画面にだけ出るので、相手の話でもよい
  const names = category === "long" ? await readTalkedNames(d1, userId) : [];
  const lines = rows.filter(
    (row) =>
      // 行は改行で区切って扱うので、改行を含む記憶は写さない
      !row.content.includes("\n") &&
      !findV2MinorViolation([row.content]) &&
      (category !== "long" ||
        isAboutUserOnly(row.content, [...names, versionName(row.versionJson)])),
  );
  return ids.flatMap((id) => {
    const line = lines.find((row) => row.id === id);
    if (!line) return [];
    const { content, validFrom, validUntil } = line;
    return [{ id, content, validFrom, validUntil }];
  });
};

// 上限を超えた分は古い前の行から落とす。隠れた行の分だけ id を多く持つので、出す時にも掛ける
const capLines = <T extends Line>(all: T[]): T[] => {
  const lines = all.slice(-TALK_LINE_LIMIT);
  while (lines.map((line) => line.content).join("\n").length > LEARNED_TEXT_MAX_CHARS) {
    lines.shift();
  }
  return lines;
};

// 会話から写す欄なら、写し元の記憶の区分
const talkCategory = (key: string): TalkCategory | undefined =>
  TALK_LINE_KEYS.find(([name]) => name === key)?.[1];

// 会話から写した欄の value は、記憶の id を改行で並べた物
const readStoredLines = (
  d1: D1Database,
  userId: string,
  value: string,
  category: TalkCategory,
): Promise<DatedLine[]> => readUserWideLines(d1, userId, value.split("\n"), category);

// 巻き戻し中か、新しい記憶に置き換わっている間だけ隠れる行の id。どちらも後で見えるように戻る。
// 消した記憶は戻らないので含めない。
const readHiddenIds = async (
  d1: D1Database,
  userId: string,
  ids: string[],
  category: TalkCategory,
): Promise<string[]> => {
  const rows = await createDb(d1)
    .select({ id: v2MemoryTable.id })
    .from(v2MemoryTable)
    .innerJoin(v2ConversationTable, eq(v2ConversationTable.id, v2MemoryTable.conversationId))
    .where(
      and(
        eq(v2ConversationTable.userId, userId),
        isNull(v2MemoryTable.deletedAt),
        eq(v2MemoryTable.category, category),
        inArray(v2MemoryTable.id, ids),
        or(isNotNull(v2MemoryTable.supersededBy), not(sourceOnActiveBranch)),
      ),
    );
  return rows.map((row) => row.id);
};

// 会話から覚えた呼び名は「名前\n覚え元の発言の id」で持つ。巻き戻した発言の呼び名は、
// 進み直すまで出さん。発言の行が無い時（会話を消した後など）は名前を残す。
const readTalkCallName = async (d1: D1Database, stored: string): Promise<string | null> => {
  const [name, messageId] = stored.split("\n");
  if (!messageId) return name;
  const inactive = await d1
    .prepare("SELECT 1 FROM v2_message WHERE id = ? AND active = 0")
    .bind(messageId)
    .first();
  return inactive ? null : name;
};

export const readLearnedPreference = async (
  d1: D1Database,
  userId: string,
): Promise<LearnedPreference> => {
  const result: LearnedPreference = {
    callName: null,
    persona: null,
    likedTags: null,
    avoidedTags: null,
    scenes: null,
    voice: null,
  };
  const { results } = await d1
    .prepare('SELECT "key", value, source, updated_at FROM v2_learned_preference WHERE user_id = ?')
    .bind(userId)
    .all<Row>();
  const today = todayKey();
  for (const row of results) {
    if (!isLearnedKey(row.key)) continue;
    if (row.key === "callName" && row.source === "talk") {
      const name = await readTalkCallName(d1, row.value);
      if (name) result.callName = { value: name, source: row.source, updatedAt: row.updated_at };
      continue;
    }
    const category = row.source === "talk" ? talkCategory(row.key) : undefined;
    const value = category
      ? capLines(
          (await readStoredLines(d1, userId, row.value, category)).filter((line) =>
            isInPeriod(line, today),
          ),
        )
          .map((line) => line.content)
          .join("\n")
      : row.value;
    if (value) result[row.key] = { value, source: row.source, updatedAt: row.updated_at };
  }
  const written = await readUserPersonaText(d1, userId);
  if (written) result.persona = { value: written, source: "manual", updatedAt: null };
  return result;
};

const deleteRow = (d1: D1Database, userId: string, key: LearnedKey) =>
  d1.prepare('DELETE FROM v2_learned_preference WHERE user_id = ? AND "key" = ?').bind(userId, key);

// overwrite=利用者の書き換え。newer=手で書いた行と、より新しい行を上書きせん。
// merge=足し合わせた値。遅れて届いた古い記憶も落とさず、日時は大きい方を残す。
type WriteMode = "overwrite" | "newer" | "merge";

const ON_CONFLICT: Record<WriteMode, string> = {
  overwrite: "updated_at = excluded.updated_at",
  newer:
    "updated_at = excluded.updated_at WHERE v2_learned_preference.source <> 'manual' " +
    "AND v2_learned_preference.updated_at <= excluded.updated_at",
  merge:
    "updated_at = MAX(v2_learned_preference.updated_at, excluded.updated_at) " +
    "WHERE v2_learned_preference.source <> 'manual'",
};

// 項目を空にした時刻を残す行の key。値の行とは別にする（後の発言で値の行が書き直されても残す）
const clearKey = (key: LearnedKey) => `${RESET_KEY}:${key}` as const;

// 会話から覚える欄だけが、空にした後に遅れた抽出で戻り得る
const isTalkLearned = (key: LearnedKey): boolean =>
  key === "callName" || talkCategory(key) !== undefined;

// 「元に戻す」の控え。書き換える直前の行を、key の頭に印を付けた別の行へそのまま写す。
// 画面に出た文から引き直すと、巻き戻しや開始日などで隠れている行を失うので、行ごと持つ。
const UNDO_PREFIX = "undo:";
// 会話から覚える時の書き先。今の行か、「元に戻す」で戻る控えの行か
type Slot = "" | typeof UNDO_PREFIX;
// 手書きの人物像は別の表にあるので、控えの行を分ける
const UNDO_TEXT_PREFIX = "undo-text:";
// どの書き換えの控えかを残す行。別の端末の書き換えを、前の書き換えの「元に戻す」で消さんため
const undoEditKey = (key: LearnedKey) => `undo-edit:${key}` as const;
// もう戻せない書き換えの番号だけを残す行。同じ書き換えが送り直された時に、途中で覚えた分を
// 消したり、書き換える前の値と取り違えたりせんため。本文は持たず、次の書き換えで消える
const APPLIED_EDIT_PREFIX = "applied-edit:";

const STORED_VALUE_SQL =
  '(SELECT value FROM v2_learned_preference WHERE user_id = ? AND "key" = ?)';

// 読んだ時の値と書き換えの番号。間に別の書き込みが入っていたら書かない
type ReadState = { value: string | null; editId: string | null };
const readStateValues = (userId: string, slot: Slot, key: string, read?: ReadState) => [
  read ? 1 : 0,
  userId,
  `${slot}${key}`,
  read?.value ?? null,
  userId,
  `undo-edit:${key}`,
  read?.editId ?? null,
];

// 会話から覚える時だけ付ける、書いてよいかの条件
type TalkGuard = {
  // 覚え元の会話。消えていたら書かない
  conversationId?: string;
  // 覚え元の発言。巻き戻されていたら書かない
  messageId?: string;
  slot?: Slot;
  read?: ReadState;
};

const writeRow = (
  d1: D1Database,
  userId: string,
  key: LearnedKey | typeof RESET_KEY | ReturnType<typeof clearKey | typeof undoEditKey>,
  value: string,
  source: LearnedSource,
  now: number,
  mode: WriteMode,
  { conversationId, messageId, slot = "", read }: TalkGuard = {},
) =>
  // 戻す前や空にする前の発言の抽出が後から終わっても覚え直さん。抽出の間にアカウントや会話が
  // 消えた時も書かん。判定と書き込みの間に変わらんよう 1 文で行う。
  d1
    .prepare(
      'INSERT INTO v2_learned_preference (user_id, "key", value, source, updated_at) ' +
        "SELECT ?, ?, ?, ?, ? WHERE (? = 0 OR NOT EXISTS (" +
        "SELECT 1 FROM v2_learned_preference " +
        'WHERE user_id = ? AND "key" IN (?, ?) AND updated_at >= ?)) ' +
        "AND (? IS NULL OR EXISTS (" +
        "SELECT 1 FROM v2_conversation WHERE id = ? AND user_id = ?)) " +
        "AND NOT EXISTS (SELECT 1 FROM v2_message WHERE id = ? AND active = 0) " +
        `AND (? = 0 OR (${STORED_VALUE_SQL} IS ? AND ${STORED_VALUE_SQL} IS ?)) ` +
        'ON CONFLICT(user_id, "key") DO UPDATE SET ' +
        "value = excluded.value, source = excluded.source, " +
        ON_CONFLICT[mode],
    )
    .bind(
      userId,
      `${slot}${key}`,
      value,
      source,
      now,
      source === "talk" ? 1 : 0,
      userId,
      RESET_KEY,
      `${slot}${RESET_KEY}:${key}`,
      now,
      conversationId ?? null,
      conversationId ?? null,
      userId,
      messageId ?? null,
      ...readStateValues(userId, slot, key, read),
    );

// よく選ぶ札の空の行は「ここより後だけ数える」目印。過去の履歴から札が戻らんため。
const likedTagsMarker = (
  d1: D1Database,
  userId: string,
  now: number,
  // 最初に戻す時は newer にして、手で書いた札を空で上書きせん
  mode: WriteMode = "overwrite",
) => writeRow(d1, userId, "likedTags", "", "meet", now, mode);

const setUserPersonaText = (d1: D1Database, userId: string, value: string | null, now: number) =>
  d1
    .prepare("UPDATE v2_user_settings SET user_persona = ?, updated_at = ? WHERE user_id = ?")
    .bind(value, now, userId);

const insertSettingsRow = (d1: D1Database, userId: string, now: number) =>
  d1
    .prepare("INSERT OR IGNORE INTO v2_user_settings (user_id, updated_at) VALUES (?, ?)")
    .bind(userId, now);

// ?1=利用者 ?2=値の行 ?3=空にした時刻の行 ?4=書き換えの番号の行 ?5=書き換えの番号
const SAME_EDIT_SQL =
  "EXISTS (SELECT 1 FROM v2_learned_preference " +
  'WHERE user_id = ?1 AND "key" = ?4 AND value = ?5)';
// ?6=これより前の書き換えは戻せない時刻
const UNDOABLE_SQL =
  "EXISTS (SELECT 1 FROM v2_learned_preference " +
  'WHERE user_id = ?1 AND "key" = ?4 AND value = ?5 AND updated_at >= ?6)';
const ITEM_UNDO_KEYS_SQL = `"key" IN ('${UNDO_PREFIX}' || ?2, '${UNDO_PREFIX}' || ?3, '${UNDO_TEXT_PREFIX}' || ?2, ?4)`;

const APPLIED_EDIT_SQL = `user_id = ?1 AND "key" = '${APPLIED_EDIT_PREFIX}' || ?2`;

const undoStatement =
  (d1: D1Database, userId: string, key: LearnedKey, editId: string) =>
  (sql: string, ...rest: (number | string)[]) =>
    d1.prepare(sql).bind(userId, key, clearKey(key), undoEditKey(key), editId, ...rest);

// 別の画面が人物像を書き換える時に、同じ batch で控えを消す。残すと前の「元に戻す」で上書きされる
export const forgetPreferenceUndo = (d1: D1Database, userId: string, key: LearnedKey) =>
  d1
    .prepare(
      `DELETE FROM v2_learned_preference WHERE (user_id = ?1 AND ${ITEM_UNDO_KEYS_SQL}) ` +
        `OR (${APPLIED_EDIT_SQL})`,
    )
    .bind(userId, key, clearKey(key), undoEditKey(key));

// 控えを捨てる時は、番号だけを残す
const keepEditIdSql = (condition: string) =>
  "UPDATE OR REPLACE v2_learned_preference " +
  `SET "key" = '${APPLIED_EDIT_PREFIX}' || substr("key", 11) ` +
  `WHERE user_id = ?1 AND "key" LIKE 'undo-edit:%' AND ${condition}`;
// 番号だけになった書き換えの本文を消す
const dropRetiredCopies = (d1: D1Database, userId: string) =>
  d1
    .prepare(
      'DELETE FROM v2_learned_preference WHERE user_id = ?1 AND "key" IN (' +
        `SELECT prefix.value || substr(applied."key", ${APPLIED_EDIT_PREFIX.length + 1}) ` +
        "FROM v2_learned_preference AS applied, json_each(?2) AS prefix " +
        `WHERE applied.user_id = ?1 AND applied."key" LIKE '${APPLIED_EDIT_PREFIX}%')`,
    )
    .bind(userId, JSON.stringify([UNDO_PREFIX, `${UNDO_PREFIX}${RESET_KEY}:`, UNDO_TEXT_PREFIX]));

const rowSql = (keySql: string) =>
  "(SELECT json_array(value, source) FROM v2_learned_preference " +
  `WHERE user_id = ?1 AND "key" = ${keySql})`;
// 控えが書き換えた後と同じ。初めて空にした時は、空にした時刻の行が増えるので戻す物がある
const NOTHING_TO_UNDO_SQL =
  `${rowSql(`'${UNDO_PREFIX}' || ?2`)} IS ${rowSql("?2")} AND ` +
  `${rowSql(`'${UNDO_PREFIX}' || ?3`)} IS ${rowSql("?3")} AND ` +
  "(SELECT value FROM v2_learned_preference " +
  `WHERE user_id = ?1 AND "key" = '${UNDO_TEXT_PREFIX}' || ?2) IS ` +
  "(SELECT NULLIF(user_persona, '') FROM v2_user_settings WHERE user_id = ?1 AND ?2 = 'persona')";

// 保存の応答が届かず同じ書き換えを送り直した時は、最初の控えを残す
const keepForUndo = (
  d1: D1Database,
  userId: string,
  key: LearnedKey,
  editId: string,
  now: number,
): D1PreparedStatement[] => {
  const statement = undoStatement(d1, userId, key, editId);
  return [
    statement(
      `DELETE FROM v2_learned_preference WHERE user_id = ?1 AND ${ITEM_UNDO_KEYS_SQL} ` +
        `AND NOT ${SAME_EDIT_SQL}`,
    ),
    statement(`DELETE FROM v2_learned_preference WHERE ${APPLIED_EDIT_SQL} AND value <> ?5`),
    statement(
      'INSERT INTO v2_learned_preference (user_id, "key", value, source, updated_at) ' +
        `SELECT user_id, '${UNDO_PREFIX}' || "key", value, source, updated_at ` +
        `FROM v2_learned_preference WHERE user_id = ?1 AND "key" IN (?2, ?3) AND NOT ${SAME_EDIT_SQL}`,
    ),
    statement(
      'INSERT INTO v2_learned_preference (user_id, "key", value, source, updated_at) ' +
        `SELECT user_id, '${UNDO_TEXT_PREFIX}' || ?2, user_persona, 'manual', updated_at ` +
        "FROM v2_user_settings WHERE user_id = ?1 AND ?2 = 'persona' AND user_persona <> '' " +
        `AND NOT ${SAME_EDIT_SQL}`,
    ),
    writeRow(d1, userId, undoEditKey(key), editId, "manual", now, "overwrite"),
  ];
};

// 控えの行を丸ごと戻し、控えは消す。書き換えた後に別の書き換えや「最初に戻す」が入っていたら
// 何もせず false を返す。期限は記憶の復元とそろえ、消した文を後から戻せないようにする。
export const undoLearnedPreference = async (
  d1: D1Database,
  userId: string,
  key: LearnedKey,
  editId: string,
  now: number,
): Promise<boolean> => {
  const undoable = undoStatement(d1, userId, key, editId);
  const since = now - MEMORY_RESTORE_WINDOW_MS;
  const statement = (sql: string, ...rest: number[]) => undoable(sql, since, ...rest);
  const statements = [
    statement(
      'DELETE FROM v2_learned_preference WHERE user_id = ?1 AND "key" IN (?2, ?3) ' +
        `AND ${UNDOABLE_SQL}`,
    ),
    statement(
      'INSERT INTO v2_learned_preference (user_id, "key", value, source, updated_at) ' +
        `SELECT user_id, substr("key", ${UNDO_PREFIX.length + 1}), value, source, updated_at ` +
        "FROM v2_learned_preference WHERE user_id = ?1 " +
        `AND "key" IN ('${UNDO_PREFIX}' || ?2, '${UNDO_PREFIX}' || ?3) AND ${UNDOABLE_SQL}`,
    ),
  ];
  if (key === "persona") {
    statements.push(
      statement(
        "UPDATE v2_user_settings SET updated_at = ?7, user_persona = (" +
          "SELECT value FROM v2_learned_preference " +
          `WHERE user_id = ?1 AND "key" = '${UNDO_TEXT_PREFIX}' || ?2) ` +
          `WHERE user_id = ?1 AND ${UNDOABLE_SQL}`,
        now,
      ),
    );
  }
  const results = await d1.batch([
    ...statements,
    statement(
      `DELETE FROM v2_learned_preference WHERE user_id = ?1 AND ${ITEM_UNDO_KEYS_SQL} ` +
        `AND ${UNDOABLE_SQL}`,
    ),
  ]);
  return (results.at(-1)?.meta.changes ?? 0) > 0;
};

// 期限を過ぎた控えを消す。空にした文を、画面の約束どおり残さないため
export const purgeExpiredPreferenceUndo = async (
  d1: D1Database,
  userId: string,
  now: number,
): Promise<void> => {
  // 番号を先に付け替える。間で止まっても「元に戻す」は断られ、残った本文は次の掃除で消える
  await d1
    .prepare(keepEditIdSql("updated_at < ?2"))
    .bind(userId, now - MEMORY_RESTORE_WINDOW_MS)
    .run();
  await dropRetiredCopies(d1, userId).run();
};

const userRowStatement = (
  d1: D1Database,
  userId: string,
  key: LearnedKey,
  value: string,
  now: number,
) => {
  // 札を手で空にした時は、ここから数え直す
  if (!value && key === "likedTags") return likedTagsMarker(d1, userId, now);
  // 手書きの人物像は user_persona が持つ
  if (!value || key === "persona") return deleteRow(d1, userId, key);
  return writeRow(d1, userId, key, value, "manual", now, "overwrite");
};

// 送り直された書き換えが既に当たっていて、欄が今もその文のままなら true を返す。空にした欄へ
// 後から覚えた分は手書きでないので、空のままと見る。手書きは覚えた分で上書きされん。
// 送り直した後も「元に戻す」を押せるよう、控えがある時は期限を測り直す。
const isAlreadyApplied = async (
  d1: D1Database,
  userId: string,
  key: LearnedKey,
  value: string,
  now: number,
  editId: string,
): Promise<boolean> => {
  const statement = undoStatement(d1, userId, key, editId);
  const { meta } = await statement(
    "UPDATE v2_learned_preference " +
      'SET updated_at = CASE WHEN "key" = ?4 THEN ?6 ELSE updated_at END ' +
      `WHERE user_id = ?1 AND "key" IN (?4, '${APPLIED_EDIT_PREFIX}' || ?2) AND value = ?5 ` +
      "AND COALESCE(" +
      "(SELECT NULLIF(user_persona, '') FROM v2_user_settings WHERE user_id = ?1 AND ?2 = 'persona'), " +
      '(SELECT value FROM v2_learned_preference WHERE user_id = ?1 AND "key" = ?2 ' +
      "AND source = 'manual'), '') = ?7",
    now,
    value,
  ).run();
  return meta.changes > 0;
};

// 利用者の書き換え。空は行を消す。editId は「元に戻す」で指す、書き換え 1 回ごとの番号。
// この番号の控えが残っていれば true。戻す物が無い書き換えに、画面が「元に戻す」を出さんため
export const saveLearnedPreference = async (
  d1: D1Database,
  userId: string,
  key: LearnedKey,
  value: string,
  now: number,
  editId: string = crypto.randomUUID(),
): Promise<boolean> => {
  assertAdultOnly([value]);
  const undoRow = d1
    .prepare('SELECT 1 FROM v2_learned_preference WHERE user_id = ? AND "key" = ? AND value = ?')
    .bind(userId, undoEditKey(key), editId);
  if (await isAlreadyApplied(d1, userId, key, value, now, editId)) {
    return (await undoRow.first()) !== null;
  }
  const statements = [
    ...keepForUndo(d1, userId, key, editId, now),
    userRowStatement(d1, userId, key, value, now),
  ];
  if (!value && isTalkLearned(key)) {
    statements.push(writeRow(d1, userId, clearKey(key), "", "manual", now, "overwrite"));
  }
  if (key === "persona") {
    statements.push(
      insertSettingsRow(d1, userId, now),
      setUserPersonaText(d1, userId, value || null, now),
    );
  }
  // 控えを掃除した後に同じ書き換えが届くと、書き換えた後の値を控えてしまう。残すと「元に戻す」が
  // 何も戻さずに成功と出る。後から覚えた分と混ざらんよう、戻す時でなく保存の中で見る
  const statement = undoStatement(d1, userId, key, editId);
  statements.push(
    statement(
      keepEditIdSql(
        `"key" = ?4 AND ((${NOTHING_TO_UNDO_SQL}) OR EXISTS (` +
          `SELECT 1 FROM v2_learned_preference WHERE ${APPLIED_EDIT_SQL} AND value = ?5))`,
      ),
    ),
    dropRetiredCopies(d1, userId),
    undoRow,
  );
  const results = await d1.batch(statements);
  return (results.at(-1)?.results.length ?? 0) > 0;
};

// 会話と出会うから覚える方の書き込み
export const upsertLearnedPreference = async (
  d1: D1Database,
  userId: string,
  key: LearnedKey,
  value: string,
  source: "talk" | "meet",
  now: number,
  conversationId?: string,
): Promise<void> => {
  if (!value || findV2MinorViolation([value])) return;
  await writeRow(d1, userId, key, value, source, now, "newer", { conversationId }).run();
};

// 会話と記憶は消さん。手で書いた項目は AI がおぼえた物でないので残す。
// 「元に戻す」の控えは、消した内容が残らんよう番号だけにする
export const resetLearnedPreference = async (
  d1: D1Database,
  userId: string,
  now: number,
): Promise<void> => {
  await d1.batch([
    d1.prepare(keepEditIdSql("TRUE")).bind(userId),
    d1
      .prepare(
        "DELETE FROM v2_learned_preference WHERE user_id = ? " +
          "AND (source <> 'manual' OR \"key\" LIKE 'undo%')",
      )
      .bind(userId),
    likedTagsMarker(d1, userId, now, "newer"),
    writeRow(d1, userId, RESET_KEY, "", "manual", now, "overwrite"),
  ]);
};

// 文の頭で「俺のことは〜って呼んで」と名乗った形だけを拾う。名前は「」つきか全部カタカナの時だけで、
// 「もう」「名前で」「これから」などを呼び名に取り違えん。「呼んで」の後ろは頼みの終わり方だけ。
// 「、」「…」は「呼んで、笑ってた」のように話が続くので、終わりに数えない。
const CALL_NAME_PATTERN =
  /(?:^|[。！？!?\n])\s*(?:私|わたし|あたし|ワタシ|僕|ぼく|ボク|俺|おれ|オレ|自分)のことは[、\s]*(?:「([^「」\n]+?)」(?:って|と)|([ァ-ヶー]+)って)(?:呼んで|よんで)(?=(?:ください|下さい|ほしい|欲しい)?(?:です)?[ねよな]{0,2}(?:$|[。！？!?\s♪]))/;

// 新しい行を後ろに足す
const mergeLines = (current: Line[], fresh: Line[]): Line[] => {
  const byContent = new Map<string, Line>();
  for (const line of [...current, ...fresh]) byContent.set(line.content, line);
  return capLines([...byContent.values()]);
};

type TalkJob = {
  id: string;
  userId: string;
  conversationId: string;
  content: string;
  createdAt: number;
  // 覚え元の発言。呼び名を巻き戻しに合わせて隠すために持つ
  sourceMessageId?: string;
};

type Learning = {
  key: LearnedKey;
  mode: WriteMode;
  messageId?: string;
  // 今ある値に足した後の値
  next: (current: string | null) => Promise<string>;
};
const rowOf = (rows: Row[], key: string) => rows.find((row) => row.key === key);

const isHandwritten = async (
  d1: D1Database,
  userId: string,
  key: LearnedKey,
  rows: Row[],
  slot: Slot,
): Promise<boolean> => {
  if (rowOf(rows, `${slot}${key}`)?.source === "manual") return true;
  if (slot) return rowOf(rows, `${UNDO_TEXT_PREFIX}${key}`) !== undefined;
  return key === "persona" && (await readUserPersonaText(d1, userId)) !== "";
};

// 手で書いた物がある方には書かない
const learnInto = async (
  d1: D1Database,
  job: TalkJob,
  { key, mode, messageId, next }: Learning,
  rows: Row[],
  slot: Slot,
): Promise<D1PreparedStatement[]> => {
  if (await isHandwritten(d1, job.userId, key, rows, slot)) return [];
  const value = rowOf(rows, `${slot}${key}`)?.value ?? null;
  const editId = rowOf(rows, undoEditKey(key))?.value ?? null;
  return [
    writeRow(d1, job.userId, key, await next(value), "talk", job.createdAt, mode, {
      conversationId: job.conversationId,
      messageId,
      slot,
      read: { value, editId },
    }),
  ];
};

// 読んでから書くまでに別の書き込みが続いた時に、読み直す回数
const LEARN_ROUNDS = 5;

// 「元に戻す」を押せる間は、今の行と控えの行の両方に覚える。片方だけだと、書き換えてから
// 元に戻すまでに覚えた事が消える。前が空だと控えの行は無いので、書き換えの番号の有無で見る。
const learnRow = async (d1: D1Database, job: TalkJob, learning: Learning): Promise<void> => {
  const { key } = learning;
  const readRows = d1
    .prepare(
      'SELECT "key", value, source FROM v2_learned_preference ' +
        'WHERE user_id = ? AND "key" IN (?, ?, ?, ?) ORDER BY "key"',
    )
    .bind(job.userId, key, `${UNDO_PREFIX}${key}`, `${UNDO_TEXT_PREFIX}${key}`, undoEditKey(key));
  let { results: rows } = await readRows.all<Row>();
  for (let round = 0; round < LEARN_ROUNDS; round += 1) {
    const writes = await learnInto(d1, job, learning, rows, "");
    if (rowOf(rows, undoEditKey(key))) {
      writes.push(...(await learnInto(d1, job, learning, rows, UNDO_PREFIX)));
    }
    if (writes.length === 0) return;
    // 書く瞬間の行も同じ batch で読む。読んだ時と同じなら、書けなかった分は覚えない決まりの物
    const [before] = await d1.batch<Row>([readRows, ...writes]);
    if (JSON.stringify(before.results) === JSON.stringify(rows)) return;
    rows = before.results;
  }
  throw new Error("好みの書き込みが重なり続けた");
};

const learnCallName = async (d1: D1Database, job: TalkJob): Promise<void> => {
  const match = CALL_NAME_PATTERN.exec(job.content);
  const callName = match?.[1] ?? match?.[2];
  if (!callName || [...callName].length > CALL_NAME_MAX_CHARS) return;
  if (findV2MinorViolation([callName])) return;
  const value = job.sourceMessageId ? `${callName}\n${job.sourceMessageId}` : callName;
  await learnRow(d1, job, {
    key: "callName",
    mode: "newer",
    messageId: job.sourceMessageId,
    next: async () => value,
  });
};

// 抽出が残した記憶を、区分ごとに人物像とおすすめの場面へ写す
const copyMemoryLines = async (d1: D1Database, job: TalkJob): Promise<void> => {
  const memories = await createDb(d1)
    .select({ id: v2MemoryTable.id, category: v2MemoryTable.category })
    .from(v2MemoryTable)
    .where(like(v2MemoryTable.id, `${job.id}:%`));
  for (const [key, category] of TALK_LINE_KEYS) {
    const ids = memories
      .filter((memory) => memory.category === category)
      .map((memory) => memory.id);
    // 期限切れは上限の枠を食うので写さん。開始前の行は、開始日が来たら出せるように残す
    const today = todayKey();
    const fresh = (await readUserWideLines(d1, job.userId, ids, category)).filter(
      (line) => !isExpired(line, today),
    );
    if (fresh.length === 0) continue;
    const next = async (value: string | null) => {
      const stored = value?.split("\n") ?? [];
      const current = (await readUserWideLines(d1, job.userId, stored, category)).filter(
        (line) => !isExpired(line, today),
      );
      // 隠れた行を落とすと、進み直しても戻らない。見える行の枠は食わせず、並びは前のまま残す
      const hidden = await readHiddenIds(d1, job.userId, stored, category);
      const place = (id: string) => (stored.includes(id) ? stored.indexOf(id) : stored.length);
      return [
        ...hidden.sort((a, b) => place(a) - place(b)).slice(-TALK_LINE_LIMIT),
        ...mergeLines(current, fresh).map((line) => line.id),
      ]
        .sort((a, b) => place(a) - place(b))
        .join("\n");
    };
    await learnRow(d1, job, { key, mode: "merge", next });
  }
};

// 記憶の抽出が終わった発言 1 件から覚える。モデルは呼ばず、抽出が残した記憶だけを写す。
export const learnPreferenceFromTalk = async (d1: D1Database, job: TalkJob): Promise<void> => {
  const policy = await loadMemoryExtractionPolicy(createDb(d1), job.conversationId);
  // 覚える種類を全部切った子との会話からは、好みも覚えん
  if (policy && policy.memoryKinds.length === 0) return;
  await learnCallName(d1, job);
  await copyMemoryLines(d1, job);
};

// 話した子・とっておいた子に多い札を「よく選ぶ札」にする。
// meet の行の updated_at は「この時より後だけ数える」日時で、数え直しでは進めん。
// 読んでから書くまでの間に別の数え直しや利用者の書き換えが入ると、遅れた方が古い結果で
// 上書きするので、目印の読み取りから書き込みまで 1 文で行う。
// 数えた札が無い時は、いまある meet の行だけを空にして、行は作らん。
const REFRESH_LIKED_TAGS_SQL =
  "WITH marker AS (SELECT COALESCE(MAX(updated_at), 0) AS since, " +
  "COUNT(*) AS found FROM v2_learned_preference " +
  "WHERE user_id = ?1 AND \"key\" = 'likedTags'), " +
  "seen AS (SELECT tags FROM character WHERE id IN " +
  "(SELECT character_id FROM v2_character_keep, marker " +
  "WHERE user_id = ?1 AND kept_at > marker.since) " +
  "OR id IN (SELECT character_id FROM v2_conversation, marker " +
  "WHERE user_id = ?1 AND updated_at > marker.since)), " +
  // tags は JSON の文字列。語の有無だけを数えるので解かずに探す
  "top AS (SELECT choice.value AS tag FROM json_each(?2) AS choice " +
  "JOIN seen ON instr(seen.tags, choice.value) > 0 GROUP BY choice.key " +
  "ORDER BY COUNT(*) DESC, choice.key LIMIT ?3), " +
  "next AS (SELECT COALESCE(group_concat(tag, '・'), '') AS value FROM top) " +
  'INSERT INTO v2_learned_preference (user_id, "key", value, source, updated_at) ' +
  "SELECT ?1, 'likedTags', next.value, 'meet', marker.since FROM next, marker " +
  "WHERE next.value <> '' OR marker.found > 0 " +
  'ON CONFLICT(user_id, "key") DO UPDATE SET value = excluded.value ' +
  "WHERE v2_learned_preference.source = 'meet'";

export const refreshLikedTags = async (d1: D1Database, userId: string): Promise<void> => {
  await d1
    .prepare(REFRESH_LIKED_TAGS_SQL)
    .bind(userId, JSON.stringify(MEET_TAG_CHOICES), LIKED_TAG_COUNT)
    .run();
};

// 指示文へ足すのは呼ばれ方と人物像だけ
export const readLearnedForPrompt = async (
  d1: D1Database,
  userId: string,
): Promise<string | undefined> => {
  const { callName, persona } = await readLearnedPreference(d1, userId);
  const lines = [callName && `呼ばれ方: ${callName.value}`, persona?.value].filter(Boolean);
  if (lines.length === 0) return undefined;
  // 超えた分は人物像の末尾から落とす。絵文字の片割れは残さん
  return lines
    .join("\n")
    .slice(0, LEARNED_PROMPT_MAX_CHARS)
    .replace(/[\uD800-\uDBFF]$/, "");
};
