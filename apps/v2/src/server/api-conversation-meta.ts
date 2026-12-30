// GET・PATCH /api/chat/:id/conversation — 会話の名前と「ふたりの関係」（#305 / #172）。
// ?conversationId は必須。自分の会話で、そのキャラの物だけを読み書きする。
import {
  createDb,
  listConversationImages,
  readConversationMeta,
  updateConversationMeta,
} from "@v2/db";
import { PROMPT_VERSION } from "@v2/prompt";
import { z } from "zod";

import {
  CONVERSATION_RELATION_MAX,
  CONVERSATION_TITLE_MAX,
  UNTITLED_CONVERSATION,
  toSingleLine,
} from "../lib/conversation-meta";
import { crossOriginError, crossSiteError } from "./cross-origin";
import { LOCAL_USER_ID } from "./identity";
import { minorSaveMessage, rejectMinorInput } from "./minor-guard";
import { getPlatform } from "./platform";

const idSchema = z.string().min(1).max(120);

const patchSchema = z
  .object({
    // null は「名付ける前」へ戻す（知らせの「元に戻す」用）。
    title: z
      .string()
      .transform((value) => toSingleLine(value) || UNTITLED_CONVERSATION)
      .pipe(z.string().max(CONVERSATION_TITLE_MAX))
      .nullable()
      .transform((value) => value ?? "")
      .optional(),
    relation: z
      .string()
      .transform(toSingleLine)
      .pipe(z.string().max(CONVERSATION_RELATION_MAX))
      .optional(),
  })
  .strict()
  .refine((value) => value.title !== undefined || value.relation !== undefined);

const privateJson = (body: unknown, status = 200): Response =>
  Response.json(body, {
    status,
    headers: { "cache-control": "private, no-store", pragma: "no-cache", vary: "Authorization" },
  });

const notFound = () => privateJson({ message: "会話が見つかりません。" }, 404);
const invalid = () => privateJson({ message: "入力を確かめてください。" }, 400);

const readKey = (characterId: string, request: Request) => {
  const character = idSchema.safeParse(characterId);
  const conversation = idSchema.safeParse(new URL(request.url).searchParams.get("conversationId"));
  if (!character.success || !conversation.success) return null;
  return { id: conversation.data, characterId: character.data, userId: LOCAL_USER_ID };
};

export const handleConversationMetaRead = async (
  characterId: string,
  request: Request,
): Promise<Response> => {
  const requestError = crossSiteError(request);
  if (requestError) return requestError;
  const key = readKey(characterId, request);
  if (!key) return invalid();
  const { env } = await getPlatform();
  const db = createDb(env.DB);
  const meta = await readConversationMeta(db, key);
  if (!meta) return notFound();
  // アルバムの画面と同じ読み方で数える（枚数と中身がずれないように）。
  const images = await listConversationImages(
    db,
    { userId: key.userId, characterId: key.characterId, promptVersion: PROMPT_VERSION },
    key.id,
  );
  return privateJson({ ...meta, imageCount: images.length });
};

export const handleConversationMetaPatch = async (
  characterId: string,
  request: Request,
): Promise<Response> => {
  const requestError = crossOriginError(request) ?? crossSiteError(request);
  if (requestError) return requestError;
  const key = readKey(characterId, request);
  const body = patchSchema.safeParse(await request.json().catch(() => null));
  if (!key || !body.success) return invalid();
  const minor = rejectMinorInput([body.data.relation], minorSaveMessage);
  if (minor) return privateJson(await minor.json(), minor.status);
  const { env } = await getPlatform();
  const updated = await updateConversationMeta(createDb(env.DB), key, body.data);
  return updated ? privateJson(body.data) : notFound();
};
