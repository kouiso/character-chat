// AI がおぼえた好み（v2_learned_preference）の読み書き。人物像の手書きだけは
// 既にある v2_user_settings.user_persona を正本にして、同じ物を 2 か所へ持たん。
import { and, eq, inArray, like } from "drizzle-orm";
import { findMinorViolation } from "../../../functions/api/lib/minor-guard";
import { characterTable } from "../../../src/schema/character";

import { storedCharacterContentSchema } from "./character-version";
import { assertAdultOnly } from "./character-version-store";
import { createDb } from "./client";
import { loadMemoryExtractionPolicy } from "./memory-extraction-store";
import { isAboutUserOnly, userWideMemoryConditions } from "./memory-scope";
import { characterVersionTable, v2ConversationTable, v2MemoryTable } from "./v2-schema";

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

// 子をまたいで出してよい行だけを返す。記憶は直すと中身も区分も変わるので、読むたびに確かめる。
const readUserWideLines = async (
  d1: D1Database,
  userId: string,
  by: "id" | "content",
  keys: string[],
  category: TalkCategory,
): Promise<Line[]> => {
  if (keys.length === 0) return [];
  const column = by === "id" ? v2MemoryTable.id : v2MemoryTable.content;
  const rows = await createDb(d1)
    .select({
      id: v2MemoryTable.id,
      content: v2MemoryTable.content,
      versionJson: characterVersionTable.contentJson,
    })
    .from(v2MemoryTable)
    .innerJoin(v2ConversationTable, eq(v2ConversationTable.id, v2MemoryTable.conversationId))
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
      !findMinorViolation([row.content]) &&
      (category !== "long" ||
        isAboutUserOnly(row.content, [...names, versionName(row.versionJson)])),
  );
  return keys.flatMap((key) => {
    const line = lines.find((row) => row[by] === key);
    return line ? [{ id: line.id, content: line.content }] : [];
  });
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
): Promise<Line[]> =>
  readUserWideLines(d1, userId, "id", value.split("\n").slice(-TALK_LINE_LIMIT), category);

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
  for (const row of results) {
    if (!isLearnedKey(row.key)) continue;
    const category = row.source === "talk" ? talkCategory(row.key) : undefined;
    const value = category
      ? (await readStoredLines(d1, userId, row.value, category))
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

const writeRow = (
  d1: D1Database,
  userId: string,
  key: LearnedKey,
  value: string,
  source: LearnedSource,
  now: number,
  mode: WriteMode,
) =>
  d1
    .prepare(
      'INSERT INTO v2_learned_preference (user_id, "key", value, source, updated_at) ' +
        'VALUES (?, ?, ?, ?, ?) ON CONFLICT(user_id, "key") DO UPDATE SET ' +
        "value = excluded.value, source = excluded.source, " +
        ON_CONFLICT[mode],
    )
    .bind(userId, key, value, source, now);

// よく選ぶ札の空の行は「ここより後だけ数える」目印。過去の履歴から札が戻らんため。
const likedTagsMarker = (d1: D1Database, userId: string, now: number) =>
  writeRow(d1, userId, "likedTags", "", "meet", now, "overwrite");

const setUserPersonaText = (d1: D1Database, userId: string, value: string | null, now: number) =>
  d1
    .prepare("UPDATE v2_user_settings SET user_persona = ?, updated_at = ? WHERE user_id = ?")
    .bind(value, now, userId);

const insertSettingsRow = (d1: D1Database, userId: string, now: number) =>
  d1
    .prepare("INSERT OR IGNORE INTO v2_user_settings (user_id, updated_at) VALUES (?, ?)")
    .bind(userId, now);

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
  if (!value) {
    return key === "likedTags" ? likedTagsMarker(d1, userId, now) : deleteRow(d1, userId, key);
  }
  // 手書きの人物像は user_persona が持つ
  if (key === "persona" && source === "manual") return deleteRow(d1, userId, key);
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
): Promise<void> => {
  if (!value || findMinorViolation([value])) return;
  await writeRow(d1, userId, key, value, source, now, "newer").run();
};

// 会話と記憶は消さん
export const resetLearnedPreference = async (
  d1: D1Database,
  userId: string,
  now: number,
): Promise<void> => {
  await d1.batch([
    d1.prepare("DELETE FROM v2_learned_preference WHERE user_id = ?").bind(userId),
    likedTagsMarker(d1, userId, now),
    setUserPersonaText(d1, userId, null, now),
  ]);
};

