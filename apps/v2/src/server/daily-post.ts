// 1 日 1 回の仕事（#335）。きのう話した子ごとに、つぶやきと日記を書いて知らせる。
import { describeError, listTalkedCharacterIds } from "@v2/db";

import { LOCAL_USER_ID } from "./identity";
import { jstDateKey, jstDayStartMs } from "./jst-date";
import { reportFailure } from "./log";
import { createEnvPostGeneration, generateDailyPosts } from "./post-generation";
import { createNoticePush, type NoticePush } from "./proactive-sink";

import type { PostGenerationDeps } from "./post-generation";

const DAY_MS = 86_400_000;
// 日付が変わりきってから書く。板の見本の日記も 3 時台。
const DAILY_HOUR_MS = 3 * 60 * 60 * 1000;

export const nextDailyPostAt = (now: number): number => jstDayStartMs(now) + DAY_MS + DAILY_HOUR_MS;

export type DailyPostDeps = PostGenerationDeps & { push?: NoticePush; env?: unknown };

const writeAndNotify = async (deps: DailyPostDeps, characterId: string, now: number) => {
  const { post, diary } = await generateDailyPosts(deps, characterId);
  // 書き済みの日は両方 null なので、同じ日に 2 回起きても知らせは 1 通になる
  const written = post ?? diary;
  if (!written) return;
  const character = await deps.loadCharacter(characterId);
  if (!character) return;
  await deps.push?.({
    kind: "feed",
    characterName: character.name,
    text: written.body,
    url: `/characters/${encodeURIComponent(characterId)}/${post ? "feed" : "diary"}`,
    tag: `feed:${characterId}:${jstDateKey(now)}`,
  });
};

export const runDailyPosts = async (deps: DailyPostDeps): Promise<void> => {
  const now = deps.now?.() ?? Date.now();
  const todayStart = jstDayStartMs(now);
  const characterIds = await listTalkedCharacterIds(deps.db, LOCAL_USER_ID, {
    from: todayStart - DAY_MS,
    to: todayStart,
  });
  for (const characterId of characterIds) {
    // 1 人で転んでも、ほかの子の分は書く
    try {
      await writeAndNotify(deps, characterId, now);
    } catch (error) {
      reportFailure(deps.env, {
        event: "daily_post_failed",
        level: "error",
        reason: describeError(error),
      });
    }
  }
};

export const createEnvDailyPost = async (
  env: Parameters<typeof createEnvPostGeneration>[0] & Parameters<typeof createNoticePush>[1],
): Promise<DailyPostDeps> => {
  const deps = await createEnvPostGeneration(env);
  return { ...deps, env, push: createNoticePush(deps.db, env) };
};
