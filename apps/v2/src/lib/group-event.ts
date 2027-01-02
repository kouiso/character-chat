// グループの返事は 1 人分ずつ届くので、POST の応答を SSE で受ける。サーバと画面で同じ型を使う。
import { z } from "zod";

export const GROUP_REPLY_COUNT_MAX = 8;

const eventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("user"), turn: z.number() }),
  z.object({ type: z.literal("speaker"), characterId: z.string() }),
  z.object({
    type: z.literal("reply"),
    characterId: z.string(),
    turn: z.number(),
    text: z.string(),
  }),
  z.object({ type: z.literal("failed"), characterId: z.string() }),
  z.object({ type: z.literal("done") }),
]);
export type GroupEvent = z.infer<typeof eventSchema>;

export const encodeGroupEvent = (event: GroupEvent): string => `data: ${JSON.stringify(event)}\n\n`;

const parseGroupEvent = (block: string): GroupEvent | null => {
  const data = block.split("\n").find((line) => line.startsWith("data:"));
  if (!data) return null;
  try {
    const parsed = eventSchema.safeParse(JSON.parse(data.slice(5)));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
};

export const readGroupEvents = async function* (
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<GroupEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    buffer += decoder.decode(value, { stream: true });
    const blocks = buffer.split("\n\n");
    buffer = blocks.pop() ?? "";
    for (const block of blocks) {
      const event = parseGroupEvent(block);
      if (event) yield event;
    }
  }
};
