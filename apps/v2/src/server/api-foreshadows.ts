// 伏線の定義 CRUD（#372）。解放の記録は会話ごとの表へ分け、reveal を解放前に読む経路を作らない。
import { z } from "zod";

import { LOCAL_USER_ID } from "./identity";
import { getPlatform } from "./platform";

const json = (status: number, body: Record<string, unknown> | unknown[]): Response =>
  Response.json(body, { status });

const newId = (): string => crypto.randomUUID();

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

export const listForeshadowRows = async (
  db: D1Database,
  storyId: string,
): Promise<ForeshadowRow[]> => {
  const { results } = await db
    .prepare(
      "SELECT id, story_id AS storyId, hint, condition, reveal, ord, created_at AS createdAt, updated_at AS updatedAt FROM v2_foreshadow WHERE story_id = ? ORDER BY ord ASC",
    )
    .bind(storyId)
    .all<ForeshadowRow>();
  return results;
};

export const handleForeshadowsGet = async (storyId: string): Promise<Response> => {
  const { env } = await getPlatform();
  if (!(await ownsStory(env.DB, storyId))) return json(404, { error: "story_not_found" });
  return json(200, await listForeshadowRows(env.DB, storyId));
};

const createBodySchema = z.object({
  hint: z.string().max(500).optional(),
  condition: z.string().min(1).max(200),
  reveal: z.string().min(1).max(500),
});

export const handleForeshadowsPost = async (
  storyId: string,
  request: Request,
): Promise<Response> => {
  const parsed = createBodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json(400, { error: "invalid_body" });
  const { env } = await getPlatform();
  if (!(await ownsStory(env.DB, storyId))) return json(404, { error: "story_not_found" });
  const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM v2_foreshadow WHERE story_id = ?")
    .bind(storyId)
    .first<{ n: number }>();
  if ((count?.n ?? 0) >= 20) return json(400, { error: "foreshadow_limit" });
  const top = await env.DB.prepare("SELECT MAX(ord) AS m FROM v2_foreshadow WHERE story_id = ?")
    .bind(storyId)
    .first<{ m: number | null }>();
  const id = newId();
  const now = Date.now();
  await env.DB.prepare(
    "INSERT INTO v2_foreshadow (id, story_id, hint, condition, reveal, ord, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  )
    .bind(
      id,
      storyId,
      parsed.data.hint ?? "",
      parsed.data.condition,
      parsed.data.reveal,
      (top?.m ?? -1) + 1,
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
  const row = await env.DB.prepare(
    "SELECT id, story_id AS storyId, hint, condition, reveal, ord, created_at AS createdAt, updated_at AS updatedAt FROM v2_foreshadow WHERE id = ?",
  )
    .bind(foreshadowId)
    .first<ForeshadowRow>();
  if (!row) return json(404, { error: "foreshadow_not_found" });
  return json(200, row);
};

const patchBodySchema = z.object({
  hint: z.string().max(500).optional(),
  condition: z.string().min(1).max(200).optional(),
  reveal: z.string().min(1).max(500).optional(),
});

type ForeshadowPatch = {
  hint?: string;
  condition?: string;
  reveal?: string;
};

const mergedForeshadowValues = (
  cur: { hint: string; condition: string; reveal: string } | null,
  patch: ForeshadowPatch,
): [string, string, string] => [
  patch.hint ?? cur?.hint ?? "",
  patch.condition ?? cur?.condition ?? "",
  patch.reveal ?? cur?.reveal ?? "",
];

export const handleForeshadowPut = async (
  storyId: string,
  foreshadowId: string,
  request: Request,
): Promise<Response> => {
  const parsed = patchBodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json(400, { error: "invalid_body" });
  const { env } = await getPlatform();
  if (!(await ownsForeshadow(env.DB, storyId, foreshadowId)))
    return json(404, { error: "foreshadow_not_found" });
  const cur = await env.DB.prepare("SELECT hint, condition, reveal FROM v2_foreshadow WHERE id = ?")
    .bind(foreshadowId)
    .first<{ hint: string; condition: string; reveal: string }>();
  await env.DB.prepare(
    "UPDATE v2_foreshadow SET hint = ?, condition = ?, reveal = ?, updated_at = ? WHERE id = ?",
  )
    .bind(...mergedForeshadowValues(cur, parsed.data), Date.now(), foreshadowId)
    .run();
  return json(200, { ok: true });
};

export const handleForeshadowDelete = async (
  storyId: string,
  foreshadowId: string,
): Promise<Response> => {
  const { env } = await getPlatform();
  if (!(await ownsForeshadow(env.DB, storyId, foreshadowId)))
    return json(404, { error: "foreshadow_not_found" });
  await env.DB.prepare("DELETE FROM v2_conversation_foreshadow WHERE foreshadow_id = ?")
    .bind(foreshadowId)
    .run();
  await env.DB.prepare("DELETE FROM v2_foreshadow WHERE id = ?").bind(foreshadowId).run();
  return json(200, { ok: true });
};
