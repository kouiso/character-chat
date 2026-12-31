// 伏線 API（#372）。保存関数を HTTP へ出し、自分のストーリーの外へは触れさせない。
import {
  addForeshadow,
  createDb,
  deleteForeshadow,
  ForeshadowError,
  listForeshadows,
  updateForeshadow,
} from "@v2/db";
import { z } from "zod";

import { LOCAL_USER_ID } from "./identity";
import { assertAdultOnly, MinorContentError, minorSaveMessage } from "./minor-guard";
import { getPlatform } from "./platform";

const json = (status: number, body: Record<string, unknown>): Response =>
  Response.json(body, { status });

const bodySchema = z.object({
  hint: z.string(),
  condition: z.string(),
  reveal: z.string(),
});

// 更新はトークン必須にする。省略を許すと、古い画面の保存が別の編集を黙って上書きする。
const updateBodySchema = bodySchema.extend({ expectedUpdatedAt: z.number() });

const deleteBodySchema = z.object({
  expectedUpdatedAt: z.number(),
});

const errorResponse = (error: unknown): Response => {
  // code は画面が知っている値にそろえる
  if (error instanceof MinorContentError) {
    return json(422, { code: "invalid", message: minorSaveMessage(error) });
  }
  if (error instanceof ForeshadowError) {
    const status = { invalid: 422, not_found: 404, limit_reached: 409, conflict: 409 }[error.code];
    return json(status, { code: error.code });
  }
  throw error;
};

const scope = (storyId: string) => ({ userId: LOCAL_USER_ID, storyId });

export const handleForeshadowList = async (storyId: string): Promise<Response> => {
  const { env } = await getPlatform();
  try {
    const foreshadows = await listForeshadows(createDb(env.DB), scope(storyId));
    return json(200, { foreshadows });
  } catch (error) {
    return errorResponse(error);
  }
};

export const handleForeshadowCreate = async (
  storyId: string,
  request: Request,
): Promise<Response> => {
  const parsed = bodySchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) return json(422, { code: "invalid" });
  const { env } = await getPlatform();
  try {
    assertAdultOnly([parsed.data.hint, parsed.data.condition, parsed.data.reveal]);
    const foreshadow = await addForeshadow(createDb(env.DB), {
      scope: scope(storyId),
      input: parsed.data,
    });
    return json(201, { foreshadow });
  } catch (error) {
    return errorResponse(error);
  }
};

export const handleForeshadowUpdate = async (
  storyId: string,
  foreshadowId: string,
  request: Request,
): Promise<Response> => {
  const parsed = updateBodySchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) return json(422, { code: "invalid" });
  const { env } = await getPlatform();
  try {
    assertAdultOnly([parsed.data.hint, parsed.data.condition, parsed.data.reveal]);
    const foreshadow = await updateForeshadow(createDb(env.DB), {
      scope: scope(storyId),
      id: foreshadowId,
      input: parsed.data,
      expectedUpdatedAt: parsed.data.expectedUpdatedAt,
    });
    if (!foreshadow) return json(404, { code: "not_found" });
    return json(200, { foreshadow });
  } catch (error) {
    return errorResponse(error);
  }
};

export const handleForeshadowDelete = async (
  storyId: string,
  foreshadowId: string,
  request: Request,
): Promise<Response> => {
  const parsed = deleteBodySchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) return json(422, { code: "invalid" });
  const { env } = await getPlatform();
  try {
    const deleted = await deleteForeshadow(createDb(env.DB), {
      scope: scope(storyId),
      id: foreshadowId,
      expectedUpdatedAt: parsed.data.expectedUpdatedAt,
    });
    if (!deleted) return json(404, { code: "not_found" });
    return json(200, { deleted: true });
  } catch (error) {
    return errorResponse(error);
  }
};