// 文の頭で「俺のことは〜って呼んで」と名乗った形だけを拾う。名前は「」つきか全部カタカナの時だけで、
// 「もう」「名前で」「これから」などを呼び名に取り違えん。「呼んで」の後ろは頼みの終わり方だけ。
// 「、」「…」は「呼んで、笑ってた」のように話が続くので、終わりに数えない。
const CALL_NAME_PATTERN =
  /(?:^|[。！？!?\n])\s*(?:私|わたし|あたし|ワタシ|僕|ぼく|ボク|俺|おれ|オレ|自分)のことは[、\s]*(?:「([^「」\n]+?)」(?:って|と)|([ァ-ヶー]+)って)(?:呼んで|よんで)(?=(?:ください|下さい|ほしい|欲しい)?(?:です)?[ねよな]{0,2}(?:$|[。！？!?\s♪]))/;

// 新しい行を後ろに足し、上限を超えた分は前から落とす
const mergeLines = (current: Line[], fresh: Line[]): Line[] => {
  const byContent = new Map<string, Line>();
  for (const line of [...current, ...fresh]) byContent.set(line.content, line);
  const lines = [...byContent.values()].slice(-TALK_LINE_LIMIT);
  while (lines.map((line) => line.content).join("\n").length > LEARNED_TEXT_MAX_CHARS) {
    lines.shift();
  }
  return lines;
};

type TalkJob = {
  id: string;
  userId: string;
  conversationId: string;
  content: string;
  createdAt: number;
};

const learnCallName = async (d1: D1Database, job: TalkJob): Promise<void> => {
  const match = CALL_NAME_PATTERN.exec(job.content);
  const callName = match?.[1] ?? match?.[2];
  if (!callName || [...callName].length > CALL_NAME_MAX_CHARS) return;
  await upsertLearnedPreference(d1, job.userId, "callName", callName, "talk", job.createdAt);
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
    const fresh = await readUserWideLines(d1, job.userId, "id", ids, category);
    if (fresh.length === 0) continue;
    const current = row ? await readStoredLines(d1, job.userId, row.value, category) : [];
    const value = mergeLines(current, fresh)
      .map((line) => line.id)
      .join("\n");
    await writeRow(d1, job.userId, key, value, "talk", job.createdAt, "merge").run();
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
export const refreshLikedTags = async (d1: D1Database, userId: string): Promise<void> => {
  const marker = await d1
    .prepare(
      "SELECT source, updated_at FROM v2_learned_preference " +
        "WHERE user_id = ? AND \"key\" = 'likedTags'",
    )
    .bind(userId)
    .first<{ source: LearnedSource; updated_at: number }>();
  if (marker?.source === "manual") return;
  const since = marker?.updated_at ?? 0;
  const { results } = await d1
    .prepare(
      "SELECT tags FROM character WHERE id IN " +
        "(SELECT character_id FROM v2_character_keep WHERE user_id = ? AND kept_at > ?) " +
        "OR id IN " +
        "(SELECT character_id FROM v2_conversation WHERE user_id = ? AND updated_at > ?)",
    )
    .bind(userId, since, userId, since)
    .all<{ tags: string | null }>();
  // tags は JSON の文字列。語の有無だけを数えるので解かずに探す
  const top = MEET_TAG_CHOICES.map((tag) => ({
    tag,
    count: results.filter((row) => row.tags?.includes(tag)).length,
  }))
    .filter((entry) => entry.count > 0)
    .sort((a, b) => b.count - a.count)
    .slice(0, LIKED_TAG_COUNT)
    .map((entry) => entry.tag);
  if (top.length === 0) {
    await d1
      .prepare(
        "UPDATE v2_learned_preference SET value = '' " +
          "WHERE user_id = ? AND \"key\" = 'likedTags' AND source = 'meet'",
      )
      .bind(userId)
      .run();
    return;
  }
  await writeRow(d1, userId, "likedTags", top.join("・"), "meet", since, "newer").run();
};

// 指示文へ足すのは呼ばれ方と人物像だけ
export const readLearnedForPrompt = async (
  d1: D1Database,
  userId: string,
): Promise<string | undefined> => {
  const { callName, persona } = await readLearnedPreference(d1, userId);
  const lines = [callName && `呼ばれ方: ${callName.value}`, persona?.value].filter(Boolean);
  return lines.length > 0 ? lines.join("\n") : undefined;
};
