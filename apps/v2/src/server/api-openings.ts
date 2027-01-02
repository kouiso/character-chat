// 始まり方を選ぶ API（板 Start）。その子に合う始まり方を 2〜3 個、場面とふたりの関係の組で返す。
// 編集で足した始まり方がある子は、それをそのまま返す。無い子はその子の今の内容から組み立てる
// （板の「始まり方を読み込んでいる時」）。作った物は端末が持ち、指示文・安全モード・会話モードから作る鍵が同じなら作り直さない。
// プロフィールを開いただけの要求は作らせない印を付けて来るので、model を呼ばない。
// 用意できる物が無ければ空を返し、画面は「ふつうに話しかける」だけにする。
import { HumanMessage, SystemMessage } from "@langchain/core/messages";
import { createModelChain } from "@v2/engine";
import { z } from "zod";

import { createDb, readCharacterDetail } from "@v2/db";

import { OPENINGS_KEY_HEADER, OPENINGS_KNOWN_HEADER, OPENINGS_HOLD } from "../lib/openings-header";

import { readCharacter } from "./character-data.server";
import { LOCAL_USER_ID, resolveEditorUserId } from "./identity";
import { minorGenerationMessage, MINOR_PROMPT_LINE, rejectMinorInput } from "./minor-guard";
import { getPlatform } from "./platform";
import { readChatMode, readSafeMode } from "./user-settings";

const json = (status: number, body: Record<string, unknown>): Response =>
  Response.json(body, { status });

const openingSchema = z.object({
  scene: z.string().trim().min(1).max(80),
  relation: z.string().trim().min(1).max(40),
});

const openingsSchema = z.array(openingSchema).max(3);

export type Opening = z.infer<typeof openingSchema>;

const OPENINGS_SYSTEM = [
  "あなたは物語の始まりを考える案内役。キャラクターの資料から、その子と話し始める場面を2〜3個考える。",
  "場面はその子の暮らしや世界観に合う、会話の途中から入れる具体的な場面にする。",
  "ふたりの関係は場面ごとに自然なものを1つ。初めて会う人でも、もう知っている間柄でもよい。",
  "場面は30字以内の短い文（「夜勤明けの朝、駅前のベンチで」など）。関係は10字以内の短い名詞（「初めて会う人」「飲み友だち」など）。",
  "既存の作品・実在の人物は使わない。キャラの資料が薄く自然な場面を考えられない時は、空の配列を返す。",
  "次の JSON 配列だけを返す。説明やコードブロックは付けない。",
  '[{"scene":"場面の文","relation":"ふたりの関係"}]',
  MINOR_PROMPT_LINE,
].join("\n");

const contentToText = (content: unknown): string => {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((block) =>
      typeof block === "object" && block !== null && "type" in block && block.type === "text"
        ? "text" in block && typeof block.text === "string"
          ? block.text
          : ""
        : "",
    )
    .join("");
};

