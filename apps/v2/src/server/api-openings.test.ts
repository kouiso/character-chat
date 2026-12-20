// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  createModelChain: vi.fn(),
  readCharacterDetail: vi.fn(),
  env: {
    APP_ENV: "test",
    V2_FAKE_MODEL: "1",
    OPENROUTER_API_KEY: "test-key",
  } as Record<string, unknown>,
}));

vi.mock("./platform", () => ({
  getPlatform: vi.fn(async () => ({ env: { ...mocks.env, DB: {} } })),
  runAfterResponse: vi.fn(),
}));

vi.mock("./user-settings", () => ({
  readSafeMode: vi.fn(async () => false),
  readChatMode: vi.fn(async () => "light"),
}));

vi.mock("@v2/engine", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createModelChain: mocks.createModelChain,
}));

vi.mock("@v2/db", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createDb: vi.fn(() => ({})),
  readCharacterDetail: mocks.readCharacterDetail,
}));

const { handleOpeningsRequest } = await import("./api-openings");

const post = () =>
  new Request("https://example.com/api/characters/c1/openings", { method: "POST" });

const characterDetail = {
  id: "c1",
  content: {
    name: "ひなた",
    bio: "夜勤明けの看護師",
    personality: "穏やかだが core は強い",
    speechStyle: "柔らかい語尾",
    appearance: "",
    background: "夜勤明けの朝に駅前で会う",
    worldSetting: "",
    prologue: "",
    greeting: "おつかれさま。",
    privateNotes: "",
    userCallName: "",
    userRelationship: "",
    memoryInstruction: "",
    memoryKinds: ["fact", "preference"],
    tags: [],
    voiceRef: null,
    avatarRef: null,
    visibility: "private",
  },
};

const modelPayload = JSON.stringify([
  { scene: "夜勤明けの朝、駅前のベンチで", relation: "初めて会う人" },
  { scene: "休みの前の夜、いつもの居酒屋で", relation: "飲み友だち" },
]);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.env.V2_FAKE_MODEL = "0";
  mocks.createModelChain.mockReturnValue([{ name: "m", model: { invoke: mocks.invoke } }]);
  mocks.readCharacterDetail.mockResolvedValue(characterDetail);
  mocks.invoke.mockResolvedValue({ content: modelPayload });
});

describe("POST /api/characters/:id/openings", () => {
  it("fake 経路は固定の始まり方を返し、モデルを呼ばない", async () => {
    mocks.env.V2_FAKE_MODEL = "1";
    const response = await handleOpeningsRequest("c1", post());
    expect(response.status).toBe(200);
    const body = (await response.json()) as { openings: { scene: string; relation: string }[] };
    expect(body.openings.length).toBeGreaterThanOrEqual(2);
    expect(body.openings[0]?.scene.length).toBeGreaterThan(0);
    expect(body.openings[0]?.relation.length).toBeGreaterThan(0);
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it("キャラが無ければ 404", async () => {
    mocks.readCharacterDetail.mockResolvedValue(null);
    const response = await handleOpeningsRequest("missing", post());
    expect(response.status).toBe(404);
  });

  it("モデルの出力を openings へ写す", async () => {
    const response = await handleOpeningsRequest("c1", post());
    expect(response.status).toBe(200);
    const body = (await response.json()) as { openings: { scene: string; relation: string }[] };
    expect(body.openings).toHaveLength(2);
    expect(body.openings[0]?.scene).toBe("夜勤明けの朝、駅前のベンチで");
    expect(body.openings[0]?.relation).toBe("初めて会う人");
  });

  it("モデルが全部失敗すれば 502 と板の文言", async () => {
    mocks.invoke.mockRejectedValue(new Error("upstream down"));
    const response = await handleOpeningsRequest("c1", post());
    expect(response.status).toBe(502);
    const body = (await response.json()) as { message: string };
    expect(body.message).toBe("始まり方を読み込めませんでした。");
  });

  it("生成が空なら openings は空配列（用意した始まり方が無い子）", async () => {
    mocks.invoke.mockResolvedValue({ content: "[]" });
    const response = await handleOpeningsRequest("c1", post());
    expect(response.status).toBe(200);
    const body = (await response.json()) as { openings: unknown[] };
    expect(body.openings).toEqual([]);
  });

  it("壊れた JSON は 502 ではなく空配列として扱わない", async () => {
    mocks.invoke.mockResolvedValue({ content: "not json" });
    const response = await handleOpeningsRequest("c1", post());
    expect(response.status).toBe(502);
  });
});
