// AI がおぼえた好みの API。画面で書き換える値は指示文に入るので、18歳未満の確認を通す。
import {
  CALL_NAME_MAX_CHARS,
  LEARNED_KEYS,
  LEARNED_TEXT_MAX_CHARS,
  readLearnedPreference,
  resetLearnedPreference,
  saveLearnedPreference,
  undoLearnedPreference,
} from "@v2/db";
import { z } from "zod";

import { LOCAL_USER_ID } from "./identity";
import { tryPurgePreferenceUndo } from "./memory-purge";
import { MinorContentError, minorSaveMessage } from "./minor-guard";
import { getPlatform } from "./platform";

const json = (status: number, body: unknown): Response => Response.json(body, { status });

// どの書き換えを元に戻すかを指すので、書き換えと同じ番号を受ける
const undoSchema = z.object({ key: z.enum(LEARNED_KEYS), editId: z.uuid() });

const patchSchema = undoSchema
  .extend({ value: z.string().trim() })
  .refine(
    ({ key, value }) =>
      [...value].length <= (key === "callName" ? CALL_NAME_MAX_CHARS : LEARNED_TEXT_MAX_CHARS),
    { message: "文字数が上限を超えています。" },
  );

export const handlePreferenceReadRequest = async (): Promise<Response> => {
  const { env } = await getPlatform();
  await tryPurgePreferenceUndo(env, LOCAL_USER_ID);
  return json(200, await readLearnedPreference(env.DB, LOCAL_USER_ID));
};

export const handlePreferenceWriteRequest = async (request: Request): Promise<Response> => {
  const parsed = patchSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return json(400, { message: parsed.error.issues.map((issue) => issue.message).join(" ") });
  }
  const { key, value, editId } = parsed.data;
  const { env } = await getPlatform();
  let undoable: boolean;
  try {
    undoable = await saveLearnedPreference(env.DB, LOCAL_USER_ID, key, value, Date.now(), editId);
  } catch (error) {
    if (!(error instanceof MinorContentError)) throw error;
    return json(422, { message: minorSaveMessage(error) });
  }
  // 先に掃除すると、送り直された書き換えの控えを失い、前の値へ戻せなくなる
  await tryPurgePreferenceUndo(env, LOCAL_USER_ID);
  return json(200, { ...(await readLearnedPreference(env.DB, LOCAL_USER_ID)), undoable });
};

export const handlePreferenceUndoRequest = async (request: Request): Promise<Response> => {
  const parsed = undoSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return json(400, { message: parsed.error.issues.map((issue) => issue.message).join(" ") });
  }
  const { key, editId } = parsed.data;
  const { env } = await getPlatform();
  await tryPurgePreferenceUndo(env, LOCAL_USER_ID);
  const undone = await undoLearnedPreference(env.DB, LOCAL_USER_ID, key, editId, Date.now());
  // 期限が過ぎたか、後から別の書き換えや「最初に戻す」が入った。遅れて届いた取り消しで、古い好みを戻さん
  if (!undone) return json(409, { message: "もう元に戻せません。" });
  return json(200, await readLearnedPreference(env.DB, LOCAL_USER_ID));
};

export const handlePreferenceResetRequest = async (): Promise<Response> => {
  const { env } = await getPlatform();
  await resetLearnedPreference(env.DB, LOCAL_USER_ID, Date.now());
  return json(200, await readLearnedPreference(env.DB, LOCAL_USER_ID));
};
