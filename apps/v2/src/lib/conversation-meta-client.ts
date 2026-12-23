// 画面から会話の名前と関係を読み書きする口。
import { z } from "zod";

const metaSchema = z.object({
  title: z.string(),
  relation: z.string(),
  createdAt: z.number(),
  imageCount: z.number(),
});

export type ConversationMeta = z.infer<typeof metaSchema>;

export type ConversationPatch = { title: string | null } | { relation: string };

const endpoint = (characterId: string, conversationId: string) =>
  `/api/chat/${encodeURIComponent(characterId)}/conversation?conversationId=${encodeURIComponent(conversationId)}`;

class ConversationMetaError extends Error {}

// 送る前で行がまだ無い会話は 404。失敗ではなく「まだ無い」として返す。
export const loadConversationMeta = async (
  characterId: string,
  conversationId: string,
  signal?: AbortSignal,
): Promise<ConversationMeta | null> => {
  const response = await fetch(endpoint(characterId, conversationId), { signal });
  if (response.status === 404) return null;
  if (!response.ok) throw new ConversationMetaError();
  return metaSchema.parse(await response.json());
};

const savedListeners = new Set<() => void>();

// 知らせの「元に戻す」はシートの外から送るので、一覧を出している画面はここで取り直しに気づく
export const subscribeConversationMetaSaved = (listener: () => void) => {
  savedListeners.add(listener);
  return () => {
    savedListeners.delete(listener);
  };
};

export const saveConversationMeta = async (
  characterId: string,
  conversationId: string,
  patch: ConversationPatch,
): Promise<void> => {
  const response = await fetch(endpoint(characterId, conversationId), {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(patch),
  });
  if (!response.ok) throw new ConversationMetaError();
  for (const listener of savedListeners) listener();
};
