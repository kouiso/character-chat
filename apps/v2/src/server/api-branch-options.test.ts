// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

// #359: 物語の分かれ道 API。所有者確認・入力検証・fake 経路・返信文と分岐の違いを見る。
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

vi.mock("./engine", () => ({
  loadHistory: mocks.loadHistory,
  loadConversationCharacter: vi.fn(async () => ({
    id: "char",
    name: "環",
    systemPrompt: "【人格】\n控えめだが、寂しがり。",
    greeting: "こんばんは",
  })),
}));

vi.mock("@v2/engine", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createModelChain: vi.fn(() => [{ name: "m", model: { invoke: mocks.invoke } }]),
}));

const { handleBranchOptionsRequest } = await import("./api-branch-options");

const post = (body: unknown) =>
  new Request("https://example.com/api/chat/char/branch-options", {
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

describe("POST /api/chat/:id/branch-options", () => {
  it("conversationId が欠けると 400", async () => {
    const response = await handleBranchOptionsRequest("char", post({}));
    expect(response.status).toBe(400);
  });

  it("他人の会話は 404（ownerGuard が外す）", async () => {
    mocks.ownerRow.value = { user_id: "someone-else" };
    const response = await handleBranchOptionsRequest("char", post({ conversationId: "conv" }));
    expect(response.status).toBe(404);
  });

  it("fake 経路は固定の分かれ道を返し、モデルも履歴も触らん", async () => {
    const response = await handleBranchOptionsRequest("char", post({ conversationId: "conv" }));
    expect(response.status).toBe(200);
    const body: { options: string[] } = await response.json();
    expect(body.options).toHaveLength(3);
    expect(mocks.loadHistory).not.toHaveBeenCalled();
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it("実経路は返信文ではなく場面の行動・展開を求め、行を掃除して返す", async () => {
    mocks.env.V2_FAKE_MODEL = "0";
    mocks.invoke.mockResolvedValue({
      content:
        "1. 静かな部屋へ移って話を深める\n- 「今の場所で気持ちを確かめ合う」\n短\n外へ出て夜道を歩く",
    });
    const response = await handleBranchOptionsRequest("char", post({ conversationId: "conv" }));
    expect(response.status).toBe(200);
    const body: { options: string[] } = await response.json();
    expect(body.options).toEqual([
      "静かな部屋へ移って話を深める",
      "今の場所で気持ちを確かめ合う",
      "外へ出て夜道を歩く",
    ]);
    const [system, human] = mocks.invoke.mock.calls[0][0];
    expect(system.content).toContain("返信文・セリフにはしない");
    expect(system.content).toContain("物語の分かれ道");
    expect(human.content).toContain("ユーザー: こんばんは");
    expect(human.content).toContain("キャラ: …来てくれたんだ");
    expect(human.content).toContain("控えめだが、寂しがり。");
  });

  it("モデルへ渡す指示文に 18 歳未満を出さない行がある", async () => {
    mocks.env.V2_FAKE_MODEL = "0";
    mocks.invoke.mockResolvedValue({ content: "外へ出て夜道を歩く" });
    await handleBranchOptionsRequest("char", post({ conversationId: "conv" }));
    expect(mocks.invoke.mock.calls[0][0][0].content).toContain("登場人物は 18 歳未満を出さん。");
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
    await handleBranchOptionsRequest("char", post({ conversationId: "conv" }));
    const human: string = mocks.invoke.mock.calls[0][0][1].content;
    expect(human).toContain(
      `ユーザー: ${"あ".repeat(4_000)}\nキャラ: ${"い".repeat(4_000)}\nユーザー: またね`,
    );
    expect(human).not.toContain("い".repeat(4_001));
  });
});
