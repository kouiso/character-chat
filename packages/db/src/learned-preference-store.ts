// AI がおぼえた好み（v2_learned_preference）の読み書き。人物像の手書きだけは
// 既にある v2_user_settings.user_persona を正本にして、同じ物を 2 か所へ持たん。
import { and, eq, inArray, isNotNull, isNull, like, not, or } from "drizzle-orm";
import { characterTable } from "../../../src/schema/character";

import { storedCharacterContentSchema } from "./character-version";
import { assertAdultOnly } from "./character-version-store";
import { createDb } from "./client";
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
  by: "id" | "content",
  keys: string[],
  category: TalkCategory,
): Promise<DatedLine[]> => {
  if (keys.length === 0) return [];
  const column = by === "id" ? v2MemoryTable.id : v2MemoryTable.content;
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
        inArray(column, keys),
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
  const today = todayKey();
  // 同じ文の記憶が複数ある時は、期間内の行に引き当てる
  lines.sort((a, b) => Number(isInPeriod(b, today)) - Number(isInPeriod(a, today)));
  return keys.flatMap((key) => {
    const line = lines.find((row) => row[by] === key);
    if (!line) return [];
    const { id, content, validFrom, validUntil } = line;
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
): Promise<DatedLine[]> => readUserWideLines(d1, userId, "id", value.split("\n"), category);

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

// 「元に戻す」で届くのは名前だけなので、覚え元の発言を日時から引き直す
const storedTalkCallName = async (
  d1: D1Database,
  userId: string,
  name: string,
  createdAt: number,
): Promise<string> => {
  const source = await d1
    .prepare(
      "SELECT m.id FROM v2_message m " +
        "JOIN v2_conversation c ON c.id = m.conversation_id " +
        "WHERE c.user_id = ? AND m.role = 'user' AND m.created_at = ? " +
        "AND instr(m.content, ?) > 0 ORDER BY m.active DESC LIMIT 1",
    )
    .bind(userId, createdAt, name)
    .first<{ id: string }>();
  return source ? `${name}\n${source.id}` : name;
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

const writeRow = (
  d1: D1Database,
  userId: string,
  key: LearnedKey | typeof RESET_KEY | ReturnType<typeof clearKey>,
  value: string,
  source: LearnedSource,
  now: number,
  mode: WriteMode,
  // 覚え元の会話。消えていたら書かない
  conversationId: string | null = null,
  // 覚え元の発言。巻き戻されていたら書かない
  messageId: string | null = null,
) => {
  // 戻す前や空にする前の発言の抽出が後から終わっても覚え直さん。抽出の間にアカウントや会話が
  // 消えた時も書かん。判定と書き込みの間に変わらんよう 1 文で行う。
  // 「元に戻す」（overwrite）は利用者の操作なので通す
  const cutByReset = source === "talk" && mode !== "overwrite";
  return d1
    .prepare(
      'INSERT INTO v2_learned_preference (user_id, "key", value, source, updated_at) ' +
        "SELECT ?, ?, ?, ?, ? WHERE (? = 0 OR NOT EXISTS (" +
        "SELECT 1 FROM v2_learned_preference " +
        'WHERE user_id = ? AND "key" IN (?, ?) AND updated_at >= ?)) ' +
        "AND (? IS NULL OR EXISTS (" +
        "SELECT 1 FROM v2_conversation WHERE id = ? AND user_id = ?)) " +
        "AND NOT EXISTS (SELECT 1 FROM v2_message WHERE id = ? AND active = 0) " +
        'ON CONFLICT(user_id, "key") DO UPDATE SET ' +
        "value = excluded.value, source = excluded.source, " +
        ON_CONFLICT[mode],
    )
    .bind(
      userId,
      key,
      value,
      source,
      now,
      cutByReset ? 1 : 0,
      userId,
      RESET_KEY,
      `${RESET_KEY}:${key}`,
      now,
      conversationId,
      conversationId,
      userId,
      messageId,
    );
};

// よく選ぶ札の空の行は「ここより後だけ数える」目印。過去の履歴から札が戻らんため。
const likedTagsMarker = (
  d1: D1Database,
  userId: string,
  now: number,
  // 最初に戻す時は newer にして、手で書いた札を空で上書きせん
  mode: WriteMode = "overwrite",
) => writeRow(d1, userId, "likedTags", "", "meet", now, mode);

// 手で書く前の目印の時刻を残す行。「元に戻す」で、書く前と同じ所から数え直すために使う。
// 手で書いた札を書き直す時は、最初に書く前の時刻をそのまま残す。最初に戻すと一緒に消える。
const keepLikedTagsMarker = (d1: D1Database, userId: string) =>
  d1
    .prepare(
      'INSERT INTO v2_learned_preference (user_id, "key", value, source, updated_at) ' +
        "SELECT ?1, ?2, '', 'meet', COALESCE(MAX(updated_at), 0) FROM v2_learned_preference " +
        "WHERE user_id = ?1 AND \"key\" = 'likedTags' " +
        "HAVING COALESCE(MAX(source), '') <> 'manual' " +
        'ON CONFLICT(user_id, "key") DO UPDATE SET updated_at = excluded.updated_at',
    )
    .bind(userId, clearKey("likedTags"));

const restoreLikedTagsMarker = (d1: D1Database, userId: string, now: number) =>
  d1
    .prepare(
      "UPDATE v2_learned_preference SET value = '', source = 'meet', updated_at = COALESCE((" +
        'SELECT updated_at FROM v2_learned_preference WHERE user_id = ?1 AND "key" = ?2), ?3) ' +
        "WHERE user_id = ?1 AND \"key\" = 'likedTags'",
    )
    .bind(userId, clearKey("likedTags"), now);

const setUserPersonaText = (d1: D1Database, userId: string, value: string | null, now: number) =>
  d1
    .prepare("UPDATE v2_user_settings SET user_persona = ?, updated_at = ? WHERE user_id = ?")
    .bind(value, now, userId);

const insertSettingsRow = (d1: D1Database, userId: string, now: number) =>
  d1
    .prepare("INSERT OR IGNORE INTO v2_user_settings (user_id, updated_at) VALUES (?, ?)")
    .bind(userId, now);

const emptyRowStatement = (
  d1: D1Database,
  userId: string,
  key: LearnedKey,
  source: LearnedSource,
  now: number,
) => {
  if (key !== "likedTags") return deleteRow(d1, userId, key);
  // 手で空にした時はここから数え直す。「元に戻す」で空に戻す時は source が meet で届く
  return source === "manual"
    ? likedTagsMarker(d1, userId, now)
    : restoreLikedTagsMarker(d1, userId, now);
};

const userRowStatement = async (
  d1: D1Database,
  userId: string,
  key: LearnedKey,
  value: string,
  source: LearnedSource,
  now: number,
  // 行に残す日時。「元に戻す」は前の日時のまま戻す
  at: number,
) => {
  if (!value) return emptyRowStatement(d1, userId, key, source, now);
  // 手書きの人物像は user_persona が持つ
  if (key === "persona" && source === "manual") return deleteRow(d1, userId, key);
  if (key === "callName" && source === "talk") {
    const stored = await storedTalkCallName(d1, userId, value, at);
    return writeRow(d1, userId, key, stored, source, at, "overwrite");
  }
  const category = source === "talk" ? talkCategory(key) : undefined;
  if (!category) {
    return writeRow(d1, userId, key, value, source, at, "overwrite");
  }
  // 「元に戻す」で届くのは文なので、元の記憶の id に引き直す
  const lines = await readUserWideLines(d1, userId, "content", value.split("\n"), category);
  return lines.length === 0
    ? deleteRow(d1, userId, key)
    : writeRow(d1, userId, key, lines.map((line) => line.id).join("\n"), source, at, "overwrite");
};

// 利用者の書き換え。空は行を消す。source と updatedAt は「元に戻す」で前の行へ戻すために受ける。
// よく選ぶ札の日時は数え始めの目印なので、戻した時に進めると前の履歴が数えられなくなる。
export const saveLearnedPreference = async (
  d1: D1Database,
  userId: string,
  key: LearnedKey,
  value: string,
  source: LearnedSource,
  now: number,
  updatedAt?: number,
): Promise<void> => {
  assertAdultOnly([value]);
  const at = source === "manual" ? now : Math.min(updatedAt ?? now, now);
  const statements = [await userRowStatement(d1, userId, key, value, source, now, at)];
  if (key === "likedTags" && source === "manual") {
    statements.unshift(keepLikedTagsMarker(d1, userId));
  }
  if (!value && isTalkLearned(key)) {
    statements.push(writeRow(d1, userId, clearKey(key), "", "manual", now, "overwrite"));
  }
  if (key === "persona") {
    const written = source === "manual" && value ? value : null;
    statements.push(
      insertSettingsRow(d1, userId, now),
      setUserPersonaText(d1, userId, written, now),
    );
  }
  await d1.batch(statements);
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
  await writeRow(d1, userId, key, value, source, now, "newer", conversationId).run();
};

// 会話と記憶は消さん。手で書いた項目は AI がおぼえた物でないので残す
export const resetLearnedPreference = async (
  d1: D1Database,
  userId: string,
  now: number,
): Promise<void> => {
  await d1.batch([
    d1
      .prepare("DELETE FROM v2_learned_preference WHERE user_id = ? AND source <> 'manual'")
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

const learnCallName = async (d1: D1Database, job: TalkJob): Promise<void> => {
  const match = CALL_NAME_PATTERN.exec(job.content);
  const callName = match?.[1] ?? match?.[2];
  if (!callName || [...callName].length > CALL_NAME_MAX_CHARS) return;
  if (findV2MinorViolation([callName])) return;
  const value = job.sourceMessageId ? `${callName}\n${job.sourceMessageId}` : callName;
  await writeRow(
    d1,
    job.userId,
    "callName",
    value,
    "talk",
    job.createdAt,
    "newer",
    job.conversationId,
    job.sourceMessageId,
  ).run();
};

// 抽出が残した記憶を、区分ごとに人物像とおすすめの場面へ写す
const copyMemoryLines = async (d1: D1Database, job: TalkJob): Promise<void> => {
  const memories = await createDb(d1)
    .select({ id: v2MemoryTable.id, category: v2MemoryTable.category })
    .from(v2MemoryTable)
    .where(like(v2MemoryTable.id, `${job.id}:%`));
  const { results } = await d1
    .prepare('SELECT "key", value, source FROM v2_learned_preference WHERE user_id = ?')
    .bind(job.userId)
    .all<Row>();
  const written = await readUserPersonaText(d1, job.userId);
  for (const [key, category] of TALK_LINE_KEYS) {
    const row = results.find((entry) => entry.key === key);
    if (row?.source === "manual" || (key === "persona" && written)) continue;
    const ids = memories
      .filter((memory) => memory.category === category)
      .map((memory) => memory.id);
    // 期限切れは上限の枠を食うので写さん。開始前の行は、開始日が来たら出せるように残す
    const today = todayKey();
    const fresh = (await readUserWideLines(d1, job.userId, "id", ids, category)).filter(
      (line) => !isExpired(line, today),
    );
    if (fresh.length === 0) continue;
    const current = row
      ? (await readStoredLines(d1, job.userId, row.value, category)).filter(
          (line) => !isExpired(line, today),
        )
      : [];
    // 隠れた行を落とすと、進み直しても戻らない。見える行の枠は食わせず、並びは前のまま残す
    const stored = row?.value.split("\n") ?? [];
    const hidden = await readHiddenIds(d1, job.userId, stored, category);
    const place = (id: string) => (stored.includes(id) ? stored.indexOf(id) : stored.length);
    const value = [
      ...hidden.sort((a, b) => place(a) - place(b)).slice(-TALK_LINE_LIMIT),
      ...mergeLines(current, fresh).map((line) => line.id),
    ]
      .sort((a, b) => place(a) - place(b))
      .join("\n");
    await writeRow(
      d1,
      job.userId,
      key,
      value,
      "talk",
      job.createdAt,
      "merge",
      job.conversationId,
    ).run();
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
