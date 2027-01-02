// おまかせ生成 API（#362）。POST=キーワードから、つくる画面の入力項目の下書きを返す。
// 何も保存しない。返した下書きは利用者が画面で直してから保存する。
import { HumanMessage, SystemMessage } from "@langchain/core/messages";
import { createModelChain } from "@v2/engine";
import { z } from "zod";

import { CHARACTER_LIMIT } from "../lib/character-limit";
import { CONVERSATION_TEMPLATES, CONVERSATION_TEMPLATE_IDS } from "../lib/conversation-template";

import { createDraftGate } from "./draft-stream-gate";
import { LOCAL_USER_ID } from "./identity";
import {
  assertAdultOnly,
  minorGenerationMessage,
  MINOR_PROMPT_LINE,
  MinorContentError,
  rejectMinorInput,
} from "./minor-guard";
import { getPlatform } from "./platform";
import { readChatMode, readSafeMode } from "./user-settings";

const json = (status: number, body: Record<string, unknown>): Response =>
  Response.json(body, { status });

// 直す・つづきをつくる時に渡す、いまの下書き。こだわってつくるで選んだ内容もここで渡す。
// こだわり欄は 1,000 字まで書けるので、保存の上限より広く受ける。
const baseText = z.string().trim().max(4000).optional();
const baseSchema = z.object({
  name: baseText,
  tagline: baseText,
  tags: z
    .array(z.string().trim().max(CHARACTER_LIMIT.tag))
    .max(CHARACTER_LIMIT.tagCount)
    .optional(),
  lookHair: baseText,
  lookEyes: baseText,
  lookBody: baseText,
  lookOutfit: baseText,
  bio: baseText,
  personality: baseText,
  appearance: baseText,
  speechStyle: baseText,
  prologue: baseText,
  greeting: baseText,
  privateNotes: baseText,
});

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
  // できあがりの「ことばで直す」。
  feedback: z.string().max(500).optional(),
  base: baseSchema.optional(),
  // できた所から読めるように、途中の文を少しずつ返す。
  stream: z.boolean().optional(),
});
type DraftInput = z.infer<typeof bodySchema>;

const optionalText = (max: number) => z.string().trim().max(max).optional();

// 上限は画面と保存の口（character-limit.ts）と同じ。超えた分は切らずに失敗として扱う。
const draftSchema = z.object({
  name: z.string().trim().min(1).max(CHARACTER_LIMIT.name),
  tagline: optionalText(CHARACTER_LIMIT.tagline),
  tags: z
    .array(z.string().trim().min(1).max(CHARACTER_LIMIT.tag))
    .max(CHARACTER_LIMIT.tagCount)
    .optional(),
  lookHair: optionalText(CHARACTER_LIMIT.look),
  lookEyes: optionalText(CHARACTER_LIMIT.look),
  lookBody: optionalText(CHARACTER_LIMIT.look),
  lookOutfit: optionalText(CHARACTER_LIMIT.look),
  bio: z.string().trim().max(CHARACTER_LIMIT.bio),
  personality: z.string().trim().min(1).max(CHARACTER_LIMIT.personality),
  appearance: optionalText(CHARACTER_LIMIT.appearance),
  speechStyle: z.string().trim().min(1).max(CHARACTER_LIMIT.speechStyle),
  // 物語からつくる時の始まり方。キーワードの下書きでは空でもよい。
  prologue: optionalText(CHARACTER_LIMIT.prologue),
  greeting: z.string().trim().min(1).max(CHARACTER_LIMIT.greeting),
  privateNotes: optionalText(CHARACTER_LIMIT.privateNotes),
});
export type GeneratedCharacterDraft = z.infer<typeof draftSchema>;