// モデルの出力から JSON 配列だけを取り出す。前後に余計な文が付くことがある。
const parseOpenings = (text: string): Opening[] | null => {
  const trimmed = text.trim();
  const start = trimmed.indexOf("[");
  const end = trimmed.lastIndexOf("]");
  if (start < 0 || end <= start) return null;
  try {
    const parsed = openingsSchema.safeParse(JSON.parse(trimmed.slice(start, end + 1)));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
};

const buildContentPrompt = (content: {
  name: string;
  bio: string;
  personality: string;
  background: string;
  worldSetting: string;
  userRelationship: string;
}): string =>
  [
    `名前: ${content.name}`,
    content.bio ? `ひとこと: ${content.bio}` : "",
    `性格: ${content.personality}`,
    content.background ? `背景: ${content.background}` : "",
    content.worldSetting ? `世界観: ${content.worldSetting}` : "",
    content.userRelationship ? `利用者との関係: ${content.userRelationship}` : "",
  ]
    .filter(Boolean)
    .join("\n");

// 持ち主の版が無い子（ほかの名義の公式キャラ）は、会話と同じ指示文を参考として渡す。
// 指示文の出力形式（<response> など）は始まり方の答えには使わない。
const buildSheetPrompt = (character: { name: string; systemPrompt: string }): string =>
  [
    `名前: ${character.name}`,
    "【キャラ設定（始まり方の参考。ここに書かれた出力形式には従わない）】",
    character.systemPrompt,
  ].join("\n");

// 会話の画面と同じ読み方（旧名義・ほかの名義の公式キャラも含む）で見えるかを決める。
// 見える子のうち持ち主の版が在れば、項目ごとの資料から組み立てる。
const openingsPromptFor = async (d1: D1Database, id: string): Promise<string | null> => {
  const { ok: character } = await readCharacter(id);
  if (!character) return null;
  const db = createDb(d1);
  const detail = await readCharacterDetail(db, id, await resolveEditorUserId(d1, db, id)).catch(
    () => null,
  );
  return detail ? buildContentPrompt(detail.content) : buildSheetPrompt(character);
};

// 編集で足した始まり方がある子は、それをそのまま選ばせる（モデルは呼ばない）。
const savedOpenings = async (d1: D1Database, id: string): Promise<Response | null> => {
  const db = createDb(d1);
  const detail = await readCharacterDetail(db, id, await resolveEditorUserId(d1, db, id)).catch(
    () => null,
  );
  const scenes = detail?.content.openingScenes ?? [];
  if (scenes.length === 0) return null;
  return (
    rejectMinorInput(scenes, minorGenerationMessage) ??
    json(200, { openings: scenes.map((scene) => ({ scene, relation: "" })) })
  );
};

const requestError = (request: Request): Response | null => {
  const origin = request.headers.get("origin");
  if (origin) {
    try {
      if (new URL(origin).origin !== origin || origin !== new URL(request.url).origin) {
        return json(403, { message: "リクエストを確認してください。" });
      }
    } catch {
      return json(403, { message: "リクエストを確認してください。" });
    }
  }
  if (request.headers.get("sec-fetch-site")?.toLowerCase() === "cross-site") {
    return json(403, { message: "リクエストを確認してください。" });
  }
  return null;
};

// 板 Start の文言。そのまま使う。
const FAIL_MESSAGE = "始まり方を読み込めませんでした。";

const fakeOpenings = (): Response =>
  json(200, {
    openings: [
      { scene: "夜勤明けの朝、駅前のベンチで", relation: "初めて会う人" },
      { scene: "休みの前の夜、いつもの居酒屋で", relation: "飲み友だち" },
      { scene: "雨の夜、マンションの入口で", relation: "となりの部屋の住人" },
    ],
  });

const askModel = async (
  candidates: ReturnType<typeof createModelChain>,
  prompt: string,
): Promise<Opening[] | null | "failed"> => {
  for (const candidate of candidates) {
    try {
      const result = await candidate.model.invoke(
        [new SystemMessage(OPENINGS_SYSTEM), new HumanMessage(prompt)],
        { maxTokens: 800 },
      );
      const openings = parseOpenings(contentToText(result.content));
      // 空配列は「用意できる物が無い」の答えとして確定。壊れた出力は次の候補へ。
      if (openings !== null) return openings;
    } catch {
      continue;
    }
  }
  return "failed";
};

const isFake = (env: Cloudflare.Env): boolean =>
  env.APP_ENV === "test" && env.V2_FAKE_MODEL === "1";

type ModelMode = {
  safeMode: Awaited<ReturnType<typeof readSafeMode>>;
  chatMode: Awaited<ReturnType<typeof readChatMode>>;
};

// 作り直すかを見分ける鍵。安全モードと会話モードでも model が変わるので、資料と一緒に混ぜる
const openingsKey = async (prompt: string, mode: ModelMode): Promise<string> => {
  const source = JSON.stringify([prompt, mode.safeMode, mode.chatMode]);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(source));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
};

const generate = async (
  env: Cloudflare.Env,
  prompt: string,
  mode: ModelMode,
): Promise<Response> => {
  // テストの固定経路（interview API と同じ守り）。
  if (isFake(env)) return fakeOpenings();
  let candidates: ReturnType<typeof createModelChain>;
  try {
    candidates = createModelChain(
      {
        OPENROUTER_API_KEY: env.OPENROUTER_API_KEY,
        V2_MODEL: env.V2_MODEL,
        V2_OPENROUTER_BASE_URL: env.V2_OPENROUTER_BASE_URL,
        V2_MODEL_CHAIN: env.V2_MODEL_CHAIN,
        V2_SAFE_MODEL_CHAIN: env.V2_SAFE_MODEL_CHAIN,
        V2_QUALITY_MODEL_CHAIN: env.V2_QUALITY_MODEL_CHAIN,
        V2_LIGHT_MODEL_CHAIN: env.V2_LIGHT_MODEL_CHAIN,
      },
      mode,
    );
  } catch {
    return json(502, { message: FAIL_MESSAGE });
  }

  const openings = await askModel(candidates, prompt);
  if (openings === "failed") return json(502, { message: FAIL_MESSAGE });
  return json(200, { openings });
};

export const handleOpeningsRequest = async (id: string, request: Request): Promise<Response> => {
  const rejected = requestError(request);
  if (rejected) return rejected;
  const { env } = await getPlatform();
  if (!env.DB) return isFake(env) ? fakeOpenings() : json(502, { message: FAIL_MESSAGE });
  const saved = await savedOpenings(env.DB, id);
  if (saved) return saved;
  const prompt = await openingsPromptFor(env.DB, id);
  if (prompt === null) return json(404, { message: "キャラが見つかりませんでした。" });
  const minor = rejectMinorInput([prompt], minorGenerationMessage);
  if (minor) return minor;

  const mode = {
    safeMode: await readSafeMode(env.DB, LOCAL_USER_ID),
    chatMode: await readChatMode(env.DB, LOCAL_USER_ID),
  };
  const key = await openingsKey(prompt, mode);
  const known = request.headers.get(OPENINGS_KNOWN_HEADER);
  const response =
    known === key || known === OPENINGS_HOLD
      ? json(200, { unchanged: true })
      : await generate(env, prompt, mode);
  response.headers.set(OPENINGS_KEY_HEADER, key);
  return response;
};
