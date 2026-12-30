// 資料（ロアブック）API（#379）。保存関数を HTTP へ出し、利用者×キャラの外へは触れさせない。
import {
  addLoreEntry,
  createDb,
  deleteLoreEntry,
  listLoreEntries,
  LoreError,
  updateLoreEntry,
} from "@v2/db";
import { z } from "zod";

import { canAccessCharacter } from "./character-access";
import { LOCAL_USER_ID } from "./identity";
import { assertAdultOnly, MinorContentError, minorSaveMessage } from "./minor-guard";
import { getPlatform } from "./platform";

const json = (status: number, body: Record<string, unknown>): Response =>
  Response.json(body, { status });

const bodySchema = z.object({
  keyword: z.string(),
  content: z.string(),
  expectedUpdatedAt: z.number().optional(),
});

const deleteBodySchema = z.object({
  expectedUpdatedAt: z.number(),
});

const errorResponse = (error: unknown): Response => {
  // code は画面が知っている値にそろえる
  if (error instanceof MinorContentError) {
    return json(422, { code: "invalid", message: minorSaveMessage(error) });
  }
  if (error instanceof LoreError) {
    const status = error.code === "invalid" ? 422 : 409;
    return json(status, { code: error.code });
  }
  throw error;
};

const scope = (characterId: string) => ({ userId: LOCAL_USER_ID, characterId });

const accessibleOr404 = async (d1: D1Database, characterId: string): Promise<Response | null> =>
  (await canAccessCharacter(d1, characterId)) ? null : json(404, { code: "not_found" });

export const handleLoreList = async (characterId: string): Promise<Response> => {
  const { env } = await getPlatform();
  const inaccessible = await accessibleOr404(env.DB, characterId);
  if (inaccessible) return inaccessible;
  const entries = await listLoreEntries(createDb(env.DB), scope(characterId));
  return json(200, { entries });
};

export const handleLoreCreate = async (
  characterId: string,
  request: Request,
): Promise<Response> => {
  const parsed = bodySchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) return json(422, { code: "invalid" });
  const { env } = await getPlatform();
  const inaccessible = await accessibleOr404(env.DB, characterId);
  if (inaccessible) return inaccessible;
  try {
    assertAdultOnly([parsed.data.keyword, parsed.data.content]);
    const entry = await addLoreEntry(createDb(env.DB), {
      scope: scope(characterId),
      keyword: parsed.data.keyword,
      content: parsed.data.content,
    });
    return json(201, { entry });
  } catch (error) {
    return errorResponse(error);
  }
};

export const handleLoreUpdate = async (
  characterId: string,
  loreId: string,
  request: Request,
): Promise<Response> => {
  const parsed = bodySchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) return json(422, { code: "invalid" });
  const { env } = await getPlatform();
  const inaccessible = await accessibleOr404(env.DB, characterId);
  if (inaccessible) return inaccessible;
  try {
    assertAdultOnly([parsed.data.keyword, parsed.data.content]);
    const entry = await updateLoreEntry(createDb(env.DB), {
      scope: scope(characterId),
      id: loreId,
      keyword: parsed.data.keyword,
      content: parsed.data.content,
      expectedUpdatedAt: parsed.data.expectedUpdatedAt,
    });
    if (!entry) return json(404, { code: "not_found" });
    return json(200, { entry });
  } catch (error) {
    return errorResponse(error);
  }
};

export const handleLoreDelete = async (
  characterId: string,
  loreId: string,
  request: Request,
): Promise<Response> => {
  const parsed = deleteBodySchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) return json(422, { code: "invalid" });
  const { env } = await getPlatform();
  const inaccessible = await accessibleOr404(env.DB, characterId);
  if (inaccessible) return inaccessible;
  try {
    const deleted = await deleteLoreEntry(createDb(env.DB), {
      scope: scope(characterId),
      id: loreId,
      expectedUpdatedAt: parsed.data.expectedUpdatedAt,
    });
    if (!deleted) return json(404, { code: "not_found" });
    return json(200, { deleted: true });
  } catch (error) {
    return errorResponse(error);
  }
};
