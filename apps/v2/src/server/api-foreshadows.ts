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
