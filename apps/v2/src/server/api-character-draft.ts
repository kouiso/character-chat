// おまかせ生成 API（#362）。POST=キーワードから、つくる画面の入力項目の下書きを返す。
// 何も保存しない。返した下書きは利用者が画面で直してから保存する。
import { HumanMessage, SystemMessage } from "@langchain/core/messages";
import { createModelChain } from "@v2/engine";
import { z } from "zod";

import { LOCAL_USER_ID } from "./identity";
import { getPlatform } from "./platform";
import { readChatMode, readSafeMode } from "./user-settings";

const json = (status: number, body: Record<string, unknown>): Response =>
  Response.json(body, { status });

const bodySchema = z.object({ keywords: z.string().trim().min(1).max(200) });

// 上限は character-form.tsx の FIELDS と同じ。超えた分は切らずに失敗として扱う。
const draftSchema = z.object({
  name: z.string().trim().min(1).max(80),
  bio: z.string().trim().max(500),
  personality: z.string().trim().min(1).max(2000),
  speechStyle: z.string().trim().min(1).max(1000),
  greeting: z.string().trim().min(1).max(2000),
});
export type GeneratedCharacterDraft = z.infer<typeof draftSchema>;

const DRAFT_SYSTEM = [
  "あなたはキャラクター設定を考える作家。渡されたキーワードから、会話相手になるオリジナルのキャラの下書きを作る。",
  "既存の作品・実在の人物の名前や設定は使わない。",
  "次の JSON オブジェクト1つだけを返す。説明やコードブロックは付けない。",
  '{"name":"名前(80字以内)","bio":"紹介(200字以内)","personality":"人格(600字以内)","speechStyle":"口調・話し方(300字以内)","greeting":"初回のひとこと(200字以内)"}',
].join("\n");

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

export const handleCharacterDraftRequest = async (request: Request): Promise<Response> => {
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return json(400, { message: "キーワードを1〜200字で入力してください。" });
  }
  const { env } = await getPlatform();

  // テストの固定経路。実モデルを呼ばんよう V2_FAKE_MODEL と同じ条件で固定の下書きを返す。
  if (env.APP_ENV === "test" && env.V2_FAKE_MODEL === "1") {
    return json(200, {
      draft: {
        name: "ミナト",
        bio: `${parsed.data.keywords}が好きな、穏やかな聞き役。`,
        personality: "落ち着いていて、相手の話を最後まで聞く。",
        speechStyle: "やわらかい敬語で、短めに話す。",
        greeting: "来てくれてうれしいです。今日はどんな話をしましょうか。",
      },
    });
  }

  const safeMode = env.DB ? await readSafeMode(env.DB, LOCAL_USER_ID) : false;
  const chatMode = env.DB ? await readChatMode(env.DB, LOCAL_USER_ID) : "standard";
  let text: string;
  try {
    // 鍵なしの throw と空の候補もここで拾い、利用者には 502 として返す。
    const [candidate] = createModelChain(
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
    if (!candidate) throw new Error("model chain is empty");
    const result = await candidate.model.invoke(
      [
        new SystemMessage(DRAFT_SYSTEM),
        new HumanMessage(`【キーワード】\n${parsed.data.keywords}`),
      ],
      { maxTokens: 1500 },
    );
    text = contentToText(result.content);
  } catch {
    return json(502, { message: "下書きを作れませんでした。もう一度試してください。" });
  }
  const draft = parseDraft(text);
  if (!draft)
    return json(502, { message: "下書きを読み取れませんでした。もう一度試してください。" });
  return json(200, { draft });
};
