// 会話ごとの伏線の解放状態 API（#374）。手での解放・取り消しは次のターンの指示文へ効く。
import {
  createDb,
  listConversationForeshadows,
  lockConversationForeshadow,
  unlockConversationForeshadow,
} from "@v2/db";
import { z } from "zod";

import { LOCAL_USER_ID } from "./identity";
import { getPlatform } from "./platform";

const json = (status: number, body: Record<string, unknown>): Response =>
  Response.json(body, { status });

const notFound = () => json(404, { code: "not_found" });

const listSchema = z.object({
  conversationId: z.string().min(1).max(120),
});

const actionSchema = z.object({
  action: z.enum(["unlock", "lock"]),
  conversationId: z.string().min(1).max(120),
  foreshadowId: z.string().min(1).max(120),
});

const readList = async (characterId: string, conversationId: string) => {
  const { env } = await getPlatform();
  return listConversationForeshadows(createDb(env.DB), {
    userId: LOCAL_USER_ID,
    conversationId,
    characterId,
  });
};

export const handleConversationForeshadowList = async (
  characterId: string,
  request: Request,
): Promise<Response> => {
  const url = new URL(request.url);
  const parsed = listSchema.safeParse({ conversationId: url.searchParams.get("conversationId") });
  if (!parsed.success) return json(422, { code: "invalid" });
  const foreshadows = await readList(characterId, parsed.data.conversationId);
  if (!foreshadows) return notFound();
  return json(200, { foreshadows });
};

export const handleConversationForeshadowAction = async (
  characterId: string,
  request: Request,
): Promise<Response> => {
  const parsed = actionSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json(422, { code: "invalid" });
  const { conversationId, foreshadowId, action } = parsed.data;
  const { env } = await getPlatform();
  const db = createDb(env.DB);
  const valid =
    action === "unlock"
      ? await unlockConversationForeshadow(db, {
          userId: LOCAL_USER_ID,
          conversationId,
          foreshadowId,
          characterId,
        })
      : await lockConversationForeshadow(db, {
          userId: LOCAL_USER_ID,
          conversationId,
          foreshadowId,
          characterId,
        });
  if (!valid) return notFound();
  const foreshadows = await listConversationForeshadows(db, {
    userId: LOCAL_USER_ID,
    conversationId,
    characterId,
  });
  if (!foreshadows) return notFound();
  return json(200, { foreshadows });
};