// 欄の順は画面で読める順。顔の 4 欄を先に書かせると、本文を待たずに顔を描き始められる。
const DRAFT_SYSTEM = [
  "あなたはキャラクター設定を考える作家。渡されたキーワードから、会話相手になるオリジナルのキャラの下書きを作る。",
  "既存の作品・実在の人物の名前や設定は使わない。",
  "次の JSON オブジェクト1つだけを、この欄の順で返す。説明やコードブロックは付けない。",
  `{"name":"名前(${CHARACTER_LIMIT.name}字以内)","tagline":"名前の下の1行(30字以内)","tags":["短い札を2〜4個"],"lookHair":"髪(50字以内)","lookEyes":"目(50字以内)","lookBody":"体つき(50字以内)","lookOutfit":"服装(50字以内)","bio":"紹介(200字以内)","personality":"人格(600字以内)","appearance":"見た目(200字以内)","speechStyle":"口調・話し方(300字以内)","prologue":"始まり方(200字以内。出会いの場面)","greeting":"初回のひとこと(200字以内)","privateNotes":"秘めた面(200字以内)"}`,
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

// 何から作るかの段。いまの下書きがあってキーワードが無い時は足さない
// （「ぜんぶおまかせ」が、言われた所だけ直す指示とぶつかるため）。
const sourceLines = ({ keywords, story, base }: DraftInput): string[] => {
  if (story) {
    return [
      `【物語】\n${story}\nこの物語から、登場するキャラ（いなければ世界に合うキャラ）の下書きを読み取って作る。`,
    ];
  }
  if (keywords !== "") return [`【キーワード】\n${keywords}`];
  return base ? [] : ["【キーワード】\n（指定なし。ぜんぶおまかせで、魅力ある子を自由に決める）"];
};

const buildDraftPrompt = (input: DraftInput): string => {
  const { interview, base, feedback } = input;
  const lines = sourceLines(input);
  if (interview && interview.length > 0) {
    lines.push("【話しながら決めた答え】");
    for (const item of interview) lines.push(`問: ${item.question}\n答: ${item.answer}`);
    lines.push("答えの内容を下書きへ織り込む。");
  }
  if (base && Object.keys(base).length > 0) {
    lines.push(
      `【いまの下書き】\n${JSON.stringify(base)}\nここにある内容は活かし、無い欄を埋める。`,
    );
  }
  if (feedback?.trim()) {
    lines.push(
      `【直してほしい所】\n${feedback.trim()}\nいまの下書きのうち、言われた所だけを直す。`,
    );
  }
  return lines.join("\n");
};

const MAX_TOKENS = 3000;

// 指示の行だけでは保証にならんので、返ってきた文にも同じ確認を掛ける。
const adultDraft = (draft: GeneratedCharacterDraft): boolean => {
  try {
    assertAdultOnly(Object.values(draft).flat());
    return true;
  } catch (error) {
    if (error instanceof MinorContentError) return false;
    throw error;
  }
};

const draftMessages = (input: DraftInput) => [
  new SystemMessage(buildDraftSystem(input.template)),
  new HumanMessage(buildDraftPrompt(input)),
];

// 生成した文の断りには、一致した語を入れない。画面に出るため
const BLOCKED_MESSAGE = "未成年を思わせる表現が含まれていたため生成できません";

const FAILED_MESSAGE = "下書きを作れませんでした。もう一度試してください。";

type Candidates = ReturnType<typeof createModelChain>;

// 先頭が配信終了・空応答・壊れた JSON でも、後続の候補で生成する。全部落ちたら null。
const generateFirstDraft = async (
  candidates: Candidates,
  input: DraftInput,
): Promise<GeneratedCharacterDraft | null> => {
  const messages = draftMessages(input);
  for (const candidate of candidates) {
    try {
      const result = await candidate.model.invoke(messages, { maxTokens: MAX_TOKENS });
      const draft = parseDraft(contentToText(result.content));
      if (draft && adultDraft(draft)) return draft;
    } catch {
      continue;
    }
  }
  return null;
};

type StreamEvent =
  | { type: "delta"; text: string }
  // 次の候補でやり直すので、ここまでの文を捨てる
  | { type: "reset" }
  | { type: "done"; draft: GeneratedCharacterDraft }
  | { type: "error"; message: string };

// 1 行 1 件の JSON で返す。done が来ないまま終わった物は、画面が「途中で止まった」と扱う。
const eventStream = (
  run: (send: (event: StreamEvent) => void, signal: AbortSignal) => Promise<void>,
): Response => {
  const abort = new AbortController();
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: StreamEvent) => {
        if (!abort.signal.aborted) {
          controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
        }
      };
      await run(send, abort.signal);
      if (!abort.signal.aborted) controller.close();
    },
    cancel() {
      abort.abort();
    },
  });
  return new Response(body, {
    headers: { "content-type": "application/x-ndjson", "cache-control": "no-store" },
  });
};

type Send = (event: StreamEvent) => void;

// 候補 1 つ分。"next" は次の候補へ、"stop" はここで終える。
const streamCandidate = async (
  candidate: Candidates[number],
  messages: ReturnType<typeof draftMessages>,
  signal: AbortSignal,
  forward: (part: string) => void,
): Promise<{ draft: GeneratedCharacterDraft } | { error: string } | "next" | "stop"> => {
  const gate = createDraftGate();
  let text = "";
  try {
    const chunks = await candidate.model.stream(messages, { maxTokens: MAX_TOKENS, signal });
    for await (const chunk of chunks) {
      // 画面へ出してよい所まで確かめてから送る
      const part = gate.push(contentToText(chunk.content));
      if (part !== "") forward(part);
    }
    text = gate.finish();
  } catch (error) {
    if (signal.aborted) return "stop";
    return error instanceof MinorContentError ? { error: BLOCKED_MESSAGE } : "next";
  }
  const draft = parseDraft(text);
  return draft && adultDraft(draft) ? { draft } : "next";
};

