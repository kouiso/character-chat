// 伏線 API クライアント（#372/#374）。expectedUpdatedAt を画面側へ返して、
// 古い編集画面が別の保存を黙って上書きしない形にする。
export type StoryForeshadow = {
  id: string;
  hint: string;
  condition: string;
  reveal: string;
  ord: number;
  createdAt: number;
  updatedAt: number;
};

export type ForeshadowInput = {
  hint: string;
  condition: string;
  reveal: string;
};

export type ConversationForeshadow = {
  id: string;
  hint: string;
  condition: string;
  reveal: string | null;
  ord: number;
  unlockedTurn: number | null;
  unlockedBy: "model" | "manual" | null;
};

export class ForeshadowRequestError extends Error {
  status: number;
  code: string | null;
  constructor(status: number, code: string | null) {
    super(`foreshadow api ${status}`);
    this.status = status;
    this.code = code;
  }
}

const readJson = async <T>(res: Response): Promise<T> => {
  const body = (await res.json().catch(() => null)) as { code?: unknown } | null;
  if (!res.ok) {
    throw new ForeshadowRequestError(res.status, typeof body?.code === "string" ? body.code : null);
  }
  return body as T;
};

const storyPath = (storyId: string) => `/api/stories/${encodeURIComponent(storyId)}/foreshadows`;
const conversationPath = (characterId: string) =>
  `/api/chat/${encodeURIComponent(characterId)}/foreshadows`;

export const loadStoryForeshadows = (storyId: string): Promise<StoryForeshadow[]> =>
  fetch(storyPath(storyId)).then((res) =>
    readJson<{ foreshadows: StoryForeshadow[] }>(res).then((body) => body.foreshadows),
  );

export const createStoryForeshadow = (
  storyId: string,
  input: ForeshadowInput,
): Promise<StoryForeshadow> =>
  fetch(storyPath(storyId), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  }).then((res) => readJson<{ foreshadow: StoryForeshadow }>(res).then((body) => body.foreshadow));

export const updateStoryForeshadow = (
  storyId: string,
  foreshadow: StoryForeshadow,
  input: ForeshadowInput,
): Promise<StoryForeshadow> =>
  fetch(`${storyPath(storyId)}/${encodeURIComponent(foreshadow.id)}`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...input, expectedUpdatedAt: foreshadow.updatedAt }),
  }).then((res) => readJson<{ foreshadow: StoryForeshadow }>(res).then((body) => body.foreshadow));

export const deleteStoryForeshadow = (
  storyId: string,
  foreshadow: StoryForeshadow,
): Promise<void> =>
  fetch(`${storyPath(storyId)}/${encodeURIComponent(foreshadow.id)}`, {
    method: "DELETE",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ expectedUpdatedAt: foreshadow.updatedAt }),
  }).then((res) => readJson<{ deleted: boolean }>(res).then(() => undefined));

export const loadConversationForeshadows = (
  characterId: string,
  conversationId: string,
): Promise<ConversationForeshadow[]> =>
  fetch(
    `${conversationPath(characterId)}?conversationId=${encodeURIComponent(conversationId)}`,
  ).then((res) =>
    readJson<{ foreshadows: ConversationForeshadow[] }>(res).then((body) => body.foreshadows),
  );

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
  }).then((res) =>
    readJson<{ foreshadows: ConversationForeshadow[] }>(res).then((body) => body.foreshadows),
  );
