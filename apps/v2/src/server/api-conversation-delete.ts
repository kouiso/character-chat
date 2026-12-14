// #171/#189: 会話 1 件の削除 API。D1・Vectorize・R2・ChatRoom の保存を順に片付ける。
// D1 と部屋は別々の保存なので atomic にはできない。先に部屋へ墓標を立て、R2・Vectorize、
// D1、部屋の順で畳む。外部保存で失敗した時は D1 を残して同じ鍵を再収集できるようにし、
// 部屋だけ失敗した時は墓標を残して、同じ DELETE のやり直しで完了できるようにする。
import { deleteConversationCascade, describeError } from "@v2/db";
import { z } from "zod";

import { crossOriginError, crossSiteError } from "./cross-origin";
import { LOCAL_USER_ID } from "./identity";
import { reportFailure } from "./log";
import { deleteMemoryVectors } from "./memory-reset";
import { getPlatform } from "./platform";

import type { ChatRoom } from "./chat-room";

const idSchema = z.string().min(1).max(120);

const privateJson = (body: unknown, status = 200): Response =>
  Response.json(body, {
    status,
    headers: {
      "cache-control": "private, no-store",
      pragma: "no-cache",
      vary: "Authorization",
    },
  });

const chatRoomFor = (env: Cloudflare.Env, conversationId: string): DurableObjectStub<ChatRoom> =>
  env.CHAT_ROOMS.getByName(`${LOCAL_USER_ID}:${conversationId}`);

const parseIds = (
  characterId: string,
  conversationParam: string | null,
): { characterId: string; conversationId: string } | Response => {
  const parsedCharacter = idSchema.safeParse(characterId);
  const parsedConversation = idSchema.safeParse(conversationParam);
  if (!parsedCharacter.success || !parsedConversation.success) {
    return privateJson({ message: "会話IDが不正です。" }, 400);
  }
  return { characterId: parsedCharacter.data, conversationId: parsedConversation.data };
};

type ExistingConversation = { id: string; user_id: string; character_id: string };
type TargetIds = { characterId: string; conversationId: string };
type CascadeData = { memories: { id: string; content: string }[]; r2Keys: string[] };

class ExternalDeleteError extends Error {}

const owned = (row: ExistingConversation, ids: TargetIds): boolean =>
  row.character_id === ids.characterId && row.user_id === LOCAL_USER_ID;

const retryableDeletion = (
  deletion: Awaited<ReturnType<ChatRoom["deletionState"]>>,
  ids: TargetIds,
): boolean =>
  deletion.state === "deleting" &&
  deletion.characterId === ids.characterId &&
  deletion.userId === LOCAL_USER_ID;

const targetError = (
  existing: ExistingConversation | null | undefined,
  deletion: Awaited<ReturnType<ChatRoom["deletionState"]>>,
  ids: TargetIds,
): Response | null => {
  if (!existing) {
    return retryableDeletion(deletion, ids)
      ? null
      : privateJson({ message: "会話が見つかりません。" }, 404);
  }
  return owned(existing, ids) ? null : privateJson({ message: "会話が見つかりません。" }, 404);
};

const beginRoomDeletion = async (
  room: DurableObjectStub<ChatRoom>,
  ids: TargetIds,
): Promise<{ outcome: "ready" | "already" } | Response> => {
  const begin = await room.beginDelete(ids.characterId, LOCAL_USER_ID);
  if (begin === "busy") {
    return privateJson(
      { code: "busy", message: "この会話の処理を実行中です。終わってから削除してください。" },
      409,
    );
  }
  return { outcome: begin };
};

const cancelRoomDeletion = async (room: DurableObjectStub<ChatRoom>): Promise<void> => {
  try {
    await room.cancelDelete();
  } catch {
    // 戻し自体が落ちても、元の D1 失敗を上書きして利用者へ成功風の返事は出さない。
  }
};

