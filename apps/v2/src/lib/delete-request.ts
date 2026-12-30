// 削除の確かめから呼ぶ要求。失敗は投げるだけにして、画面の文はシート側の固定文を使う。
import type { BulkDeleteResult } from "../server/api-conversation-bulk";
import type { ConversationListItem } from "../server/conversation-list";

// 404 は別の操作が先に消した物なので、消せたのと同じに扱う
export const requestDelete = async (url: string): Promise<void> => {
  const response = await fetch(url, { method: "DELETE" });
  if (!response.ok && response.status !== 404) throw new Error(`delete ${response.status}`);
};

export const fetchConversations = async (characterId: string): Promise<ConversationListItem[]> => {
  const response = await fetch(`/api/characters/${encodeURIComponent(characterId)}/conversations`);
  if (!response.ok) throw new Error(`conversations ${response.status}`);
  const body = (await response.json()) as { conversations: ConversationListItem[] };
  return body.conversations;
};

// サーバは区切って消すので、残りが無くなるまで続ける。消せなかった会話の id を返す
export const deleteConversations = async (url: string, retry: string[]): Promise<string[]> => {
  const failed: string[] = [];
  let rest = retry;
  let pending = 0;
  do {
    const response = await fetch(url, {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ retry: rest, skip: failed }),
    });
    if (!response.ok) throw new Error(`delete ${response.status}`);
    const result = (await response.json()) as BulkDeleteResult;
    failed.push(...result.failed);
    pending = result.pending;
    rest = [];
  } while (pending > 0);
  return failed;
};
