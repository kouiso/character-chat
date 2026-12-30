// パーティモードのクライアント（RIT-216）。
// 上限は画面とサーバで同じ値を使う（WORDING「文字数の上限」）。
import { z } from "zod";

export const GROUP_TITLE_MAX = 100;
export const GROUP_SCENE_MAX = 2000;
export const GROUP_ROLE_MAX = 100;
export const GROUP_MEMBERS_MIN = 2;
export const GROUP_MEMBERS_MAX = 8;
export const GROUP_LEADS = ["auto", "user", "member"] as const;
export type GroupLead = (typeof GROUP_LEADS)[number];
// 「ふだん」は選んでいない状態なので、指示文には何も足さない
export const GROUP_PICKED_MOODS = ["親しい", "深まる", "最高潮", "余韻"] as const;
export const GROUP_MOODS = ["ふだん", ...GROUP_PICKED_MOODS] as const;
export type GroupMood = (typeof GROUP_MOODS)[number];

// 入れた内容のせいで断られた時は、同じ内容で送り直しても通らないので理由を見せる
export class GroupRejectedError extends Error {}

const errorBodySchema = z.object({ message: z.string() });

export const readErrorMessage = async (res: Response): Promise<string | undefined> => {
  const parsed = errorBodySchema.safeParse(await res.json().catch(() => null));
  return parsed.success ? parsed.data.message : undefined;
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

export type GroupTurnRequest = {
  content?: string;
  speakers?: string[];
  regenerate?: boolean;
  rewindTo?: number;
  mood?: string;
};

export type GroupSettingPatch = {
  userRole?: string;
  lead?: GroupLead;
  replyCount?: number;
  showInner?: boolean;
};

const groupPath = (groupId: string) => `/api/groups/${encodeURIComponent(groupId)}`;

const sendJson = (url: string, method: string, body: unknown, signal?: AbortSignal) =>
  fetch(url, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });

// 応答は 1 人分ずつの SSE（lib/group-event.ts）
export const postGroupTurn = (groupId: string, body: GroupTurnRequest, signal: AbortSignal) =>
  sendJson(`${groupPath(groupId)}/messages`, "POST", body, signal);

export const saveGroupSetting = async (groupId: string, patch: GroupSettingPatch) => {
  const res = await sendJson(groupPath(groupId), "PATCH", patch);
  if (res.ok) return;
  throw new Error((await readErrorMessage(res)) ?? "保存できませんでした。");
};

export const chooseGroupReply = async (groupId: string, turn: number, content: string) => {
  const res = await sendJson(`${groupPath(groupId)}/messages`, "PUT", { turn, content });
  if (!res.ok) throw new Error("返事を選べませんでした。");
};
