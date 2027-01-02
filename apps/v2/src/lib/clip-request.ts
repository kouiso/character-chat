// クリップの API 呼び出し。応答は形を確かめてから画面へ渡す。
import { z } from "zod";

export class ClipRequestError extends Error {
  readonly status: number;
  readonly code: string | undefined;
  readonly clipId: string | undefined;

  constructor(status: number, code?: string, clipId?: string) {
    super(`clip request failed: ${status}`);
    this.status = status;
    this.code = code;
    this.clipId = clipId;
  }
}

const bodySchema = z.object({
  clipId: z.string().optional(),
  status: z.string().optional(),
  videoUrl: z.string().optional(),
  code: z.string().optional(),
});

const request = async (url: string, init?: RequestInit) => {
  const response = await fetch(url, init);
  const parsed = bodySchema.safeParse(await response.json().catch(() => null));
  const body = parsed.success ? parsed.data : {};
  if (!response.ok) throw new ClipRequestError(response.status, body.code, body.clipId);
  return body;
};

const clipUrl = (clipId: string) => `/api/clips/${encodeURIComponent(clipId)}`;

export const startClip = async (input: {
  characterId: string;
  imageGenerationId: string;
  instruction?: string;
}): Promise<string> => {
  const body = await request("/api/clips", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!body.clipId) throw new ClipRequestError(502);
  return body.clipId;
};

export const pollClip = (clipId: string) => request(clipUrl(clipId));

export const postClipAction = (clipId: string, action: "cancel" | "dismiss" | "retry") =>
  request(`${clipUrl(clipId)}/${action}`, { method: "POST" });

export const deleteClipRequest = async (clipId: string): Promise<void> => {
  try {
    await request(clipUrl(clipId), { method: "DELETE" });
  } catch (error) {
    // 前の回で消せていて返事だけ落ちた時は、消えたものとして扱う
    if (!(error instanceof ClipRequestError && error.status === 404)) throw error;
  }
};
