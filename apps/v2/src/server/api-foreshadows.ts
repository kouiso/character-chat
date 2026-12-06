// 伏線 CRUD（RIT-219）。reveal はここで管理するだけで、生成プロンプトへは #373 が載せる。
import { z } from "zod";

import { LOCAL_USER_ID } from "./identity";
import { getPlatform } from "./platform";

const json = (status: number, body: Record<string, unknown> | unknown[]): Response =>
  Response.json(body, { status });

const newId = (): string => crypto.randomUUID();

const ownsStory = async (db: D1Database, storyId: string): Promise<boolean> => {
  const row = await db
    .prepare("SELECT user_id FROM v2_story WHERE id = ?")
    .bind(storyId)
    .first<{ user_id: string }>();
  return row?.user_id === LOCAL_USER_ID;
};

const ownsForeshadow = async (
  db: D1Database,
  storyId: string,
  foreshadowId: string,
): Promise<boolean> => {
  const row = await db
    .prepare(
      "SELECT s.user_id FROM v2_foreshadow f JOIN v2_story s ON s.id = f.story_id WHERE f.id = ? AND f.story_id = ?",
    )
    .bind(foreshadowId, storyId)
    .first<{ user_id: string }>();
  return row?.user_id === LOCAL_USER_ID;
};

export type ForeshadowRow = {
  id: string;
  storyId: string;
  hint: string;
  condition: string;
  reveal: string;
  ord: number;
  createdAt: number;
  updatedAt: number;
};

const foreshadowColumns =
  "id, story_id AS storyId, hint, condition, reveal, ord, created_at AS createdAt, updated_at AS updatedAt";

const bodySchema = z.object({
  hint: z.string().min(1).max(200),
  condition: z.string().min(1).max(200),
  reveal: z.string().min(1).max(500),
});

const patchSchema = bodySchema.partial().refine((value) => Object.keys(value).length > 0, {
  message: "empty_patch",
});

export const handleForeshadowsGet = async (storyId: string): Promise<Response> => {
  const { env } = await getPlatform();
  if (!(await ownsStory(env.DB, storyId))) return json(404, { error: "story_not_found" });
  const { results } = await env.DB.prepare(
    `SELECT ${foreshadowColumns} FROM v2_foreshadow WHERE story_id = ? ORDER BY ord ASC`,
  )
    .bind(storyId)
    .all<ForeshadowRow>();
  return json(200, results);
};

