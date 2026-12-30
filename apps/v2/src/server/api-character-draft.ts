// おまかせ生成 API（#362）。POST=キーワードから、つくる画面の入力項目の下書きを返す。
// 何も保存しない。返した下書きは利用者が画面で直してから保存する。
import { HumanMessage, SystemMessage } from "@langchain/core/messages";
import { createModelChain } from "@v2/engine";
import { z } from "zod";

import { CONVERSATION_TEMPLATES, CONVERSATION_TEMPLATE_IDS } from "../lib/conversation-template";

import { LOCAL_USER_ID } from "./identity";
import { minorGenerationMessage, MINOR_PROMPT_LINE, rejectMinorInput } from "./minor-guard";
import { getPlatform } from "./platform";
import { readChatMode, readSafeMode } from "./user-settings";

const json = (status: number, body: Record<string, unknown>): Response =>
  Response.json(body, { status });

const bodySchema = z.object({
  keywords: z.string().trim().max(500),
  template: z.enum(CONVERSATION_TEMPLATE_IDS).optional(),
  // 話しながら決めるの答え。ある時はキーワードと一緒に下書きへ織り込む。
  interview: z
    .array(
      z.object({
        question: z.string().trim().min(1).max(500),
        answer: z.string().trim().min(1).max(500),
      }),
    )
    .max(2)
    .optional(),
  // 物語からつくる。板の上限 1,000 字（rc:618 details）。
  story: z.string().trim().min(1).max(1000).optional(),
});

// 上限は character-form.tsx の FIELDS と同じ。超えた分は切らずに失敗として扱う。
const draftSchema = z.object({
  name: z.string().trim().min(1).max(80),
  bio: z.string().trim().max(500),
  personality: z.string().trim().min(1).max(2000),
  speechStyle: z.string().trim().min(1).max(1000),
  greeting: z.string().trim().min(1).max(2000),
  // 物語からつくる時の始まり方。キーワードの下書きでは空でもよい。
  prologue: z.string().trim().max(2000).optional(),
});
export type GeneratedCharacterDraft = z.infer<typeof draftSchema>;

const DRAFT_SYSTEM = [
  "あなたはキャラクター設定を考える作家。渡されたキーワードから、会話相手になるオリジナルのキャラの下書きを作る。",
  "既存の作品・実在の人物の名前や設定は使わない。",
  "次の JSON オブジェクト1つだけを返す。説明やコードブロックは付けない。",
  '{"name":"名前(80字以内)","bio":"紹介(200字以内)","personality":"人格(600字以内)","speechStyle":"口調・話し方(300字以内)","greeting":"初回のひとこと(200字以内)","prologue":"始まり方(200字以内。出会いの場面)"}',
  MINOR_PROMPT_LINE,
].join("\n");

// 型を選んだ時だけ、方向と口調の既定値を足す。キーワードが口調を決めていればそちらを優先させる。
const buildDraftSystem = (templateId: string | undefined): string => {
  const template = CONVERSATION_TEMPLATES.find((candidate) => candidate.id === templateId);
  if (!template) return DRAFT_SYSTEM;
  return [
    DRAFT_SYSTEM,
    `会話の型: ${template.label}。${template.direction}`,
    `口調の既定値: ${template.defaultTone}キーワードに口調の指定があれば、そちらを優先する。`,
  ].join("\n");
};

// モデル出力は JSON だけとは限らんので、最初の { から最後の } までを取り出して読む。
export const parseDraft = (text: string): GeneratedCharacterDraft | null => {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const result = draftSchema.safeParse(JSON.parse(text.slice(start, end + 1)));
    return result.success ? result.data : null;
  } catch {
    return null;
  }
};

// 応答の content は文字列か、ブロックの配列。配列は text ブロックだけを連結する。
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

// 先頭が配信終了・空応答・壊れた JSON でも、後続の候補で生成する。全部落ちたら null。
const buildDraftPrompt = (
  keywords: string,
  interview: { question: string; answer: string }[] | undefined,
  story?: string,
): string => {
  const lines: string[] = [];
  if (story) {
    lines.push(
      `【物語】\n${story}\nこの物語から、登場するキャラ（いなければ世界に合うキャラ）の下書きを読み取って作る。`,
    );
  } else {
    lines.push(
      keywords === ""
        ? "【キーワード】\n（指定なし。ぜんぶおまかせで、魅力ある子を自由に決める）"
        : `【キーワード】\n${keywords}`,
    );
  }
  if (!interview || interview.length === 0) return lines.join("\n");
  lines.push("【話しながら決めた答え】");
  for (const item of interview) lines.push(`問: ${item.question}\n答: ${item.answer}`);
  lines.push("答えの内容を下書きへ織り込む。");
  return lines.join("\n");
};

