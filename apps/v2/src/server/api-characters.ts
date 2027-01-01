import {
  CharacterAlreadyCreatedError,
  CharacterConflictError,
  CharacterIdTakenError,
  CharacterVersionNotFoundError,
  characterContentSchema,
  createCharacterOnce,
  createCharacterWithVersion,
  createDb,
  deleteCharacterCascade,
  describeError,
  ensureLocalUser,
  listCharacterVersions,
  readCharacterDetail,
  readCharacterVersion,
  restoreCharacterVersion,
  updateCharacterWithVersion,
} from "@v2/db";
import { z } from "zod";
import { CHARACTER_LIMIT } from "../lib/character-limit";
import { cleanupUnreferencedAvatarObjects, isUploadedAvatarRef } from "./avatar-cleanup";
import { crossOriginError, crossSiteError } from "./cross-origin";
import { deleteExternalCopies, ExternalDeleteError } from "./external-delete";
import { reportFailure } from "./log";
import { LOCAL_USER_ID, resolveEditorUserId } from "./identity";
import { MinorContentError, minorSaveMessage } from "./minor-guard";
import { getPlatform, runAfterResponse } from "./platform";

const limitedText = (max: number) => z.string().trim().max(max).default("");
const requiredText = (max: number) => z.string().trim().min(1).max(max);

// 版の契約より狭い、画面から入れる時の上限。保存済みの長い版を読めなくしないよう、
// 版の schema ではなく受け口で絞る。
const editorContentSchema = characterContentSchema.extend({
  name: requiredText(CHARACTER_LIMIT.name),
  personality: requiredText(CHARACTER_LIMIT.personality),
  speechStyle: requiredText(CHARACTER_LIMIT.speechStyle),
  greeting: requiredText(CHARACTER_LIMIT.greeting),
  appearance: limitedText(CHARACTER_LIMIT.appearance),
  background: limitedText(CHARACTER_LIMIT.background),
  worldSetting: limitedText(CHARACTER_LIMIT.worldSetting),
  prologue: limitedText(CHARACTER_LIMIT.prologue),
  privateNotes: limitedText(CHARACTER_LIMIT.privateNotes),
  memoryInstruction: limitedText(CHARACTER_LIMIT.memoryInstruction),
});

const idSchema = z.string().min(1).max(120);
const revisionSchema = z.number().int().nonnegative();
const createIdSchema = z.uuid().nullable();
const updateSchema = z.object({
  expectedRevision: revisionSchema,
  content: z.unknown(),
});
const restoreSchema = z.object({
  versionId: idSchema,
  expectedRevision: revisionSchema,
});

type RequestSchema<T> = {
  safeParse(value: unknown): { success: true; data: T } | { success: false };
};

const privateJson = (body: unknown, status = 200): Response =>
  Response.json(body, {
    status,
    headers: {
      "cache-control": "private, no-store",
      pragma: "no-cache",
      vary: "Authorization",
    },
  });

const message = (status: number, text: string): Response => privateJson({ message: text }, status);

const mutationRequestError = (request: Request): Response | null => {
  const originError = crossOriginError(request);
  if (originError) return originError;
  const siteError = crossSiteError(request);
  if (siteError) return siteError;
  // DELETE のように body を持たない操作は content-type を見ない（持たないのが正しいので
  // 見ると正規の要求まで 415 になる）
  if (request.method === "DELETE") return null;
  const mediaType = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  return mediaType === "application/json" ? null : message(415, "JSON形式で送信してください。");
};

const parseJson = async (request: Request): Promise<unknown | Response> => {
  try {
    return await request.json();
  } catch {
    return message(422, "入力内容を確認してください。");
  }
};

const readBody = async <T>(request: Request, schema: RequestSchema<T>): Promise<T | Response> => {
  const raw = await parseJson(request);
  if (raw instanceof Response) return raw;
  const parsed = schema.safeParse(raw);
  return parsed.success ? parsed.data : message(422, "入力内容を確認してください。");
};

