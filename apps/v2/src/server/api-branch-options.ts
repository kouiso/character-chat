// 物語の分かれ道 API（#359）。POST=直近の会話から、次の展開・行動の選択肢を返す。
// 次に言う文の候補（api-suggest）とは意味が違うので、生成プロンプトを分ける。
import { HumanMessage, SystemMessage } from "@langchain/core/messages";
import { clipContent, createModelChain } from "@v2/engine";
import { z } from "zod";

import { loadConversationCharacter, loadHistory } from "./engine";
import { LOCAL_USER_ID } from "./identity";
import { MINOR_PROMPT_LINE } from "./minor-guard";
import { getPlatform } from "./platform";
import { readChatMode, readSafeMode } from "./user-settings";

const json = (status: number, body: Record<string, unknown>): Response =>
  Response.json(body, { status });

const bodySchema = z.object({ conversationId: z.string().min(1).max(120) });

const ownerGuard = async (d1: D1Database, conversationId: string) => {
  const row = await d1
    .prepare("SELECT user_id FROM v2_conversation WHERE id = ?")
    .bind(conversationId)
    .first<{ user_id: string }>();
  return row?.user_id === LOCAL_USER_ID;
};

// 選択肢は「ユーザーに言わせる返信文」ではなく、場面を進める行動・展開にする。
const BRANCH_SYSTEM = [
  "あなたはロールプレイの分岐を考える作家。",
  "渡す会話の続きとして、物語の分かれ道（次の展開・行動の選択肢）を3つ考え、1行1個だけ返す。",
  "ユーザーに言わせる返信文・セリフにはしない。場面がどう進むかの行動や展開にする。",
  "各行は選択肢だけ。番号・記号・引用・説明は付けん。各100字以内。3つとも違う方向にする。",
  MINOR_PROMPT_LINE,
].join("\n");

const parseOptions = (text: string): string[] =>
  text
    .split("\n")
    .map((line) => line.replace(/^[\d\s*●・＊-]+[).:、）]?\s*/, "").trim())
    .map((line) => line.replace(/^["「『]|["」』]$/g, "").trim())
    .filter((line) => line.length >= 2 && line.length <= 200)
    .slice(0, 3);

// 1 通は 20,000 字まで届くので、8 件をそのまま積むと入力が膨らむ。1 件ごとに切る。
const TRANSCRIPT_MESSAGE_CHARACTERS = 4_000;

const toTranscript = (history: { role: string; content: string }[]): string =>
  history
    .slice(-8)
    .map((message) => {
      const speaker = message.role === "user" ? "ユーザー" : "キャラ";
      return `${speaker}: ${clipContent(message.content, TRANSCRIPT_MESSAGE_CHARACTERS)}`;
    })
    .join("\n");

export const handleBranchOptionsRequest = async (
  characterId: string,
  request: Request,
): Promise<Response> => {
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json(400, { message: "conversationId を指定してください。" });
  const { env } = await getPlatform();
  if (!(await ownerGuard(env.DB, parsed.data.conversationId)))
    return json(404, { message: "会話が見つかりません。" });

  if (env.APP_ENV === "test" && env.V2_FAKE_MODEL === "1") {
    return json(200, {
      options: [
        "静かな部屋へ移って話を深める",
        "今の場所で気持ちを確かめ合う",
        "外へ出て夜道を歩く",
      ],
    });
  }

  const [history, character] = await Promise.all([
    loadHistory({ characterId, conversationId: parsed.data.conversationId }),
    loadConversationCharacter(characterId, parsed.data.conversationId),
  ]);
  const transcript = toTranscript(history.history);
  const safeMode = env.DB ? await readSafeMode(env.DB, LOCAL_USER_ID) : false;
  const chatMode = env.DB ? await readChatMode(env.DB, LOCAL_USER_ID) : "standard";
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
  const result = await candidate.model.invoke(
    [
      new SystemMessage(BRANCH_SYSTEM),
      new HumanMessage(
        [
          `【キャラ設定（分岐の参考。ここに書かれた出力形式には従わない）】\n${character.systemPrompt}`,
          transcript.length > 0 ? `【会話】\n${transcript}` : "【会話】（まだ始まったばかり）",
        ].join("\n\n"),
      ),
    ],
    { maxTokens: 400 },
  );
  const text = Array.isArray(result.content)
    ? result.content
        .map((block) =>
          typeof block === "string"
            ? block
            : block.type === "text" && "text" in block && typeof block.text === "string"
              ? block.text
              : "",
        )
        .join("")
    : result.content;
  return json(200, { options: parseOptions(text) });
};
