// AI がおぼえた好みの API。画面で書き換える値は指示文に入るので、18歳未満の確認を通す。
import {
  CALL_NAME_MAX_CHARS,
  LEARNED_KEYS,
  LEARNED_TEXT_MAX_CHARS,
  readLearnedPreference,
  resetLearnedPreference,
  saveLearnedPreference,
} from "@v2/db";
import { z } from "zod";

import { LOCAL_USER_ID } from "./identity";
import { MinorContentError, minorSaveMessage } from "./minor-guard";
import { getPlatform } from "./platform";

const json = (status: number, body: unknown): Response => Response.json(body, { status });

const patchSchema = z
  .object({
    key: z.enum(LEARNED_KEYS),
    value: z.string().trim(),
    source: z.enum(["talk", "meet", "manual"]).default("manual"),
    // 「元に戻す」で返す前の日時。0 も正しい値
    updatedAt: z.number().int().min(0).optional(),
  })
  .refine(
    ({ key, value }) =>
      [...value].length <= (key === "callName" ? CALL_NAME_MAX_CHARS : LEARNED_TEXT_MAX_CHARS),
    { message: "文字数が上限を超えています。" },
  );

export const handlePreferenceReadRequest = async (): Promise<Response> => {
  const { env } = await getPlatform();
  return json(200, await readLearnedPreference(env.DB, LOCAL_USER_ID));
};

export const handlePreferenceWriteRequest = async (request: Request): Promise<Response> => {
  const parsed = patchSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return json(400, { message: parsed.error.issues.map((issue) => issue.message).join(" ") });
  }
  const { key, value, source, updatedAt } = parsed.data;
  const { env } = await getPlatform();
  try {
    await saveLearnedPreference(env.DB, LOCAL_USER_ID, key, value, source, Date.now(), updatedAt);
  } catch (error) {
    if (!(error instanceof MinorContentError)) throw error;
    return json(422, { message: minorSaveMessage(error) });
  }
  return json(200, await readLearnedPreference(env.DB, LOCAL_USER_ID));
};

export const handlePreferenceResetRequest = async (): Promise<Response> => {
  const { env } = await getPlatform();
  await resetLearnedPreference(env.DB, LOCAL_USER_ID, Date.now());
  return json(200, await readLearnedPreference(env.DB, LOCAL_USER_ID));
};
