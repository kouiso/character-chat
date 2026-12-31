// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

// RIT-203: 発話候補 API。所有者確認・入力検証・fake 経路・モデル呼出しを見る。
const mocks = vi.hoisted(() => ({
  ownerRow: { value: { user_id: "local" } as { user_id: string } | null },
  loadHistory: vi.fn(),
  invoke: vi.fn(),
  env: {
    APP_ENV: "test",
    V2_FAKE_MODEL: "1",
    OPENROUTER_API_KEY: "test-key",
  } as Record<string, unknown>,
}));

vi.mock("./platform", () => ({
  getPlatform: vi.fn(async () => ({
    env: {
      ...mocks.env,
      DB: {
        prepare: () => ({ bind: () => ({ first: async () => mocks.ownerRow.value }) }),
      },
    },
  })),
}));

vi.mock("./engine", () => ({ loadHistory: mocks.loadHistory }));

vi.mock("@v2/engine", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createModelChain: vi.fn(() => [{ name: "m", model: { invoke: mocks.invoke } }]),
}));

const { handleSuggestRequest } = await import("./api-suggest");

const post = (body: unknown) =>
  new Request("https://example.com/api/chat/char/suggest", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.ownerRow.value = { user_id: "local" };
  mocks.env.V2_FAKE_MODEL = "1";
  mocks.loadHistory.mockResolvedValue({
    conversationId: "conv",
    turn: 2,
    history: [
      { role: "user", content: "こんばんは" },
      { role: "assistant", content: "…来てくれたんだ" },
    ],
  });
});

describe("POST /api/chat/:id/suggest", () => {
  it("conversationId が欠けると 400", async () => {
    const response = await handleSuggestRequest("char", post({}));
    expect(response.status).toBe(400);
  });

  it("他人の会話は 404（ownerGuard が外す）", async () => {
    mocks.ownerRow.value = { user_id: "someone-else" };
    const response = await handleSuggestRequest("char", post({ conversationId: "conv" }));
    expect(response.status).toBe(404);
  });

  it("fake 経路は固定候補を3つ返し、モデルも履歴も触らん", async () => {
    const response = await handleSuggestRequest("char", post({ conversationId: "conv" }));
    expect(response.status).toBe(200);
    const body: { suggestions: string[] } = await response.json();
    expect(body.suggestions).toHaveLength(3);
    expect(mocks.loadHistory).not.toHaveBeenCalled();
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it("実経路は履歴をモデルへ渡し、行を候補へ掃除して返す", async () => {
    mocks.env.V2_FAKE_MODEL = "0";
    mocks.invoke.mockResolvedValue({
      content: "1. もっと近くに来て\n- 「その続きを聞かせて」\n短\nゆっくりでいいから、ね",
    });
    const response = await handleSuggestRequest("char", post({ conversationId: "conv" }));
    expect(response.status).toBe(200);
    const body: { suggestions: string[] } = await response.json();
    // 先頭記号・番号・括弧を剥がし、2字未満を落として最大3件。
    expect(body.suggestions).toEqual([
      "もっと近くに来て",
      "その続きを聞かせて",
      "ゆっくりでいいから、ね",
    ]);
    expect(mocks.loadHistory).toHaveBeenCalledWith({
      characterId: "char",
      conversationId: "conv",
    });
    const [system, human] = mocks.invoke.mock.calls[0][0];
    expect(system.content).toContain("登場人物は 18 歳未満を出さん。");
    expect(human.content).toContain("ユーザー: こんばんは");
    expect(human.content).toContain("キャラ: …来てくれたんだ");
  });

  it("履歴は1件ごとに 4,000 字で切ってモデルへ渡す", async () => {
    mocks.env.V2_FAKE_MODEL = "0";
    mocks.invoke.mockResolvedValue({ content: "外へ出て夜道を歩く" });
    mocks.loadHistory.mockResolvedValue({
      conversationId: "conv",
      turn: 3,
      history: [
        { role: "user", content: "あ".repeat(4_000) },
        { role: "assistant", content: "い".repeat(4_001) },
        { role: "user", content: "またね" },
      ],
    });
    await handleSuggestRequest("char", post({ conversationId: "conv" }));
    const human: string = mocks.invoke.mock.calls[0][0][1].content;
    expect(human).toContain(
      `ユーザー: ${"あ".repeat(4_000)}\nキャラ: ${"い".repeat(4_000)}\nユーザー: またね`,
    );
    expect(human).not.toContain("い".repeat(4_001));
  });
});
