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

export const EMPTY_PREFERENCE: LearnedPreference = {
  callName: null,
  persona: null,
  likedTags: null,
  avoidedTags: null,
  scenes: null,
  voice: null,
};

export const parsePreference = async (response: Response): Promise<LearnedPreference> =>
  preferenceSchema.parse(await response.json());

export const fetchPreference = async (): Promise<LearnedPreference> => {
  const response = await fetch("/api/preferences");
  if (!response.ok) throw new Error(`preferences ${response.status}`);
  return parsePreference(response);
};

// 断られた理由を持つ失敗。やり直しても通らんので、画面はこの文を出す。
export class PreferenceRejectedError extends Error {}

export const patchPreference = async (
  key: LearnedKey,
  value: string,
  source: "talk" | "meet" | "manual" = "manual",
  updatedAt?: number,
  // 書いた後の好みを読みたい呼び出しは、返した応答を parsePreference に渡す
): Promise<Response> => {
  const response = await fetch("/api/preferences", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ key, value, source, updatedAt }),
  });
  if (response.status === 422) {
    const body = z.object({ message: z.string() }).parse(await response.json());
    throw new PreferenceRejectedError(body.message);
  }
  if (!response.ok) throw new Error(`preferences ${response.status}`);
  return response;
};

export const resetPreference = async (): Promise<void> => {
  const response = await fetch("/api/preferences", { method: "DELETE" });
  if (!response.ok) throw new Error(`preferences ${response.status}`);
};