const handleError = (error: unknown): Response => {
  if (error instanceof MinorContentError) return message(422, minorSaveMessage(error));
  if (error instanceof CharacterConflictError) {
    return message(409, "別の画面で変更されています。最新の内容を読み直してください。");
  }
  if (error instanceof CharacterVersionNotFoundError) {
    return message(404, "キャラクターまたは指定された版が見つかりません。");
  }
  if (error instanceof CharacterIdTakenError) return message(403, error.message);
  // 版の食い違いと同じ 409 なので、画面が見分けられるように code を付ける
  if (error instanceof CharacterAlreadyCreatedError) {
    return privateJson({ code: "already_created", message: error.message }, 409);
  }
  return message(503, "保存先を利用できません。再試行してください。");
};

// 掃除済みの顔を壊れた参照のまま保存しない。未保存の下書きは DB から見えないので、
// 掃除の猶予を過ぎた参照は保存時に実体を確かめる。
const missingUploadedAvatar = async (
  env: { BUCKET: R2Bucket },
  avatarRef: string | null,
): Promise<boolean> => {
  if (!avatarRef || !isUploadedAvatarRef(avatarRef)) return false;
  return (await env.BUCKET.head(`avatars/${avatarRef}`)) === null;
};

// 版の食い違いと同じ 409 なので、画面が見分けられるように code を付ける
const missingAvatarResponse = () =>
  privateJson(
    {
      code: "avatar_missing",
      message: "選んだ顔の画像が見つかりません。画像を選び直してください。",
    },
    409,
  );

const cleanupAfterWrite = (result: unknown): void => {
  if (!result) return;
  runAfterResponse(getPlatform().then(({ env }) => cleanupUnreferencedAvatarObjects(env)));
};

type CharacterContentInput = z.infer<typeof characterContentSchema>;

const createCharacter = async (
  content: CharacterContentInput,
  createId: string | null,
): Promise<Response> => {
  const database = await db();
  const { env } = await getPlatform();
  if (await missingUploadedAvatar(env, content.avatarRef)) return missingAvatarResponse();
  await ensureLocalUser(database);
  const result = createId
    ? await createCharacterOnce(database, LOCAL_USER_ID, createId, content)
    : await createCharacterWithVersion(database, LOCAL_USER_ID, content);
  cleanupAfterWrite(result);
  return privateJson(result, 201);
};

const db = async () => {
  const { env } = await getPlatform();
  return createDb(env.DB);
};

const d1 = async () => (await getPlatform()).env.DB;

export const handleCharactersRequest = async (request: Request): Promise<Response> => {
  if (request.method !== "POST") return message(405, "この操作には対応していません。");
  const requestError = mutationRequestError(request);
  if (requestError) return requestError;
  const content = await readBody(request, editorContentSchema);
  if (content instanceof Response) return content;
  const createId = createIdSchema.safeParse(request.headers.get("idempotency-key"));
  if (!createId.success) return message(422, "入力内容を確認してください。");
  try {
    return await createCharacter(content, createId.data);
  } catch (error) {
    return handleError(error);
  }
};

const updateCharacter = async (
  id: string,
  request: Request,
  database: ReturnType<typeof createDb>,
): Promise<Response> => {
  const requestError = mutationRequestError(request);
  if (requestError) return requestError;
  const payload = await readBody(request, updateSchema);
  if (payload instanceof Response) return payload;
  const content = editorContentSchema.safeParse(payload.content);
  if (!content.success) return message(422, "入力内容を確認してください。");
  const { env } = await getPlatform();
  if (await missingUploadedAvatar(env, content.data.avatarRef)) return missingAvatarResponse();
  const result = await updateCharacterWithVersion(database, {
    id,
    userId: await resolveEditorUserId(await d1(), database, id),
    expectedRevision: payload.expectedRevision,
    content: content.data,
  });
  cleanupAfterWrite(result);
  return result
    ? privateJson({ id, ...result })
    : message(404, "キャラクターまたは指定された版が見つかりません。");
};