export const handleForeshadowsPost = async (
  storyId: string,
  request: Request,
): Promise<Response> => {
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json(400, { error: "invalid_body" });
  const { env } = await getPlatform();
  if (!(await ownsStory(env.DB, storyId))) return json(404, { error: "story_not_found" });
  const count = await env.DB.prepare(
    "SELECT COUNT(*) AS count, MAX(ord) AS maxOrd FROM v2_foreshadow WHERE story_id = ?",
  )
    .bind(storyId)
    .first<{ count: number; maxOrd: number | null }>();
  if ((count?.count ?? 0) >= 20) return json(400, { error: "foreshadow_limit" });
  const id = newId();
  const now = Date.now();
  await env.DB.prepare(
    "INSERT INTO v2_foreshadow (id, story_id, hint, condition, reveal, ord, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  )
    .bind(
      id,
      storyId,
      parsed.data.hint,
      parsed.data.condition,
      parsed.data.reveal,
      (count?.maxOrd ?? -1) + 1,
      now,
      now,
    )
    .run();
  return json(201, { id });
};

export const handleForeshadowGet = async (
  storyId: string,
  foreshadowId: string,
): Promise<Response> => {
  const { env } = await getPlatform();
  if (!(await ownsForeshadow(env.DB, storyId, foreshadowId)))
    return json(404, { error: "foreshadow_not_found" });
  const row = await env.DB.prepare(`SELECT ${foreshadowColumns} FROM v2_foreshadow WHERE id = ?`)
    .bind(foreshadowId)
    .first<ForeshadowRow>();
  return row ? json(200, row) : json(404, { error: "foreshadow_not_found" });
};

const mergePatch = (
  patch: z.infer<typeof patchSchema>,
  current: { hint: string; condition: string; reveal: string },
): [string, string, string] => [
  patch.hint ?? current.hint,
  patch.condition ?? current.condition,
  patch.reveal ?? current.reveal,
];

export const handleForeshadowPut = async (
  storyId: string,
  foreshadowId: string,
  request: Request,
): Promise<Response> => {
  const parsed = patchSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json(400, { error: "invalid_body" });
  const { env } = await getPlatform();
  if (!(await ownsForeshadow(env.DB, storyId, foreshadowId)))
    return json(404, { error: "foreshadow_not_found" });
  const current = await env.DB.prepare(
    "SELECT hint, condition, reveal FROM v2_foreshadow WHERE id = ?",
  )
    .bind(foreshadowId)
    .first<{ hint: string; condition: string; reveal: string }>();
  if (!current) return json(404, { error: "foreshadow_not_found" });
  const [hint, condition, reveal] = mergePatch(parsed.data, current);
  await env.DB.prepare(
    "UPDATE v2_foreshadow SET hint = ?, condition = ?, reveal = ?, updated_at = ? WHERE id = ?",
  )
    .bind(hint, condition, reveal, Date.now(), foreshadowId)
    .run();
  return json(200, { ok: true });
};

// 手で消せる逃げ道を残す。消した伏線の解放記録は DB の cascade へ任せる。
export const handleForeshadowDelete = async (
  storyId: string,
  foreshadowId: string,
): Promise<Response> => {
  const { env } = await getPlatform();
  if (!(await ownsForeshadow(env.DB, storyId, foreshadowId)))
    return json(404, { error: "foreshadow_not_found" });
  await env.DB.prepare("DELETE FROM v2_foreshadow WHERE id = ?").bind(foreshadowId).run();
  return json(200, { ok: true });
};

const unlockBodySchema = z.object({ conversationId: z.string().min(1).max(120) });

type LinkedConversation = { user_id: string; story_id: string | null };

const linkedConversation = async (
  db: D1Database,
  storyId: string,
  conversationId: string,
): Promise<LinkedConversation | null> => {
  const row = await db
    .prepare("SELECT user_id, story_id FROM v2_conversation WHERE id = ?")
    .bind(conversationId)
    .first<LinkedConversation>();
  if (!row || row.user_id !== LOCAL_USER_ID || row.story_id !== storyId) return null;
  return row;
};

const unlockRows = async (
  db: D1Database,
  storyId: string,
  foreshadowId: string,
  conversationId: string,
): Promise<Record<string, unknown>[]> => {
  const { results } = await db
    .prepare(
      "SELECT u.foreshadow_id AS foreshadowId, u.unlocked_turn AS unlockedTurn, u.unlocked_by AS unlockedBy FROM v2_foreshadow_unlock u JOIN v2_foreshadow f ON f.id = u.foreshadow_id WHERE u.conversation_id = ? AND f.story_id = ? AND u.foreshadow_id = ?",
    )
    .bind(conversationId, storyId, foreshadowId)
    .all<Record<string, unknown>>();
  return results;
};

// 会話画面の表示と手動操作は解放記録だけを見る。reveal 本体はここへ載せず、生成へ渡すかは #373 が決める。
export const handleForeshadowUnlocksGet = async (
  storyId: string,
  foreshadowId: string,
  request: Request,
): Promise<Response> => {
  const conversationId = new URL(request.url).searchParams.get("conversationId") ?? "";
  const { env } = await getPlatform();
  if (!(await ownsForeshadow(env.DB, storyId, foreshadowId)))
    return json(404, { error: "foreshadow_not_found" });
  if (!(await linkedConversation(env.DB, storyId, conversationId)))
    return json(404, { error: "conversation_not_found" });
  return json(200, await unlockRows(env.DB, storyId, foreshadowId, conversationId));
};

const readUnlockInput = async (request: Request) => {
  if (request.method === "DELETE") {
    const query = new URL(request.url).searchParams.get("conversationId");
    if (query) return { conversationId: query };
  }
  return unlockBodySchema.safeParse(await request.json().catch(() => null));
};

export const handleForeshadowUnlockPost = async (
  storyId: string,
  foreshadowId: string,
  request: Request,
): Promise<Response> => {
  const input = unlockBodySchema.safeParse(await request.json().catch(() => null));
  if (!input.success) return json(400, { error: "invalid_body" });
  const { env } = await getPlatform();
  if (!(await ownsForeshadow(env.DB, storyId, foreshadowId)))
    return json(404, { error: "foreshadow_not_found" });
  if (!(await linkedConversation(env.DB, storyId, input.data.conversationId)))
    return json(404, { error: "conversation_not_found" });
  const turn = await env.DB.prepare(
    "SELECT COALESCE(MAX(turn), 0) AS turn FROM v2_generation WHERE conversation_id = ?",
  )
    .bind(input.data.conversationId)
    .first<{ turn: number }>();
  await env.DB.prepare(
    "INSERT OR IGNORE INTO v2_foreshadow_unlock (conversation_id, foreshadow_id, unlocked_turn, unlocked_by, created_at) VALUES (?, ?, ?, 'manual', ?)",
  )
    .bind(input.data.conversationId, foreshadowId, turn?.turn ?? 0, Date.now())
    .run();
  return json(200, { ok: true });
};

export const handleForeshadowUnlockDelete = async (
  storyId: string,
  foreshadowId: string,
  request: Request,
): Promise<Response> => {
  const input = await readUnlockInput(request);
  const parsed = unlockBodySchema.safeParse(input);
  if (!parsed.success) return json(400, { error: "invalid_body" });
  const { env } = await getPlatform();
  if (!(await ownsForeshadow(env.DB, storyId, foreshadowId)))
    return json(404, { error: "foreshadow_not_found" });
  if (!(await linkedConversation(env.DB, storyId, parsed.data.conversationId)))
    return json(404, { error: "conversation_not_found" });
  await env.DB.prepare(
    "DELETE FROM v2_foreshadow_unlock WHERE conversation_id = ? AND foreshadow_id = ?",
  )
    .bind(parsed.data.conversationId, foreshadowId)
    .run();
  return json(200, { ok: true });
};
