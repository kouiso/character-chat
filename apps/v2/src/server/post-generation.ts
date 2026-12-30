// つぶやきと日記を書く（#335）。1 日 1 回、前の日に話した子だけ。alarm から呼ぶ。
import {
  createDb,
  findPost,
  hasDiary,
  insertDiary,
  insertPost,
  loadDayTalk,
  readSafeMode,
  type DayTalk,
  type PostScope,
  type V2Db,
} from "@v2/db";
import { createOpenRouterModel } from "@v2/engine";
import { stripToneTags } from "@v2/judge";

import { readCharacter } from "./character-data.server";
import { LOCAL_USER_ID } from "./identity";
import { jstDateKey, jstDayStartMs } from "./jst-date";
import { MINOR_PROMPT_LINE } from "./minor-guard";

import type { BaseChatModel } from "@langchain/core/language_models/chat_models";

const DAY_MS = 86_400_000;
const TALK_LIMIT = 20;
const POST_MAX = 200;
const DIARY_MAX = 400;
const INNER_MAX = 120;

export type PostGenerationDeps = {
  db: V2Db;
  model: BaseChatModel;
  loadCharacter: (characterId: string) => Promise<{ systemPrompt: string; name: string } | null>;
  now?: () => number;
};

export type PostGenerationResult = {
  post: { id: string; body: string } | null;
  diary: { day: string; body: string } | null;
};

const clean = (raw: string): string =>
  stripToneTags(raw)
    .replace(/<\/?(?:response|action|dialogue|inner|think)[^>]*>/g, "")
    .trim();

const buildPrompt = (systemPrompt: string, talk: DayTalk, instruction: string[]): string =>
  [
    systemPrompt,
    "",
    "きのうのやり取り:",
    ...talk.messages.map((row) => `${row.role === "user" ? "ユーザー" : "あなた"}: ${row.content}`),
    "",
    ...instruction,
    MINOR_PROMPT_LINE,
  ].join("\n");

const POST_INSTRUCTION = [
  "【指示】きのうのやり取りを踏まえて、あなたのつぶやきを 1 件、キャラの口調で書いてください。",
  "1〜2 文の短い文にして、つぶやきの本文だけを出力してください。",
];

const DIARY_INSTRUCTION = [
  "【指示】きのうのやり取りを踏まえて、あなたの日記を、キャラの口調で書いてください。",
  "本文は 2〜4 行にしてください。",
  "最後の行に「心の声：」で始めて、本文に書かなかった本音を 1 文で書いてください。",
];

const write = async (model: BaseChatModel, prompt: string): Promise<string> => {
  const response = await model.invoke([{ role: "user", content: prompt }]);
  return clean(typeof response.content === "string" ? response.content : "");
};

const INNER_LINE = /^心の声\s*[:：]\s*/;

export const splitDiary = (text: string): { body: string; inner: string } => {
  const lines = text.split("\n").map((line) => line.trim());
  const inner = lines.find((line) => INNER_LINE.test(line))?.replace(INNER_LINE, "") ?? "";
  const body = lines.filter((line) => line !== "" && !INNER_LINE.test(line)).join("\n");
  return { body: body.slice(0, DIARY_MAX), inner: inner.slice(0, INNER_MAX) };
};

type Writing = {
  deps: PostGenerationDeps;
  scope: PostScope;
  systemPrompt: string;
  talk: DayTalk;
  now: number;
};

const writePost = async ({
  deps,
  scope,
  systemPrompt,
  talk,
  now,
}: Writing): Promise<PostGenerationResult["post"]> => {
  // id を日付で決めるので、alarm が重なっても 1 日 1 件のまま
  const id = `${scope.userId}:${scope.characterId}:${jstDateKey(now)}`;
  // 書き済みの日は model を呼ばない
  if (await findPost(deps.db, scope, id)) return null;
  const text = await write(deps.model, buildPrompt(systemPrompt, talk, POST_INSTRUCTION));
  const body = text.slice(0, POST_MAX);
  if (!body) return null;
  return (await insertPost(deps.db, { ...scope, id, body, createdAt: now })) ? { id, body } : null;
};

const writeDiary = async ({
  deps,
  scope,
  systemPrompt,
  talk,
  now,
}: Writing): Promise<PostGenerationResult["diary"]> => {
  const day = jstDateKey(jstDayStartMs(now) - DAY_MS);
  if (await hasDiary(deps.db, scope, day)) return null;
  const diary = splitDiary(
    await write(deps.model, buildPrompt(systemPrompt, talk, DIARY_INSTRUCTION)),
  );
  if (!diary.body) return null;
  const row = { ...scope, day, ...diary, conversationId: talk.conversationId, createdAt: now };
  return (await insertDiary(deps.db, row)) ? { day, body: diary.body } : null;
};

export const generateDailyPosts = async (
  deps: PostGenerationDeps,
  characterId: string,
): Promise<PostGenerationResult> => {
  const now = deps.now?.() ?? Date.now();
  const scope = { userId: LOCAL_USER_ID, characterId };
  const todayStart = jstDayStartMs(now);
  const talk = await loadDayTalk(deps.db, scope, {
    from: todayStart - DAY_MS,
    to: todayStart,
    limit: TALK_LIMIT,
  });
  const character = talk ? await deps.loadCharacter(characterId) : null;
  if (!talk || !character) return { post: null, diary: null };
  const writing = { deps, scope, systemPrompt: character.systemPrompt, talk, now };
  const post = await writePost(writing);
  return { post, diary: await writeDiary(writing) };
};

export const createEnvPostGeneration = async (env: {
  DB: Parameters<typeof createDb>[0];
  OPENROUTER_API_KEY?: string;
  V2_MODEL?: string;
  V2_OPENROUTER_BASE_URL?: string;
  V2_SAFE_MODEL_CHAIN?: string;
}): Promise<PostGenerationDeps> => ({
  db: createDb(env.DB),
  model: createOpenRouterModel(
    {
      OPENROUTER_API_KEY: env.OPENROUTER_API_KEY,
      V2_MODEL: env.V2_MODEL,
      V2_OPENROUTER_BASE_URL: env.V2_OPENROUTER_BASE_URL,
      V2_SAFE_MODEL_CHAIN: env.V2_SAFE_MODEL_CHAIN,
    },
    { safeMode: await readSafeMode(env.DB, LOCAL_USER_ID) },
  ),
  loadCharacter: async (characterId) => (await readCharacter(characterId)).ok ?? null,
});
