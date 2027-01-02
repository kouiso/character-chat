// パーティモードのクライアント（RIT-216）。
import { beginReply } from "./reply-activity";

// 上限は画面とサーバで同じ値を使う（WORDING「文字数の上限」）。
export const GROUP_TITLE_MAX = 100;
export const GROUP_SCENE_MAX = 2000;
export const GROUP_ROLE_MAX = 100;
export const GROUP_MEMBERS_MIN = 2;
export const GROUP_MEMBERS_MAX = 8;
export const GROUP_LEADS = ["auto", "user", "member"] as const;
export type GroupLead = (typeof GROUP_LEADS)[number];

// 入れた内容のせいで断られた時は、同じ内容で送り直しても通らないので理由を見せる
export class GroupRejectedError extends Error {}

export type GroupReply = {
  speakerCharacterId: string;
  text: string;
  voiceMismatch: number;
};

export const createGroup = async (input: {
  title: string;
  characterIds: string[];
  scene?: string;
  userRole?: string;
  lead?: GroupLead;
}): Promise<{ id: string }> => {
  const res = await fetch("/api/groups", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { message?: string } | null;
    const message = body?.message ?? "場を作成できませんでした。";
    const rejected = res.status === 422 || res.status === 404;
    throw rejected ? new GroupRejectedError(message) : new Error(message);
  }
  return await res.json();
};

export const postGroupMessage = async (
  groupId: string,
  content: string,
): Promise<{ replies: GroupReply[] }> => {
  // 会話を離れても受け取りは続くので、その間は更新の読み直しを止める。
  const end = beginReply();
  try {
    const res = await fetch(`/api/groups/${encodeURIComponent(groupId)}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content }),
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { message?: string } | null;
      throw new Error(body?.message ?? "送信できませんでした。");
    }
    return await res.json();
  } finally {
    end();
  }
};
