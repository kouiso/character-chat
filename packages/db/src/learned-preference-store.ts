// AI がおぼえた好み（v2_learned_preference）の読み書き。人物像の手書きだけは
// 既にある v2_user_settings.user_persona を正本にして、同じ物を 2 か所へ持たん。
import { and, eq, inArray, isNull, like } from "drizzle-orm";
import { findMinorViolation } from "../../../functions/api/lib/minor-guard";

import { assertAdultOnly } from "./character-version-store";
import { createDb } from "./client";
import { loadMemoryExtractionPolicy } from "./memory-extraction-store";
import { sourceOnActiveBranch } from "./memory-scope";
import { v2ConversationTable, v2MemoryTable } from "./v2-schema";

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

// 写した行のうち、元の記憶が今も生きている物だけを返す。消した・直した記憶が好みに残らんため。
const liveLines = async (d1: D1Database, userId: string, value: string): Promise<string[]> => {
  const lines = value.split("\n").slice(-TALK_LINE_LIMIT);
  const found = await createDb(d1)
    .select({ content: v2MemoryTable.content })
    .from(v2MemoryTable)
    .innerJoin(v2ConversationTable, eq(v2ConversationTable.id, v2MemoryTable.conversationId))
    .where(
      and(
        eq(v2ConversationTable.userId, userId),
        inArray(v2MemoryTable.content, lines),
        isNull(v2MemoryTable.deletedAt),
        isNull(v2MemoryTable.supersededBy),
        sourceOnActiveBranch,
      ),
    );
  const live = new Set(found.map((row) => row.content));
  return lines.filter((line) => live.has(line));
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
  for (const row of results) {
    if (!isLearnedKey(row.key)) continue;
    const fromTalk = row.source === "talk" && TALK_LINE_KEYS.some(([key]) => key === row.key);
    const value = fromTalk ? (await liveLines(d1, userId, row.value)).join("\n") : row.value;
    if (value) result[row.key] = { value, source: row.source, updatedAt: row.updated_at };
  }
  const written = await readUserPersonaText(d1, userId);
  if (written) result.persona = { value: written, source: "manual", updatedAt: null };
  return result;
};

const deleteRow = (d1: D1Database, userId: string, key: LearnedKey) =>
  d1.prepare('DELETE FROM v2_learned_preference WHERE user_id = ? AND "key" = ?').bind(userId, key);

const writeRow = (
  d1: D1Database,
  userId: string,
  key: LearnedKey,
  value: string,
  source: LearnedSource,
  now: number,
  // 自動で覚える時は、手で書いた行と、より新しい会話の行を上書きせん
  keepNewer: boolean,
) =>
  d1
    .prepare(
      'INSERT INTO v2_learned_preference (user_id, "key", value, source, updated_at) ' +
        'VALUES (?, ?, ?, ?, ?) ON CONFLICT(user_id, "key") DO UPDATE SET ' +
        "value = excluded.value, source = excluded.source, updated_at = excluded.updated_at" +
        (keepNewer
          ? " WHERE v2_learned_preference.source <> 'manual' " +
            "AND v2_learned_preference.updated_at <= excluded.updated_at"
          : ""),
    )
    .bind(userId, key, value, source, now);

const setUserPersonaText = (d1: D1Database, userId: string, value: string | null, now: number) =>
  d1
    .prepare("UPDATE v2_user_settings SET user_persona = ?, updated_at = ? WHERE user_id = ?")
    .bind(value, now, userId);

const insertSettingsRow = (d1: D1Database, userId: string, now: number) =>
  d1
    .prepare("INSERT OR IGNORE INTO v2_user_settings (user_id, updated_at) VALUES (?, ?)")
    .bind(userId, now);

