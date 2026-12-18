import { z } from "zod";

import type { ConversationTemplateId } from "./conversation-template";

// POST /api/characters/draft — キーワードからの下書き（#362）。何も保存しない。
const responseSchema = z.object({
  draft: z.object({
    name: z.string(),
    bio: z.string(),
    personality: z.string(),
    speechStyle: z.string(),
    greeting: z.string(),
    prologue: z.string().optional(),
  }),
});
const messageSchema = z.object({ message: z.string() });

export type CharacterDraftResult =
  | { ok: true; draft: z.infer<typeof responseSchema>["draft"] }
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
