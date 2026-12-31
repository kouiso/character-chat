// @vitest-environment node
// 話しかけの設定の読み出しに、次の予定を足して返すことを見る。
import { describe, expect, it, vi } from "vitest";

const replies = vi.hoisted((): { byPath: Record<string, unknown> } => ({ byPath: {} }));

vi.mock("./platform", () => ({
  getPlatform: vi.fn(async () => ({
    env: {
      PROACTIVE_SCHEDULERS: {
        getByName: () => ({
          fetch: async (request: Request) =>
            Response.json(replies.byPath[new URL(request.url).pathname]),
        }),
      },
    },
  })),
}));

const { handleProactiveSettings } = await import("./api-proactive");

const read = async () =>
  (await handleProactiveSettings("a", new Request("http://x/"))).json<unknown>();

describe("話しかけの設定の読み出し", () => {
  it("その子の放置時間の予定だけを次の予定にする", async () => {
    replies.byPath = {
      "/settings": { settings: null },
      "/schedule": {
        schedule: [
          { characterId: "b", trigger: "idle", dueAt: 1, alarmId: "1" },
          { characterId: "a", trigger: "recall", dueAt: 2, alarmId: "2" },
          { characterId: "a", trigger: "idle", dueAt: 3, alarmId: "3" },
        ],
      },
    };
    expect(await read()).toEqual({ settings: null, nextAt: 3 });
  });

  it("予定が無ければ null", async () => {
    replies.byPath = { "/settings": { settings: null }, "/schedule": { schedule: [] } };
    expect(await read()).toEqual({ settings: null, nextAt: null });
  });
});
