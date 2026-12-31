// この子との画像の設定 API（#319）。行が無い子は既定（混ぜる・ふつう）を返す。
import { IMAGE_FREQUENCIES, readCharacterPreference, saveCharacterPreference } from "@v2/db";
import { z } from "zod";

import { readJsonBody } from "./api-voice";
import { canAccessCharacter } from "./character-access";
import { LOCAL_USER_ID } from "./identity";
import { getPlatform } from "./platform";

const bodySchema = z.strictObject({
  imageMix: z.boolean(),
  imageFrequency: z.enum(IMAGE_FREQUENCIES),
});

const notFound = () => Response.json({ error: "not_found" }, { status: 404 });

export const handleCharacterPreferenceGet = async (characterId: string): Promise<Response> => {
  const { env } = await getPlatform();
  if (!(await canAccessCharacter(env.DB, characterId))) return notFound();
  return Response.json(await readCharacterPreference(env.DB, LOCAL_USER_ID, characterId));
};

export const handleCharacterPreferencePut = async (
  characterId: string,
  request: Request,
): Promise<Response> => {
  const { env } = await getPlatform();
  if (!(await canAccessCharacter(env.DB, characterId))) return notFound();
  const parsed = bodySchema.safeParse(await readJsonBody(request));
  if (!parsed.success) return Response.json({ error: "invalid_body" }, { status: 400 });
  await saveCharacterPreference(env.DB, {
    ...parsed.data,
    userId: LOCAL_USER_ID,
    characterId,
    now: Date.now(),
  });
  return Response.json(parsed.data);
};