const runCascade = async (
  env: Cloudflare.Env,
  room: DurableObjectStub<ChatRoom>,
  ids: TargetIds,
  beganHere: boolean,
): Promise<CascadeData | Response> => {
  try {
    const result = await deleteConversationCascade(
      env.DB,
      ids.conversationId,
      ids.characterId,
      LOCAL_USER_ID,
      async (payload) => {
        await deleteExternalCopies(env, payload, ids.conversationId);
      },
    );
    if (!result.ok && result.reason === "not-owner") {
      if (beganHere) await cancelRoomDeletion(room);
      return privateJson({ message: "会話が見つかりません。" }, 404);
    }
    return result.ok
      ? { memories: result.memories, r2Keys: result.r2Keys }
      : { memories: [], r2Keys: [] };
  } catch (error) {
    if (beganHere) await cancelRoomDeletion(room);
    reportFailure(env, {
      event:
        error instanceof ExternalDeleteError
          ? "conversation_delete_external_failed"
          : "conversation_delete_d1_failed",
      level: "error",
      conversationId: ids.conversationId,
      reason: describeError(error),
    });
    return privateJson({ message: "会話を削除できませんでした。もう一度試してください。" }, 503);
  }
};

const finishRoomDeletion = async (
  env: Cloudflare.Env,
  room: DurableObjectStub<ChatRoom>,
  conversationId: string,
): Promise<Response | null> => {
  try {
    const finished = await room.finishDelete();
    if (finished !== "deleted") throw new Error("chat room deletion marker missing");
    return null;
  } catch (error) {
    reportFailure(env, {
      event: "conversation_delete_room_failed",
      level: "error",
      conversationId,
      reason: describeError(error),
    });
    return privateJson(
      {
        code: "room_delete_failed",
        message: "会話の一部を削除できませんでした。もう一度試してください。",
      },
      503,
    );
  }
};

const deleteVectors = async (
  env: Cloudflare.Env,
  memories: { id: string; content: string }[],
  conversationId: string,
): Promise<boolean> => {
  try {
    await deleteMemoryVectors(env, memories);
    return false;
  } catch (error) {
    reportFailure(env, {
      event: "conversation_delete_vector_failed",
      level: "error",
      conversationId,
      reason: describeError(error),
    });
    return true;
  }
};

const deleteR2Keys = async (env: Cloudflare.Env, r2Keys: string[]): Promise<number> => {
  const bucket = env.BUCKET as R2Bucket | undefined;
  if (r2Keys.length === 0) return 0;
  if (!bucket) return r2Keys.length;
  const settled = await Promise.allSettled(r2Keys.map((key) => bucket.delete(key)));
  return settled.filter((item) => item.status === "rejected").length;
};

const deleteExternalCopies = async (
  env: Cloudflare.Env,
  cascade: CascadeData,
  conversationId: string,
): Promise<void> => {
  const [vectorDeleteFailed, r2Failures] = await Promise.all([
    deleteVectors(env, cascade.memories, conversationId),
    deleteR2Keys(env, cascade.r2Keys),
  ]);
  if (vectorDeleteFailed || r2Failures > 0) {
    throw new ExternalDeleteError(
      `external copy deletion failed: r2=${r2Failures}, vector=${vectorDeleteFailed}`,
    );
  }
};

export const handleConversationDeleteRequest = async (
  characterId: string,
  request: Request,
): Promise<Response> => {
  const requestError = crossOriginError(request) ?? crossSiteError(request);
  if (requestError) return requestError;
  const ids = parseIds(characterId, new URL(request.url).searchParams.get("conversationId"));
  if (ids instanceof Response) return ids;

  const { env } = await getPlatform();
  const existing = await env.DB.prepare(
    "SELECT id, user_id, character_id FROM v2_conversation WHERE id = ?",
  )
    .bind(ids.conversationId)
    .first<ExistingConversation>();
  const room = chatRoomFor(env, ids.conversationId);
  const deletion = await room.deletionState();
  const missingError = targetError(existing, deletion, ids);
  if (missingError) return missingError;

  let beganHere = false;
  if (existing) {
    const begin = await beginRoomDeletion(room, ids);
    if (begin instanceof Response) return begin;
    beganHere = begin.outcome === "ready";
  }

  const cascade = await runCascade(env, room, ids, beganHere);
  if (cascade instanceof Response) return cascade;
  const roomError = await finishRoomDeletion(env, room, ids.conversationId);
  if (roomError) return roomError;

  return privateJson({
    deleted: true,
    r2Keys: cascade.r2Keys.length,
    r2Failures: 0,
    vectorDeleteFailed: false,
  });
};
