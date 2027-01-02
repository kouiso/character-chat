// AI がおぼえた好みの API の呼び出し。上限は server/api-learned-preference.ts と同じ数。
import { z } from "zod";

import type { LearnedKey, LearnedPreference } from "@v2/db";

export type { LearnedEntry, LearnedKey, LearnedPreference } from "@v2/db";

export const learnedMaxChars = (key: LearnedKey): number => (key === "callName" ? 10 : 500);

const entrySchema = z
  .object({
    value: z.string(),
    source: z.enum(["talk", "meet", "manual", "default"]),
    updatedAt: z.number().nullable().default(null),
  })
  .nullable();

const preferenceSchema = z.object({
  callName: entrySchema,
  persona: entrySchema,
  likedTags: entrySchema,
  avoidedTags: entrySchema,
  scenes: entrySchema,
  voice: entrySchema,
});

// 保存の応答だけが持つ。戻す物が無い書き換えには「元に戻す」を出さない
const savedSchema = preferenceSchema.extend({ undoable: z.boolean() });

export const EMPTY_PREFERENCE: LearnedPreference = {
  callName: null,
  persona: null,
  likedTags: null,
  avoidedTags: null,
  scenes: null,
  voice: null,
};

const parsePreference = async (response: Response): Promise<LearnedPreference> =>
  preferenceSchema.parse(await response.json());

export const fetchPreference = async (): Promise<LearnedPreference> => {
  const response = await fetch("/api/preferences");
  if (!response.ok) throw new Error(`preferences ${response.status}`);
  return parsePreference(response);
};

// 断られた理由を持つ失敗。やり直しても通らんので、画面はこの文を出す。
export class PreferenceRejectedError extends Error {}

// editId は書き換え 1 回ごとの番号。「元に戻す」はこの番号だけを送り、前の行はサーバーが戻す
export const patchPreference = async (
  key: LearnedKey,
  value: string,
  editId: string,
): Promise<z.infer<typeof savedSchema>> => {
  const response = await fetch("/api/preferences", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ key, value, editId }),
  });
  if (response.status === 422) {
    const body = z.object({ message: z.string() }).parse(await response.json());
    throw new PreferenceRejectedError(body.message);
  }
  if (!response.ok) throw new Error(`preferences ${response.status}`);
  return savedSchema.parse(await response.json());
};

// 期限が過ぎたか、後から別の書き換えが入って、もう戻せない
export class PreferenceUndoExpiredError extends Error {}

export const undoPreference = async (
  key: LearnedKey,
  editId: string,
): Promise<LearnedPreference> => {
  const response = await fetch("/api/preferences", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ key, editId }),
  });
  if (response.status === 409) throw new PreferenceUndoExpiredError();
  if (!response.ok) throw new Error(`preferences ${response.status}`);
  return parsePreference(response);
};

export const resetPreference = async (): Promise<void> => {
  const response = await fetch("/api/preferences", { method: "DELETE" });
  if (!response.ok) throw new Error(`preferences ${response.status}`);
};
