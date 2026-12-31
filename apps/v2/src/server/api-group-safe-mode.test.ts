// @vitest-environment node
import { addGroupMember, createGroup } from "@v2/db";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { openLocalD1, type LocalD1 } from "../../../../packages/db/src/test/local-d1";

const mocks = vi.hoisted(() => ({
  createOpenRouterModel: vi.fn(),
  runGroupTurn: vi.fn(),
  env: {} as Record<string, unknown>,
}));

vi.mock("cloudflare:workers", () => ({ waitUntil: () => undefined }));
vi.mock("./platform", () => ({ getPlatform: async () => ({ env: mocks.env }) }));
vi.mock("@v2/engine", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createOpenRouterModel: mocks.createOpenRouterModel,
}));
// 居る子が 1 人も居ない場は返事のモデルを作らないので、2 人が居る事にする
vi.mock("./character-data.server", () => ({
  readCharacter: async (id: string) => ({ ok: { name: id, systemPrompt: "" } }),
}));
vi.mock("./group-turn", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  runGroupTurn: mocks.runGroupTurn,
}));

const { setSafeMode } = await import("./user-settings");
const { handleGroupMessages } = await import("./api-group");

describe("場のセーフモード", () => {
  let local: LocalD1;

  beforeEach(async () => {
    local = await openLocalD1();
    vi.clearAllMocks();
    mocks.env = { DB: local.d1, OPENROUTER_API_KEY: "test-key" };
    mocks.createOpenRouterModel.mockReturnValue({});
    mocks.runGroupTurn.mockResolvedValue(null);
  });

  afterEach(async () => {
    await local.dispose();
  });

  it("返事のモデルへ利用者のセーフモードを渡す", async () => {
    const groupId = await createGroup(local.db, {
      userId: "local",
      title: "二人の場",
      promptVersion: "test",
      now: 1,
    });
    for (const [position, characterId] of ["char-a", "char-b"].entries()) {
      await addGroupMember(local.db, { groupId, characterId, position, now: 1 });
    }
    await setSafeMode(local.d1, "local", true, Date.now());

    const response = await handleGroupMessages(
      new Request("https://example.com/api/groups/group/messages", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ content: "こんばんは" }),
      }),
      groupId,
    );

    expect(response.status).toBe(200);
    expect(mocks.createOpenRouterModel).toHaveBeenCalledOnce();
    expect(mocks.createOpenRouterModel.mock.calls[0]?.[1]).toEqual({ safeMode: true });
  });
});