const generateFirstDraft = async (
  candidates: ReturnType<typeof createModelChain>,
  keywords: string,
  templateId: string | undefined,
  interview?: { question: string; answer: string }[],
  story?: string,
): Promise<GeneratedCharacterDraft | null> => {
  const system = buildDraftSystem(templateId);
  for (const candidate of candidates) {
    try {
      const result = await candidate.model.invoke(
        [new SystemMessage(system), new HumanMessage(buildDraftPrompt(keywords, interview, story))],
        { maxTokens: 1500 },
      );
      const draft = parseDraft(contentToText(result.content));
      if (draft) return draft;
    } catch {
      continue;
    }
  }
  return null;
};

// 費用のかかる POST なので、別サイトからの起動と JSON 以外の本文を弾く（api-characters.ts と同じ守り）。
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

const BODY_MAX_BYTES = 8 * 1024;

type LimitedJson = { ok: true; value: unknown } | { ok: false; tooLarge: boolean };

// 500字までのキーワードだけを受ける口なので、本文は小さい。読む途中で byte を数えて、
// 大きな本文を最後までメモリへ広げんように止める。
const readJsonBodyLimited = async (request: Request, maxBytes: number): Promise<LimitedJson> => {
  if (!request.body) {
    try {
      return { ok: true, value: JSON.parse(await request.text()) };
    } catch {
      return { ok: false, tooLarge: false };
    }
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return { ok: false, tooLarge: true };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, tooLarge: false };
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return { ok: true, value: JSON.parse(new TextDecoder().decode(bytes)) };
  } catch {
    return { ok: false, tooLarge: false };
  }
};

type KeywordsBody =
  | {
      ok: true;
      keywords: string;
      template: string | undefined;
      interview: { question: string; answer: string }[] | undefined;
      story: string | undefined;
    }
  | { ok: false; response: Response };

const readKeywordsBody = async (request: Request): Promise<KeywordsBody> => {
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (Number.isFinite(declared) && declared > BODY_MAX_BYTES) {
    return { ok: false, response: json(413, { message: "本文が大きすぎます。" }) };
  }
  const body = await readJsonBodyLimited(request, BODY_MAX_BYTES);
  if (!body.ok) {
    return {
      ok: false,
      response: body.tooLarge
        ? json(413, { message: "本文が大きすぎます。" })
        : json(400, { message: "キーワードは500字までで入力してください。" }),
    };
  }
  const parsed = bodySchema.safeParse(body.value);
  if (parsed.success) {
    const minor = rejectMinorInput(
      [
        parsed.data.keywords,
        parsed.data.story,
        ...(parsed.data.interview ?? []).flatMap((item) => [item.question, item.answer]),
      ],
      minorGenerationMessage,
    );
    if (minor) return { ok: false, response: minor };
    return {
      ok: true,
      keywords: parsed.data.keywords,
      template: parsed.data.template,
      interview: parsed.data.interview,
      story: parsed.data.story,
    };
  }
  // 古い画面が知らない型を送った時に、キーワードの直しと誤解されないよう文言を分ける。
  const templateOnly = parsed.error.issues.every((issue) => issue.path[0] === "template");
  return {
    ok: false,
    response: json(400, {
      message: templateOnly
        ? "会話の型を確認してください。画面を読み込み直してください。"
        : "キーワードは500字までで入力してください。",
    }),
  };
};

export const handleCharacterDraftRequest = async (request: Request): Promise<Response> => {
  const rejected = requestError(request);
  if (rejected) return rejected;
  const body = await readKeywordsBody(request);
  if (!body.ok) return body.response;
  const { env } = await getPlatform();

  // テストの固定経路。実モデルを呼ばんよう V2_FAKE_MODEL と同じ条件で固定の下書きを返す。
  if (env.APP_ENV === "test" && env.V2_FAKE_MODEL === "1") {
    return json(200, {
      draft: {
        name: "ミナト",
        bio: `${body.keywords}が好きな、穏やかな聞き役。`,
        personality: "落ち着いていて、相手の話を最後まで聞く。",
        speechStyle: "やわらかい敬語で、短めに話す。",
        greeting: "来てくれてうれしいです。今日はどんな話をしましょうか。",
      },
    });
  }

  const safeMode = env.DB ? await readSafeMode(env.DB, LOCAL_USER_ID) : false;
  const chatMode = env.DB ? await readChatMode(env.DB, LOCAL_USER_ID) : "standard";
  let candidates: ReturnType<typeof createModelChain>;
  try {
    // 鍵なしの throw もここで拾い、利用者には 502 として返す。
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
    return json(502, { message: "下書きを作れませんでした。もう一度試してください。" });
  }
  const draft = await generateFirstDraft(
    candidates,
    body.keywords,
    body.template,
    body.interview,
    body.story,
  );
  if (!draft) {
    return json(502, { message: "下書きを作れませんでした。もう一度試してください。" });
  }
  return json(200, { draft });
};
