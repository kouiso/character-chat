// 板 CharacterEdit「描き直す」。「絵の見た目」の 4 欄だけから顔の絵を 1 枚描く。
// 会話が無いので生成の記録は残さず、置き場と参照の形は取り込み口（avatar-upload）が受け持つ。
import { composeVisualPrompt } from "@v2/db/character-version";
import { z } from "zod";

import { fetchImageBytes, pollForImage, prepareImageJob } from "./image-generation";
import { createNovitaClient } from "./image-novita";
import { createRunwareClient } from "./image-runware";
import { reportFailure } from "./log";
import { assertAdultOnly, minorGenerationMessage, MinorContentError } from "./minor-guard";

const field = z.string().trim().max(100).default("");
const lookSchema = z.object({ hair: field, eyes: field, body: field, outfit: field });

type DrawEnv = {
  NOVITA_API_KEY?: string;
  RUNWARE_API_KEY?: string;
  RUNWARE_API_BASE?: string;
  MOCK_API_BASE?: string;
};

export type DrawResult = { ok: true; bytes: Uint8Array } | { ok: false; response: Response };

const fail = (status: number, message: string): DrawResult => ({
  ok: false,
  response: Response.json({ message }, { status }),
});

const FAILED = "顔を描けませんでした。";

const promptFor = (look: z.infer<typeof lookSchema>) =>
  composeVisualPrompt({
    lookHair: look.hair,
    lookEyes: look.eyes,
    lookBody: look.body,
    lookOutfit: look.outfit,
  });

const generate = async (env: DrawEnv, visualPrompt: string): Promise<DrawResult> => {
  // 顔の絵は人に見せる面に出るので、会話の着衣の絵と同じ組み立てに固定する
  const { params, prompt, negativePrompt } = prepareImageJob(
    {
      visualPrompt,
      imageMeta: null,
      loraModel: null,
      loraWeight: null,
      loraTriggerPrompt: null,
    },
    [],
    "conversation",
    1,
    undefined,
    { safeMode: true },
  );
  const input = {
    prompt,
    negativePrompt,
    width: params.width,
    height: params.height,
    steps: params.steps,
    guidanceScale: params.guidanceScale,
  };
  let client = createNovitaClient({ apiKey: env.NOVITA_API_KEY, apiBase: env.MOCK_API_BASE });
  let taskId: string;
  try {
    taskId = await client.initTxt2Img(input);
  } catch (error) {
    if (!env.RUNWARE_API_KEY) throw error;
    client = createRunwareClient({ apiKey: env.RUNWARE_API_KEY, apiBase: env.RUNWARE_API_BASE });
    taskId = await client.initTxt2Img(input);
  }
  const result = await pollForImage(client, taskId);
  if ("failedReason" in result) throw new Error(result.failedReason);
  return { ok: true, bytes: await fetchImageBytes(fetch, result.imageUrl) };
};

export const drawAvatarImage = async (env: DrawEnv, body: unknown): Promise<DrawResult> => {
  const look = lookSchema.safeParse(body);
  if (!look.success) return fail(400, "リクエストを確認してください。");
  const visualPrompt = promptFor(look.data);
  if (!visualPrompt) return fail(400, "「絵の見た目」が、まだ空です。");
  try {
    // 18歳未満は描かない。欄の値と組み上げた指示の両方を送る前に見る
    assertAdultOnly([...Object.values(look.data), visualPrompt]);
    return await generate(env, visualPrompt);
  } catch (error) {
    if (error instanceof MinorContentError) return fail(422, minorGenerationMessage(error));
    // 失敗の文には指示の本文が混ざりうるので、記録には出来事だけ残す
    reportFailure(env, { event: "image_generation_error", level: "error", status: 502 });
    return fail(502, FAILED);
  }
};