// 利用者の書き換え。空は行を消す。source は「元に戻す」で前の出どころへ戻すために受ける。
export const saveLearnedPreference = async (
  d1: D1Database,
  userId: string,
  key: LearnedKey,
  value: string,
  source: LearnedSource,
  now: number,
): Promise<void> => {
  assertAdultOnly([value]);
  const written = key === "persona" && source === "manual";
  const statements = [
    !value || written
      ? deleteRow(d1, userId, key)
      : writeRow(d1, userId, key, value, source, now, false),
  ];
  if (key === "persona") {
    statements.push(
      insertSettingsRow(d1, userId, now),
      setUserPersonaText(d1, userId, written && value ? value : null, now),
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
  await writeRow(d1, userId, key, value, source, now, true).run();
};

// 会話と記憶は消さん
export const resetLearnedPreference = async (
  d1: D1Database,
  userId: string,
  now: number,
): Promise<void> => {
  await d1.batch([
    d1.prepare("DELETE FROM v2_learned_preference WHERE user_id = ?").bind(userId),
    setUserPersonaText(d1, userId, null, now),
  ]);
};

// 名乗りがはっきりした形だけを拾う。曖昧な言い方から呼び名を作らん。
const CALL_NAME_PATTERN =
  /(?:(?:私|僕|俺|わたし|ぼく|おれ|自分)のことは|呼び方は)[、\s]*「?([^\s「」、。！？!?]+?)」?(?:って|と)(?:呼んで|よんで)/;

const mergeLines = (current: string[], fresh: string[]): string => {
  const lines = [...new Set([...current, ...fresh])].slice(-TALK_LINE_LIMIT);
  while (lines.join("\n").length > LEARNED_TEXT_MAX_CHARS) lines.shift();
  return lines.join("\n");
};

type TalkJob = {
  id: string;
  userId: string;
  conversationId: string;
  content: string;
  createdAt: number;
};

const learnCallName = async (d1: D1Database, job: TalkJob): Promise<void> => {
  const callName = CALL_NAME_PATTERN.exec(job.content)?.[1];
  if (!callName || [...callName].length > CALL_NAME_MAX_CHARS) return;
  await upsertLearnedPreference(d1, job.userId, "callName", callName, "talk", job.createdAt);
};

// 抽出が残した記憶を、区分ごとに人物像とおすすめの場面へ写す
const copyMemoryLines = async (d1: D1Database, job: TalkJob): Promise<void> => {
  const memories = await createDb(d1)
    .select({ content: v2MemoryTable.content, category: v2MemoryTable.category })
    .from(v2MemoryTable)
    .where(and(like(v2MemoryTable.id, `${job.id}:%`), isNull(v2MemoryTable.deletedAt)));
  const current = await readLearnedPreference(d1, job.userId);
  for (const [key, category] of TALK_LINE_KEYS) {
    // 行は改行で区切って持つので、改行を含む記憶は写さない
    const fresh = memories
      .filter((memory) => memory.category === category && !memory.content.includes("\n"))
      .map((memory) => memory.content)
      .filter((content) => !findMinorViolation([content]));
    const entry = current[key];
    if (fresh.length === 0 || entry?.source === "manual") continue;
    const merged = mergeLines(entry?.value.split("\n") ?? [], fresh);
    await upsertLearnedPreference(d1, job.userId, key, merged, "talk", job.createdAt);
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
export const refreshLikedTags = async (
  d1: D1Database,
  userId: string,
  now: number,
): Promise<void> => {
  const { results } = await d1
    .prepare(
      "SELECT tags FROM character WHERE id IN " +
        "(SELECT character_id FROM v2_character_keep WHERE user_id = ?) " +
        "OR id IN (SELECT character_id FROM v2_conversation WHERE user_id = ?)",
    )
    .bind(userId, userId)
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
        "DELETE FROM v2_learned_preference WHERE user_id = ? AND \"key\" = 'likedTags' AND source = 'meet'",
      )
      .bind(userId)
      .run();
    return;
  }
  await upsertLearnedPreference(d1, userId, "likedTags", top.join("・"), "meet", now);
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
