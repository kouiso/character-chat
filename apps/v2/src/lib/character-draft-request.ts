import { z } from "zod";

import type { ConversationTemplateId } from "./conversation-template";

// POST /api/characters/draft — キーワードからの下書き（#362）。何も保存しない。
const draftFields = z.object({
  name: z.string(),
  tagline: z.string().optional(),
  tags: z.array(z.string()).optional(),
  lookHair: z.string().optional(),
  lookEyes: z.string().optional(),
  lookBody: z.string().optional(),
  lookOutfit: z.string().optional(),
  bio: z.string(),
  personality: z.string(),
  appearance: z.string().optional(),
  speechStyle: z.string(),
  prologue: z.string().optional(),
  greeting: z.string(),
  privateNotes: z.string().optional(),
});
export type CharacterDraftFields = z.infer<typeof draftFields>;
const responseSchema = z.object({ draft: draftFields });
const messageSchema = z.object({ message: z.string() });

export type CharacterDraftResult =
  | { ok: true; draft: CharacterDraftFields }
  | { ok: false; message: string };

const FALLBACK = "下書きを作れませんでした。キーワードはそのままです。もう一度試してください。";

type DraftOptions = {
  template?: ConversationTemplateId;
  interview?: { question: string; answer: string }[];
  story?: string;
};

const buildPayload = (keywords: string, options: DraftOptions): Record<string, unknown> => {
  const payload: Record<string, unknown> = { keywords };
  if (options.template) payload.template = options.template;
  if (options.interview && options.interview.length > 0) payload.interview = options.interview;
  if (options.story && options.story.trim() !== "") payload.story = options.story;
  return payload;
};

export const requestCharacterDraft = async (
  keywords: string,
  signal?: AbortSignal,
  template?: ConversationTemplateId,
  interview?: { question: string; answer: string }[],
  story?: string,
): Promise<CharacterDraftResult> => {
  try {
    const res = await fetch("/api/characters/draft", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(buildPayload(keywords, { template, interview, story })),
      signal: signal ?? null,
    });
    const body: unknown = await res.json().catch(() => null);
    if (!res.ok) {
      // 400 は入力の言い直しで直るので、サーバの文言をそのまま見せる。
      const message = messageSchema.safeParse(body);
      return {
        ok: false,
        message: res.status === 400 && message.success ? message.data.message : FALLBACK,
      };
    }
    const parsed = responseSchema.safeParse(body);
    return parsed.success
      ? { ok: true, draft: parsed.data.draft }
      : { ok: false, message: FALLBACK };
  } catch {
    return { ok: false, message: FALLBACK };
  }
};

// できあがりの画面が送る中身。直す・つづきをつくる時は、いまの下書きを base に入れる。
export type CharacterDraftInput = {
  keywords: string;
  template?: ConversationTemplateId;
  base?: Partial<CharacterDraftFields>;
  feedback?: string;
};

// 途中の JSON から読める所。done は閉じ引用符まで届いた欄。
export type PartialDraft = {
  fields: Partial<CharacterDraftFields>;
  done: ReadonlySet<string>;
};

const TEXT_KEYS = [
  "name",
  "tagline",
  "lookHair",
  "lookEyes",
  "lookBody",
  "lookOutfit",
  "bio",
  "personality",
  "appearance",
  "speechStyle",
  "prologue",
  "greeting",
  "privateNotes",
] as const;

const unquote = (raw: string): string => {
  // 切れ目に残った書きかけのエスケープは捨てる
  const whole = raw.replace(/\\(u[0-9a-fA-F]{0,3})?$/, "");
  try {
    const value: unknown = JSON.parse(`"${whole.replaceAll("\n", "\\n")}"`);
    return typeof value === "string" ? value : "";
  } catch {
    return "";
  }
};

