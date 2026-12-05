import { z } from "zod";

// POST /api/chat/:id/branch-options — 返事のあとに出す物語の分かれ道（#359）。
const branchOptionsSchema = z.object({
  options: z.array(z.string()),
});

export const fetchBranchOptions = async (
  characterId: string,
  conversationId: string,
  signal?: AbortSignal,
): Promise<string[]> => {
  const res = await fetch(`/api/chat/${encodeURIComponent(characterId)}/branch-options`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ conversationId }),
    signal: signal ?? null,
  });
  if (!res.ok) throw new Error(`分かれ道の取得に失敗しました（${res.status}）`);
  return branchOptionsSchema.parse(await res.json()).options;
};
