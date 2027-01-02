// 枝分かれ操作 API（RIT-202）。GET=系列一覧、POST=active 張替/戻る/進む/リライト。
// 再生成（assistant 枝の生成）はターン実行を伴うので /api/chat 側の経路で扱う。
import {
  activateBranch,
  createDb,
  listBranchSiblings,
  restoreFromTurn,
  rewriteUserMessage,
  truncateFromTurn,
} from "@v2/db";
import { z } from "zod";

import { MAX_MESSAGE_LENGTH } from "../lib/chat-limits";
import { COMIC_LABEL_HEAD, IMAGE_PLACEHOLDER, VIDEO_PLACEHOLDER } from "../lib/media-row";

import { startTurn } from "./engine";
import { LOCAL_USER_ID } from "./identity";
import { getPlatform } from "./platform";

const json = (status: number, body: Record<string, unknown>): Response =>
  Response.json(body, { status });

const notFound = () => json(404, { message: "会話が見つかりません。" });

// 所有者確認は生 D1（apps/v2 では drizzle 二重版の型衝突を避けるため）。
const ownerGuard = async (d1: D1Database, conversationId: string) => {
  const row = await d1
    .prepare("SELECT user_id FROM v2_conversation WHERE id = ?")
    .bind(conversationId)
    .first<{ user_id: string }>();
  return row?.user_id === LOCAL_USER_ID;
};

// 指定ターンの表示中ユーザー行を引く。再生成はこの本文でもう一度生成を回す。
const activeUserText = async (d1: D1Database, conversationId: string, turn: number) => {
  const row = await d1
    .prepare(
      "SELECT content FROM v2_message WHERE conversation_id = ? AND turn = ? AND role = 'user' AND active = 1",
    )
    .bind(conversationId, turn)
    .first<{ content: string }>();
  return row?.content ?? null;
};

// lib/media-row.ts の isMediaRow と同じ判定を SQL で持つ。
const MEDIA_ROW_SQL =
  "image_key IS NOT NULL AND " +
  `(content IN ('', '${IMAGE_PLACEHOLDER}', '${VIDEO_PLACEHOLDER}') OR content LIKE '${COMIC_LABEL_HEAD}%')`;

// 画像・動画の行だけの turn を指されたら、手前の返事の turn へ読み替える。
// 発言の無い返事（挨拶など）はそれ自体が返事なので、飛ばして遡らない。
const turnBeforeMedia = async (d1: D1Database, conversationId: string, turn: number) => {
  const row = await d1
    .prepare(
      "SELECT MAX(turn) AS turn FROM v2_message WHERE conversation_id = ?1 AND turn < ?2 AND active = 1 " +
        `AND NOT (${MEDIA_ROW_SQL}) AND EXISTS (SELECT 1 FROM v2_message WHERE conversation_id = ?1 ` +
        `AND turn = ?2 AND active = 1) AND NOT EXISTS (SELECT 1 FROM v2_message WHERE conversation_id = ?1 ` +
        `AND turn = ?2 AND active = 1 AND NOT (${MEDIA_ROW_SQL}))`,
    )
    .bind(conversationId, turn)
    .first<{ turn: number | null }>();
  return row?.turn ?? null;
};

const regenerationTarget = async (d1: D1Database, conversationId: string, turn: number) => {
  const text = await activeUserText(d1, conversationId, turn);
  if (text !== null) return { turn, text };
  const before = await turnBeforeMedia(d1, conversationId, turn);
  if (before === null) return null;
  const beforeText = await activeUserText(d1, conversationId, before);
  return beforeText === null ? null : { turn: before, text: beforeText };
};

const listSchema = z.object({
  conversationId: z.string().min(1).max(120),
  turn: z.coerce.number().int().min(0),
  role: z.enum(["user", "assistant"]),
});

// GET /api/chat/:id/branch?conversationId&turn&role — 同じ (turn,role) の系列一覧。
export const handleBranchList = async (request: Request): Promise<Response> => {
  const url = new URL(request.url);
  const parsed = listSchema.safeParse({
    conversationId: url.searchParams.get("conversationId"),
    turn: url.searchParams.get("turn"),
    role: url.searchParams.get("role"),
  });
  if (!parsed.success) return json(422, { message: "conversationId・turn・role が必要です。" });
  const { env } = await getPlatform();
  const db = createDb(env.DB);
  if (!(await ownerGuard(env.DB, parsed.data.conversationId))) return notFound();
  const siblings = await listBranchSiblings(
    db,
    parsed.data.conversationId,
    parsed.data.turn,
    parsed.data.role,
  );
  return json(200, { siblings });
};

const actionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("activate"),
    conversationId: z.string().min(1).max(120),
    messageId: z.string().min(1),
  }),
  z.object({
    action: z.literal("truncate"),
    conversationId: z.string().min(1).max(120),
    fromTurn: z.number().int().min(0),
  }),
  z.object({
    action: z.literal("restore"),
    conversationId: z.string().min(1).max(120),
    fromTurn: z.number().int().min(0),
  }),
  z.object({
    action: z.literal("rewrite"),
    conversationId: z.string().min(1).max(120),
    turn: z.number().int().min(0),
    content: z.string().min(1).max(MAX_MESSAGE_LENGTH),
  }),
  z.object({
    action: z.literal("regenerate"),
    conversationId: z.string().min(1).max(120),
    turn: z.number().int().min(1),
    // 「止める」で指す受付番号。
    requestId: z.string().min(1).max(120).optional(),
  }),
]);

const STOP_POLL_MS = 300;

// 「止める」は /stop が部屋に印を残す。生成はこの要求の中で回るので、印を見に行って合図を落とす。
const watchStop = async (
  env: Cloudflare.Env,
  conversationId: string,
  requestId: string | undefined,
): Promise<{ signal?: AbortSignal; done: () => void }> => {
  if (!requestId) return { done: () => {} };
  const room = env.CHAT_ROOMS.getByName(`${LOCAL_USER_ID}:${conversationId}`);
  const abort = new AbortController();
  const check = () =>
    Promise.resolve(room.wasStopped(requestId))
      .then((stopped) => {
        if (stopped) abort.abort();
      })
      .catch(() => {});
  // 生成の前に届いた「止める」は、ここで拾う。
  await check();
  const timer = setInterval(() => void check(), STOP_POLL_MS);
  return { signal: abort.signal, done: () => clearInterval(timer) };
};

// 指定ターンの assistant を同じユーザー発話で生成し直す。保存は store の
// branch モードが新しい枝として行うので、ここではストリームを最後まで回すだけ。
// done が出た後に合図が落ちても、返事は保存済みなので「止めた」にしない。
const runRegeneration = async (
  input: Parameters<typeof startTurn>[0],
): Promise<"saved" | "failed" | "stopped"> => {
  const stopped = () => input.signal?.aborted === true;
  if (stopped()) return "stopped";
  const seen = new Set<string>();
  try {
    const { events } = await startTurn(input);
    for await (const event of events) seen.add(event.type);
  } catch (error) {
    if (!stopped()) throw error;
  }
  if (stopped() && !seen.has("done")) return "stopped";
  return seen.has("error") ? "failed" : "saved";
};

const regenerate = async (
  characterId: string,
  conversationId: string,
  requestedTurn: number,
  requestId?: string,
): Promise<Response> => {
  const { env } = await getPlatform();
  const target = await regenerationTarget(env.DB, conversationId, requestedTurn);
  if (target === null) return notFound();
  const { turn, text } = target;
  const stop = await watchStop(env, conversationId, requestId);
  const input = { characterId, conversationId, text, expectedTurn: turn, branch: true };
  const outcome = await runRegeneration({ ...input, signal: stop.signal }).finally(stop.done);
  if (outcome === "stopped") return json(200, { siblings: [], stopped: true });
  if (outcome === "failed") return json(502, { message: "再生成に失敗しました。" });
  const db = createDb(env.DB);
  const siblings = await listBranchSiblings(db, conversationId, turn, "assistant");
  return json(200, { siblings });
};

// POST /api/chat/:id/branch — activate/truncate/restore/rewrite/regenerate。
export const handleBranchAction = async (
  characterId: string,
  request: Request,
): Promise<Response> => {
  const parsed = actionSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json(422, { message: "action・conversationId が必要です。" });
  const { env } = await getPlatform();
  const db = createDb(env.DB);
  const input = parsed.data;
  if (!(await ownerGuard(env.DB, input.conversationId))) return notFound();
  switch (input.action) {
    case "activate":
      return (await activateBranch(db, input.conversationId, input.messageId)) === "ok"
        ? json(200, { ok: true })
        : notFound();
    case "truncate":
      await truncateFromTurn(db, input.conversationId, input.fromTurn);
      return json(200, { ok: true });
    case "restore":
      await restoreFromTurn(db, input.conversationId, input.fromTurn);
      return json(200, { ok: true });
    case "rewrite": {
      const id = await rewriteUserMessage(db, input.conversationId, input.turn, input.content);
      return id ? json(200, { messageId: id }) : notFound();
    }
    case "regenerate":
      return regenerate(characterId, input.conversationId, input.turn, input.requestId);
  }
};
