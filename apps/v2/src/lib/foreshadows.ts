// 伏線 API クライアント（#372/#374）。expectedUpdatedAt を画面側へ返して、
// 古い編集画面が別の保存を黙って上書きしない形にする。
import { z } from "zod";

const storyForeshadowSchema = z.object({
  id: z.string(),
  hint: z.string(),
  condition: z.string(),
  reveal: z.string(),
  ord: z.number(),
  createdAt: z.number(),
  updatedAt: z.number(),
});

export type StoryForeshadow = z.infer<typeof storyForeshadowSchema>;

export type ForeshadowInput = {
  hint: string;
  condition: string;
  reveal: string;
};

const conversationForeshadowSchema = z.object({
  id: z.string(),
  hint: z.string(),
  condition: z.string(),
  reveal: z.string().nullable(),
  ord: z.number(),
  unlockedTurn: z.number().nullable(),
  unlockedBy: z.enum(["model", "manual"]).nullable(),
});

export type ConversationForeshadow = z.infer<typeof conversationForeshadowSchema>;

const storyListResponseSchema = z.object({ foreshadows: z.array(storyForeshadowSchema) });
const storyResponseSchema = z.object({ foreshadow: storyForeshadowSchema });
const deleteResponseSchema = z.object({ deleted: z.boolean() });
const conversationListResponseSchema = z.object({
  foreshadows: z.array(conversationForeshadowSchema),
});
const errorResponseSchema = z.object({ code: z.string().optional() });

export class ForeshadowRequestError extends Error {
  status: number;
  code: string | null;
  constructor(status: number, code: string | null) {
    super(`foreshadow api ${status}`);
    this.status = status;
    this.code = code;
  }
}

const readJson = async <T>(res: Response, schema: z.ZodType<T>): Promise<T> => {
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const errorBody = errorResponseSchema.safeParse(body);
    throw new ForeshadowRequestError(
      res.status,
      errorBody.success ? (errorBody.data.code ?? null) : null,
    );
  }
  return schema.parse(body);
};

const storyPath = (storyId: string) => `/api/stories/${encodeURIComponent(storyId)}/foreshadows`;
const conversationPath = (characterId: string) =>
  `/api/chat/${encodeURIComponent(characterId)}/foreshadows`;

export const loadStoryForeshadows = (storyId: string): Promise<StoryForeshadow[]> =>
  fetch(storyPath(storyId)).then((res) =>
    readJson(res, storyListResponseSchema).then((body) => body.foreshadows),
  );

export const createStoryForeshadow = (
  storyId: string,
  input: ForeshadowInput,
): Promise<StoryForeshadow> =>
  fetch(storyPath(storyId), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  }).then((res) => readJson(res, storyResponseSchema).then((body) => body.foreshadow));

export const updateStoryForeshadow = (
  storyId: string,
  foreshadow: StoryForeshadow,
  input: ForeshadowInput,
): Promise<StoryForeshadow> =>
  fetch(`${storyPath(storyId)}/${encodeURIComponent(foreshadow.id)}`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...input, expectedUpdatedAt: foreshadow.updatedAt }),
  }).then((res) => readJson(res, storyResponseSchema).then((body) => body.foreshadow));

export const deleteStoryForeshadow = (
  storyId: string,
  foreshadow: StoryForeshadow,
): Promise<void> =>
  fetch(`${storyPath(storyId)}/${encodeURIComponent(foreshadow.id)}`, {
    method: "DELETE",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ expectedUpdatedAt: foreshadow.updatedAt }),
  }).then((res) => readJson(res, deleteResponseSchema).then(() => undefined));

export const loadConversationForeshadows = (
  characterId: string,
  conversationId: string,
): Promise<ConversationForeshadow[]> =>
  fetch(
    `${conversationPath(characterId)}?conversationId=${encodeURIComponent(conversationId)}`,
  ).then((res) => readJson(res, conversationListResponseSchema).then((body) => body.foreshadows));

export const setConversationForeshadowUnlocked = (
  characterId: string,
  input: { conversationId: string; foreshadowId: string; unlocked: boolean },
): Promise<ConversationForeshadow[]> =>
  fetch(conversationPath(characterId), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      action: input.unlocked ? "unlock" : "lock",
      conversationId: input.conversationId,
      foreshadowId: input.foreshadowId,
    }),
  }).then((res) => readJson(res, conversationListResponseSchema).then((body) => body.foreshadows));