// #354: キャラ単位の解除。会話・記憶・画像を含む木を全部消し、R2・Vectorize の実体も消す。
// 外部実体は D1 の batch より先に消す。失敗した時は D1 の鍵と記憶本文が残るので、
// 同じ DELETE の retry で外部削除からやり直せる。
const deleteCharacter = async (
  id: string,
  request: Request,
  database: ReturnType<typeof createDb>,
): Promise<Response> => {
  const requestError = mutationRequestError(request);
  if (requestError) return requestError;
  const userId = await resolveEditorUserId(await d1(), database, id);
  const { env } = await getPlatform();
  let result: Awaited<ReturnType<typeof deleteCharacterCascade>>;
  try {
    result = await deleteCharacterCascade(await d1(), id, userId, async (payload) => {
      await deleteExternalCopies(env, payload);
    });
  } catch (error) {
    if (error instanceof ExternalDeleteError) {
      reportFailure(env, {
        event: "character_delete_external_failed",
        level: "error",
        reason: describeError(error),
      });
      return message(503, "キャラクターを削除できませんでした。もう一度試してください。");
    }
    throw error;
  }
  if (!result.ok) {
    return message(
      result.reason === "not-owner" ? 403 : 404,
      result.reason === "not-owner"
        ? "このキャラクターは操作できません。"
        : "キャラクターが見つかりません。",
    );
  }
  return privateJson({ id, deleted: true, r2Keys: result.r2Keys.length, r2Failures: 0 });
};

export const handleCharacterRequest = async (id: string, request: Request): Promise<Response> => {
  const parsedId = idSchema.safeParse(id);
  if (!parsedId.success) return message(422, "入力内容を確認してください。");
  try {
    const database = await db();
    if (request.method === "GET") {
      // 旧名義のキャラはその名義で所有を確かめる（local 固定だと読めない）。
      const result = await readCharacterDetail(
        database,
        parsedId.data,
        await resolveEditorUserId(await d1(), database, parsedId.data),
      );
      return result
        ? privateJson(result)
        : message(404, "キャラクターまたは指定された版が見つかりません。");
    }
    if (request.method === "PUT") return await updateCharacter(parsedId.data, request, database);
    if (request.method === "DELETE") return await deleteCharacter(parsedId.data, request, database);
    return message(405, "この操作には対応していません。");
  } catch (error) {
    return handleError(error);
  }
};

export const handleCharacterVersionsRequest = async (
  id: string,
  request: Request,
): Promise<Response> => {
  if (request.method !== "GET") return message(405, "この操作には対応していません。");
  const parsedId = idSchema.safeParse(id);
  if (!parsedId.success) return message(422, "入力内容を確認してください。");
  try {
    const database = await db();
    const result = await listCharacterVersions(
      database,
      parsedId.data,
      await resolveEditorUserId(await d1(), database, parsedId.data),
    );
    return result
      ? privateJson(result)
      : message(404, "キャラクターまたは指定された版が見つかりません。");
  } catch (error) {
    return handleError(error);
  }
};

export const handleCharacterVersionRequest = async (
  id: string,
  versionId: string,
  request: Request,
): Promise<Response> => {
  if (request.method !== "GET") return message(405, "この操作には対応していません。");
  const parsed = z.object({ id: idSchema, versionId: idSchema }).safeParse({ id, versionId });
  if (!parsed.success) return message(422, "入力内容を確認してください。");
  try {
    const database = await db();
    const result = await readCharacterVersion(database, {
      characterId: parsed.data.id,
      versionId: parsed.data.versionId,
      userId: await resolveEditorUserId(await d1(), database, parsed.data.id),
    });
    return result
      ? privateJson(result)
      : message(404, "キャラクターまたは指定された版が見つかりません。");
  } catch (error) {
    return handleError(error);
  }
};

export const handleCharacterRestoreRequest = async (
  id: string,
  request: Request,
): Promise<Response> => {
  if (request.method !== "POST") return message(405, "この操作には対応していません。");
  const parsedId = idSchema.safeParse(id);
  if (!parsedId.success) return message(422, "入力内容を確認してください。");
  const requestError = mutationRequestError(request);
  if (requestError) return requestError;
  const payload = await readBody(request, restoreSchema);
  if (payload instanceof Response) return payload;
  try {
    const database = await db();
    const userId = await resolveEditorUserId(await d1(), database, parsedId.data);
    const version = await readCharacterVersion(database, {
      characterId: parsedId.data,
      versionId: payload.versionId,
      userId,
    });
    const { env } = await getPlatform();
    if (version && (await missingUploadedAvatar(env, version.content.avatarRef))) {
      return missingAvatarResponse();
    }
    const result = await restoreCharacterVersion(database, {
      id: parsedId.data,
      userId,
      ...payload,
    });
    cleanupAfterWrite(result);
    return privateJson({ id: parsedId.data, ...result });
  } catch (error) {
    return handleError(error);
  }
};