const streamDraft = (candidates: Candidates, input: DraftInput): Response =>
  eventStream(async (send: Send, signal) => {
    const messages = draftMessages(input);
    let sent = false;
    for (const candidate of candidates) {
      let first = true;
      const forward = (part: string) => {
        if (first && sent) send({ type: "reset" });
        first = false;
        sent = true;
        send({ type: "delta", text: part });
      };
      const outcome = await streamCandidate(candidate, messages, signal, forward);
      if (outcome === "next") continue;
      if (outcome !== "stop") {
        send(
          "draft" in outcome
            ? { type: "done", draft: outcome.draft }
            : { type: "error", message: outcome.error },
        );
      }
      return;
    }
  });

// テストの固定経路の文。画面の確かめで全部の欄が出るように持つ。
const fakeDraft = (keywords: string): GeneratedCharacterDraft => ({
  name: "ミナト",
  tagline: "聞き役の店番",
  tags: ["おだやか", "聞き上手"],
  lookHair: "黒の短い髪",
  lookEyes: "やさしい目",
  lookBody: "すらりとした",
  lookOutfit: "生成りのシャツ",
  bio: `${keywords}が好きな、穏やかな聞き役。`,
  personality: "落ち着いていて、相手の話を最後まで聞く。",
  appearance: "黒の短い髪に、生成りのシャツ。",
  speechStyle: "やわらかい敬語で、短めに話す。",
  prologue: "雨上がりの夕方、店先で声をかけられた。",
  greeting: "来てくれてうれしいです。今日はどんな話をしましょうか。",
  privateNotes: "本当は自分の話も聞いてほしい。",
});

const fakeResponse = (input: DraftInput): Response => {
  const draft = fakeDraft(input.keywords);
  if (!input.stream) return json(200, { draft });
  return eventStream(async (send) => {
    const text = JSON.stringify(draft);
    for (let at = 0; at < text.length; at += 40) {
      send({ type: "delta", text: text.slice(at, at + 40) });
    }
    send({ type: "done", draft });
  });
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

const BODY_MAX_BYTES = 48 * 1024;

type LimitedJson = { ok: true; value: unknown } | { ok: false; tooLarge: boolean };

// 受けるのは上限つきの文だけなので、本文は小さい。読む途中で byte を数えて、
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

// 利用者から来る文は全部、18 歳未満の確認に掛ける
const inputTexts = ({ keywords, story, feedback, base, interview }: DraftInput) => [
  keywords,
  story,
  feedback,
  ...Object.values(base ?? {}).flat(),
  ...(interview ?? []).flatMap((item) => [item.question, item.answer]),
];

type KeywordsBody = { ok: true; input: DraftInput } | { ok: false; response: Response };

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
    const minor = rejectMinorInput(inputTexts(parsed.data), minorGenerationMessage);
    if (minor) return { ok: false, response: minor };
    return { ok: true, input: parsed.data };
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

type Env = Awaited<ReturnType<typeof getPlatform>>["env"];

const usesFakeModel = (env: Env): boolean => env.APP_ENV === "test" && env.V2_FAKE_MODEL === "1";

const draftCandidates = async (env: Env): Promise<Candidates | null> => {
  const safeMode = env.DB ? await readSafeMode(env.DB, LOCAL_USER_ID) : false;
  const chatMode = env.DB ? await readChatMode(env.DB, LOCAL_USER_ID) : "standard";
  try {
    // 鍵なしの throw もここで拾い、利用者には 502 として返す。
    return createModelChain(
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
    return null;
  }
};

const wholeDraft = async (candidates: Candidates, input: DraftInput): Promise<Response> => {
  const draft = await generateFirstDraft(candidates, input);
  return draft ? json(200, { draft }) : json(502, { message: FAILED_MESSAGE });
};

export const handleCharacterDraftRequest = async (request: Request): Promise<Response> => {
  const rejected = requestError(request);
  if (rejected) return rejected;
  const body = await readKeywordsBody(request);
  if (!body.ok) return body.response;
  const { input } = body;
  const { env } = await getPlatform();

  // テストの固定経路。実モデルを呼ばんよう V2_FAKE_MODEL と同じ条件で固定の下書きを返す。
  if (usesFakeModel(env)) return fakeResponse(input);

  const candidates = await draftCandidates(env);
  if (!candidates) return json(502, { message: FAILED_MESSAGE });
  return input.stream ? streamDraft(candidates, input) : wholeDraft(candidates, input);
};
