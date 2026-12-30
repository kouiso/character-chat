// つぶやきと日記の API（#335）。
import {
  createDb,
  describeError,
  findPost,
  listDiaries,
  listPosts,
  markPostSeen,
  type PostScope,
  type V2Db,
} from "@v2/db";
import { z } from "zod";

import { crossOriginError, crossSiteError } from "./cross-origin";
import { LOCAL_USER_ID } from "./identity";
import { jstDateKey, jstDayStartMs } from "./jst-date";
import { reportFailure } from "./log";
import { serveOwnedImage } from "./media";
import { getPlatform } from "./platform";

import type { DiaryItem, FeedItem, PostPage } from "../lib/post";

export const FEED_PAGE_SIZE = 5;
export const DIARY_PAGE_SIZE = 3;

const DAY_MS = 86_400_000;
const idSchema = z.string().min(1).max(300);
const cursorSchema = z.string().max(400).nullable();

const privateJson = (body: unknown, status = 200): Response =>
  Response.json(body, {
    status,
    headers: {
      "cache-control": "private, no-store",
      pragma: "no-cache",
      vary: "Authorization",
    },
  });

const fail = (status: number, text: string): Response => privateJson({ message: text }, status);

type Context = { db: V2Db; env: Cloudflare.Env; scope: PostScope };

const withContext = async (
  characterId: string,
  handle: (context: Context) => Promise<Response>,
): Promise<Response> => {
  const parsed = idSchema.safeParse(characterId);
  if (!parsed.success) return fail(422, "入力内容を確認してください。");
  const { env } = await getPlatform();
  try {
    const scope = { userId: LOCAL_USER_ID, characterId: parsed.data };
    return await handle({ db: createDb(env.DB), env, scope });
  } catch (error) {
    reportFailure(env, {
      event: "worker_request_failed",
      level: "error",
      reason: describeError(error),
    });
    return fail(503, "保存先を利用できません。再試行してください。");
  }
};

const readCursor = (request: Request): string | null => {
  const parsed = cursorSchema.safeParse(new URL(request.url).searchParams.get("cursor"));
  return parsed.success ? parsed.data : null;
};

const postPath = (characterId: string, postId: string) =>
  `/api/characters/${encodeURIComponent(characterId)}/feed/${encodeURIComponent(postId)}`;

export const handleFeedRequest = (characterId: string, request: Request): Promise<Response> =>
  withContext(characterId, async ({ db, scope }) => {
    const todayStart = jstDayStartMs(Date.now());
    const { posts, nextCursor } = await listPosts(db, scope, {
      cursor: readCursor(request),
      limit: FEED_PAGE_SIZE,
    });
    const page: PostPage<FeedItem> = {
      items: posts.map((post) => ({
        id: post.id,
        body: post.body,
        imageUrl: post.imageKey ? `${postPath(scope.characterId, post.id)}/image` : null,
        createdAt: post.createdAt,
        seen: post.seen,
        fresh: !post.seen && post.createdAt >= todayStart,
      })),
      nextCursor,
    };
    return privateJson(page);
  });

export const handleDiaryRequest = (characterId: string, request: Request): Promise<Response> =>
  withContext(characterId, async ({ db, scope }) => {
    const yesterday = jstDateKey(jstDayStartMs(Date.now()) - DAY_MS);
    const { diaries, nextCursor } = await listDiaries(db, scope, {
      cursor: readCursor(request),
      limit: DIARY_PAGE_SIZE,
    });
    const page: PostPage<DiaryItem> = {
      // 日記は日が終わってから書くので、きのうの分が新着
      items: diaries.map(({ createdAt, ...diary }) => ({
        ...diary,
        writtenAt: createdAt,
        fresh: diary.day >= yesterday,
      })),
      nextCursor,
    };
    return privateJson(page);
  });

export const handlePostSeenRequest = async (
  characterId: string,
  postId: string,
  request: Request,
): Promise<Response> => {
  const rejected = crossOriginError(request) ?? crossSiteError(request);
  if (rejected) return rejected;
  return withContext(characterId, async ({ db, scope }) =>
    (await markPostSeen(db, scope, postId, Date.now()))
      ? privateJson({ ok: true })
      : fail(404, "つぶやきが見つかりません。"),
  );
};

export const handlePostImageRequest = (characterId: string, postId: string): Promise<Response> =>
  withContext(characterId, async ({ db, env, scope }) => {
    const post = await findPost(db, scope, postId);
    return serveOwnedImage(post?.imageKey ?? null, env.BUCKET);
  });
