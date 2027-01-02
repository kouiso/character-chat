// PATCH /api/characters/:id/pin — 「いつもの子」にする・外す（板 Profile）。
import { pinCharacter, unpinCharacter } from "@v2/db";
import { z } from "zod";

import { canAccessCharacter } from "./character-access";
import { crossOriginError, crossSiteError } from "./cross-origin";
import { LOCAL_USER_ID } from "./identity";
import { getPlatform } from "./platform";

const bodySchema = z.object({ pinned: z.boolean() });

const json = (status: number, body: Record<string, unknown>): Response =>
  Response.json(body, { status });

export const handlePinRequest = async (
  characterId: string,
  request: Request,
): Promise<Response> => {
  const requestError = crossOriginError(request) ?? crossSiteError(request);
  if (requestError) return requestError;
  const body = bodySchema.safeParse(await request.json().catch(() => null));
  if (!body.success) return json(400, { message: "入力内容を確認してください。" });
  const { env } = await getPlatform();
  if (!(await canAccessCharacter(env.DB, characterId)))
    return json(404, { message: "キャラクターが見つかりません。" });
  const write = body.data.pinned ? pinCharacter : unpinCharacter;
  await write(env.DB, LOCAL_USER_ID, characterId, Date.now());
  return json(200, { pinned: body.data.pinned });
};
