// 話しながら決める API（板 CreateCharacter）。入力とこれまでの答えから次の質問を 1 つ返す。
// 質問は 2 つまで。何も保存しない。最後の下書きは draft API が interview を受けて作る。
import { HumanMessage, SystemMessage } from "@langchain/core/messages";
import { createModelChain } from "@v2/engine";
import { z } from "zod";

import { LOCAL_USER_ID } from "./identity";
import { minorGenerationMessage, MINOR_PROMPT_LINE, rejectMinorInput } from "./minor-guard";
import { getPlatform } from "./platform";
import { readChatMode, readSafeMode } from "./user-settings";

const json = (status: number, body: Record<string, unknown>): Response =>
  Response.json(body, { status });

const answerSchema = z.object({
  question: z.string().trim().min(1).max(500),
  answer: z.string().trim().min(1).max(500),
});

export const interviewBodySchema = z.object({
  keywords: z.string().trim().max(500),
  answers: z.array(answerSchema).max(2),
});

// 板は質問 2 つで終わる（「質問はこれで最後です」）。3 つめは聞かない。
export const INTERVIEW_MAX_QUESTIONS = 2;

const questionSchema = z.object({
  question: z.string().trim().min(1).max(500),
  choices: z.array(z.string().trim().min(1).max(100)).min(2).max(8),
});
export type InterviewQuestion = z.infer<typeof questionSchema>;

const INTERVIEW_SYSTEM = [
  "あなたはキャラクターづくりを手伝う聞き手。利用者が会いたい子を一緒に決める。",
  "これまでの入力と答えを踏まえて、キャラの雰囲気を決めるのにいちばん効く質問を 1 つだけ考える。",
  "質問はやさしい文で 1 文。選びやすい答えの例を 3〜6 個、短い言葉で付ける。",
  "すでに聞いた事と重なる質問はしない。既存の作品・実在の人物は使わない。",
  "次の JSON オブジェクト1つだけを返す。説明やコードブロックは付けない。",
  '{"question":"質問の文","choices":["答えの例1","答えの例2","答えの例3"]}',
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

export const parseInterviewQuestion = (text: string): InterviewQuestion | null => {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const result = questionSchema.safeParse(JSON.parse(text.slice(start, end + 1)));
    return result.success ? result.data : null;
  } catch {
    return null;
  }
};

const buildInterviewPrompt = (
  keywords: string,
  answers: { question: string; answer: string }[],
): string => {
  const lines = [`【会いたい子】\n${keywords === "" ? "（指定なし。ぜんぶおまかせ）" : keywords}`];
  if (answers.length > 0) {
    lines.push("【これまでの答え】");
    for (const item of answers) lines.push(`問: ${item.question}\n答: ${item.answer}`);
  }
  return lines.join("\n");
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
  const mediaType = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  return mediaType === "application/json"
    ? null
    : json(415, { message: "JSON形式で送信してください。" });
};

type InterviewBody =
  | { ok: true; keywords: string; answers: { question: string; answer: string }[] }
  | { ok: false; response: Response };

const readInterviewBody = async (request: Request): Promise<InterviewBody> => {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return { ok: false, response: json(400, { message: "入力を確認してください。" }) };
  }
  const parsed = interviewBodySchema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, response: json(400, { message: "入力を確認してください。" }) };
  }
  if (parsed.data.answers.length >= INTERVIEW_MAX_QUESTIONS) {
    return {
      ok: false,
      response: json(409, { message: "質問はこれで最後です。ここまででつくってください。" }),
    };
  }
  return { ok: true, keywords: parsed.data.keywords, answers: parsed.data.answers };
};

const fakeQuestion = (answers: { question: string; answer: string }[]): Response =>
  json(200, {
    question:
      answers.length === 0 ? "どんな態度で接してくる子ですか？" : "どんな場面で会いたいですか？",
    choices: ["甘々", "ツンデレ", "そっけない", "強気", "受け身"],
    index: answers.length + 1,
    total: INTERVIEW_MAX_QUESTIONS,
  });

const askModel = async (
  candidates: ReturnType<typeof createModelChain>,
  prompt: string,
): Promise<InterviewQuestion | null> => {
  for (const candidate of candidates) {
    try {
      const result = await candidate.model.invoke(
        [new SystemMessage(INTERVIEW_SYSTEM), new HumanMessage(prompt)],
        { maxTokens: 800 },
      );
      const question = parseInterviewQuestion(contentToText(result.content));
      if (question) return question;
    } catch {
      continue;
    }
  }
  return null;
};

const FAIL_MESSAGE = "次の質問を用意できませんでした。入れた内容は残っています。";

export const handleCharacterInterviewRequest = async (request: Request): Promise<Response> => {
  const rejected = requestError(request);
  if (rejected) return rejected;
  const body = await readInterviewBody(request);
  if (!body.ok) return body.response;
  const minor = rejectMinorInput(
    [body.keywords, ...body.answers.flatMap((item) => [item.question, item.answer])],
    minorGenerationMessage,
  );
  if (minor) return minor;
  const { env } = await getPlatform();

  // テストの固定経路（draft API と同じ守り）。
  if (env.APP_ENV === "test" && env.V2_FAKE_MODEL === "1") return fakeQuestion(body.answers);

  const safeMode = env.DB ? await readSafeMode(env.DB, LOCAL_USER_ID) : false;
  const chatMode = env.DB ? await readChatMode(env.DB, LOCAL_USER_ID) : "standard";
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
      { safeMode, chatMode },
    );
  } catch {
    return json(502, { message: FAIL_MESSAGE });
  }

  const question = await askModel(candidates, buildInterviewPrompt(body.keywords, body.answers));
  if (!question) return json(502, { message: FAIL_MESSAGE });
  return json(200, { ...question, index: body.answers.length + 1, total: INTERVIEW_MAX_QUESTIONS });
};
