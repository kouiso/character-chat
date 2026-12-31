// #309: 会話をまとめて消す口（この子との会話をすべて・履歴をすべて）。
// 1 件ずつ既存の削除の手順を通し、消せなかった id を返す。グループは履歴の全消しだけが消す。
import { describeError } from "@v2/db";
import { z } from "zod";

import { deleteOneConversation } from "./api-conversation-delete";
import { deleteOwnedGroup } from "./api-group-delete";
import { listCharacterConversations } from "./conversation-list";
import { crossOriginError, crossSiteError } from "./cross-origin";
import { LOCAL_USER_ID } from "./identity";
import { reportFailure } from "./log";
import { getPlatform } from "./platform";

// 1 回の要求で呼べる D1・R2 の回数に限りがあるので区切る。残りは pending で返して続けてもらう
export const CONVERSATION_DELETE_BATCH = 10;

const idSchema = z.string().min(1).max(120);
const bodySchema = z.object({
  // 前回消せなかった id。D1 の行が先に消えた会話は、ここで渡さないと拾えない
  retry: z.array(idSchema).max(100).default([]),
  // 今回の一続きで既に失敗した id。同じ物を何度も回さない
  skip: z.array(idSchema).max(1000).default([]),
});

export type BulkDeleteResult = { deleted: number; failed: string[]; pending: number };

const privateJson = (body: unknown, status = 200): Response =>
  Response.json(body, { status, headers: { "cache-control": "private, no-store" } });

// characterId が null の物はグループで、conversationId はグループの id
type Target = { conversationId: string; characterId: string | null };

const listTargets = async (db: D1Database, characterId: string | null): Promise<Target[]> => {
  const { results } = await db
    .prepare(
      "SELECT id AS conversationId, character_id AS characterId FROM v2_conversation " +
        "WHERE user_id = ?1 AND (?2 IS NULL OR character_id = ?2) ORDER BY updated_at DESC",
    )
    .bind(LOCAL_USER_ID, characterId)
    .all<Target>();
  if (characterId !== null) return results ?? [];
  const groups = await db
    .prepare(
      "SELECT id AS conversationId, NULL AS characterId FROM v2_group " +
        "WHERE user_id = ? ORDER BY updated_at DESC",
    )
    .bind(LOCAL_USER_ID)
    .all<Target>();
  return [...(results ?? []), ...(groups.results ?? [])];
};

// 行は消えたが部屋の後片付けが残った会話。墓標の持ち主が合う物だけ拾う
const orphanTarget = async (
  env: Cloudflare.Env,
  conversationId: string,
  characterId: string | null,
): Promise<Target | null> => {
  const state = await env.CHAT_ROOMS.getByName(
    `${LOCAL_USER_ID}:${conversationId}`,
  ).deletionState();
  if (state.state !== "deleting" || state.userId !== LOCAL_USER_ID) return null;
  if (characterId !== null && state.characterId !== characterId) return null;
  return { conversationId, characterId: state.characterId };
};

const deleteTarget = async (env: Cloudflare.Env, target: Target): Promise<boolean> => {
  try {
    if (target.characterId === null) {
      // 持ち主の行が無ければ、別の操作が先に消した物
      await deleteOwnedGroup(env.DB, target.conversationId);
      return true;
    }
    const result = await deleteOneConversation(env, {
      conversationId: target.conversationId,
      characterId: target.characterId,
    });
    // 404 は別の操作が先に消した物
    return !(result instanceof Response) || result.status === 404;
  } catch (error) {
    reportFailure(env, {
      event: "conversation_bulk_delete_failed",
      level: "error",
      conversationId: target.conversationId,
      reason: describeError(error),
    });
    return false;
  }
};

const deleteMany = async (request: Request, characterId: string | null): Promise<Response> => {
  const requestError = crossOriginError(request) ?? crossSiteError(request);
  if (requestError) return requestError;
  const body = bodySchema.safeParse(await request.json().catch(() => ({})));
  if (!body.success) return privateJson({ message: "入力内容を確認してください。" }, 400);

  const { env } = await getPlatform();
  const rows = await listTargets(env.DB, characterId);
  const known = new Set(rows.map((row) => row.conversationId));
  const skip = new Set(body.data.skip);
  const queue = rows.filter((row) => !skip.has(row.conversationId));
  const targets = queue.slice(0, CONVERSATION_DELETE_BATCH);
  for (const id of body.data.retry) {
    if (known.has(id)) continue;
    const orphan = await orphanTarget(env, id, characterId);
    if (orphan) targets.push(orphan);
  }

  const failed: string[] = [];
  // D1 と部屋へ一度に押し掛けないよう直列で消す
  for (const target of targets) {
    if (!(await deleteTarget(env, target))) failed.push(target.conversationId);
  }
  return privateJson({
    deleted: targets.length - failed.length,
    failed,
    pending: Math.max(0, queue.length - CONVERSATION_DELETE_BATCH),
  } satisfies BulkDeleteResult);
};

export const handleCharacterConversationsRequest = async (
  characterId: string,
  request: Request,
): Promise<Response> => {
  const parsed = idSchema.safeParse(characterId);
  if (!parsed.success) return privateJson({ message: "キャラクターIDが不正です。" }, 400);
  if (request.method === "DELETE") return deleteMany(request, parsed.data);
  const { env } = await getPlatform();
  return privateJson({
    conversations: await listCharacterConversations(env.DB, parsed.data, LOCAL_USER_ID),
  });
};

export const handleAllConversationsDeleteRequest = (request: Request): Promise<Response> =>
  deleteMany(request, null);