export const parsePartialDraft = (text: string): PartialDraft => {
  const fields: Partial<CharacterDraftFields> = {};
  const done = new Set<string>();
  for (const key of TEXT_KEYS) {
    const match = new RegExp(`"${key}"\\s*:\\s*"((?:[^"\\\\]|\\\\[^])*\\\\?)("?)`).exec(text);
    if (!match) continue;
    fields[key] = unquote(match[1] ?? "");
    if (match[2] === '"') done.add(key);
  }
  const tags = /"tags"\s*:\s*\[([^\]]*)\]/.exec(text);
  if (tags) {
    fields.tags = [...(tags[1] ?? "").matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((tag) =>
      unquote(tag[1] ?? ""),
    );
    done.add("tags");
  }
  return { fields, done };
};

const eventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("delta"), text: z.string() }),
  z.object({ type: z.literal("reset") }),
  z.object({ type: z.literal("done"), draft: draftFields }),
  z.object({ type: z.literal("error"), message: z.string() }),
]);

export type CharacterDraftStreamResult =
  | { kind: "done"; draft: CharacterDraftFields }
  | { kind: "failed"; message?: string }
  | { kind: "offline" }
  | { kind: "interrupted"; partial: PartialDraft };

const postDraft = (body: unknown, signal: AbortSignal): Promise<Response> =>
  fetch("/api/characters/draft", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });

const refusal = async (response: Response): Promise<CharacterDraftStreamResult> => {
  const reason = messageSchema.safeParse(await response.json().catch(() => null));
  // 入力の直しで通る断りだけ、サーバの文を見せる
  const fixable = response.status === 400 || response.status === 422;
  return { kind: "failed", message: fixable && reason.success ? reason.data.message : undefined };
};

// 1 行ずつ読んで onLine へ渡す。onLine が値を返したら、そこで終わる。
const readLines = async <T>(
  body: ReadableStream<Uint8Array>,
  onLine: (line: string) => T | null,
): Promise<T | null> => {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return null;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines.filter(Boolean)) {
      const result = onLine(line);
      if (result !== null) return result;
    }
  }
};

export const streamCharacterDraft = async (
  input: CharacterDraftInput,
  signal: AbortSignal,
  // rewritten は、ここまでの文を捨てて書き直す時
  onPartial: (partial: PartialDraft, rewritten: boolean) => void,
): Promise<CharacterDraftStreamResult> => {
  const response = await postDraft({ ...input, stream: true }, signal).catch(() => null);
  if (!response) return { kind: "offline" };
  if (!response.ok || !response.body) return refusal(response);
  let text = "";
  const read = (line: string): CharacterDraftStreamResult | null => {
    const event = eventSchema.safeParse(JSON.parse(line));
    if (!event.success) return null;
    if (event.data.type === "done") return { kind: "done", draft: event.data.draft };
    if (event.data.type === "error") return { kind: "failed", message: event.data.message };
    text = event.data.type === "reset" ? "" : text + event.data.text;
    onPartial(parsePartialDraft(text), event.data.type === "reset");
    return null;
  };
  // 読みの失敗は、届いた所までを下で返す
  const result = await readLines(response.body, read).catch(() => null);
  if (result) return result;
  return text === ""
    ? { kind: "failed" }
    : { kind: "interrupted", partial: parsePartialDraft(text) };
};

/** 断られた理由を画面に出してよい失敗。 */
export class ShownError extends Error {
  override readonly name = "ShownError";
}

/** 直し・やり直し用。結果を一度に受け取る。 */
export const requestRevisedDraft = async (
  input: CharacterDraftInput,
  signal: AbortSignal,
): Promise<CharacterDraftFields> => {
  const response = await postDraft(input, signal);
  if (!response.ok) {
    const { kind, ...refused } = await refusal(response);
    const reason = "message" in refused ? refused.message : undefined;
    throw reason ? new ShownError(reason) : new Error(`draft ${response.status} ${kind}`);
  }
  return responseSchema.parse(await response.json()).draft;
};
