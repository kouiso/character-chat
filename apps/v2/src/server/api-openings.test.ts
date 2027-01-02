// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { OPENINGS_KEY_HEADER, OPENINGS_KNOWN_HEADER } from "../lib/openings-header";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  createModelChain: vi.fn(),
  readCharacterDetail: vi.fn(),
  readCharacter: vi.fn(),
  resolveEditorUserId: vi.fn(),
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

vi.mock("./character-data.server", () => ({ readCharacter: mocks.readCharacter }));

vi.mock("./identity", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveEditorUserId: mocks.resolveEditorUserId,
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
const { readSafeMode } = await import("./user-settings");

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

const officialSheet = {
  id: "c1",
  name: "みお",
  systemPrompt: "みおは港町の喫茶店で働く。",
  greeting: "いらっしゃい。",
  tags: [],
  avatar: null,
  gender: null,
  slug: null,
  isOfficial: true,
  displayOrder: 0,
  createdAt: 0,
};

const openingsBody = z.object({
  openings: z.array(z.object({ scene: z.string(), relation: z.string() })),
});

const modelPayload = JSON.stringify([
  { scene: "夜勤明けの朝、駅前のベンチで", relation: "初めて会う人" },
  { scene: "休みの前の夜、いつもの居酒屋で", relation: "飲み友だち" },
]);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.env.V2_FAKE_MODEL = "0";
  mocks.createModelChain.mockReturnValue([{ name: "m", model: { invoke: mocks.invoke } }]);
  mocks.readCharacterDetail.mockResolvedValue(characterDetail);
  mocks.readCharacter.mockResolvedValue({ ok: officialSheet, failures: [] });
  mocks.resolveEditorUserId.mockResolvedValue("local");
  mocks.invoke.mockResolvedValue({ content: modelPayload });
});

describe("POST /api/characters/:id/openings", () => {
  it("fake 経路は固定の始まり方を返し、モデルを呼ばない", async () => {
    mocks.env.V2_FAKE_MODEL = "1";
    const response = await handleOpeningsRequest("c1", post());
    expect(response.status).toBe(200);
    const body = openingsBody.parse(await response.json());
    expect(body.openings.length).toBeGreaterThanOrEqual(2);
    expect(body.openings[0]?.scene.length).toBeGreaterThan(0);
    expect(body.openings[0]?.relation.length).toBeGreaterThan(0);
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it("編集で足した始まり方はそのまま返し、モデルを呼ばない", async () => {
    mocks.readCharacterDetail.mockResolvedValue({
      ...characterDetail,
      content: { ...characterDetail.content, openingScenes: ["雨の駅前で", "昼の図書館で"] },
    });
    const response = await handleOpeningsRequest("c1", post());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      openings: [
        { scene: "雨の駅前で", relation: "" },
        { scene: "昼の図書館で", relation: "" },
      ],
    });
    expect(mocks.createModelChain).not.toHaveBeenCalled();
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it("キャラが無ければ 404", async () => {
    mocks.readCharacter.mockResolvedValue({ ok: null, failures: [] });
    const response = await handleOpeningsRequest("missing", post());
    expect(response.status).toBe(404);
  });

  it("モデルの出力を openings へ写す", async () => {
    const response = await handleOpeningsRequest("c1", post());
    expect(response.status).toBe(200);
    const body = openingsBody.parse(await response.json());
    expect(body.openings).toHaveLength(2);
    expect(body.openings[0]?.scene).toBe("夜勤明けの朝、駅前のベンチで");
    expect(body.openings[0]?.relation).toBe("初めて会う人");
  });

  it("モデルが全部失敗すれば 502 と板の文言", async () => {
    mocks.invoke.mockRejectedValue(new Error("upstream down"));
    const response = await handleOpeningsRequest("c1", post());
    expect(response.status).toBe(502);
    const body = z.object({ message: z.string() }).parse(await response.json());
    expect(body.message).toBe("始まり方を読み込めませんでした。");
  });

  it("生成が空なら openings は空配列（用意した始まり方が無い子）", async () => {
    mocks.invoke.mockResolvedValue({ content: "[]" });
    const response = await handleOpeningsRequest("c1", post());
    expect(response.status).toBe(200);
    const body = z.object({ openings: z.array(z.unknown()) }).parse(await response.json());
    expect(body.openings).toEqual([]);
  });

  it("壊れた JSON は 502 ではなく空配列として扱わない", async () => {
    mocks.invoke.mockResolvedValue({ content: "not json" });
    const response = await handleOpeningsRequest("c1", post());
    expect(response.status).toBe(502);
  });

  it("前後に説明が付いた出力からも配列を取り出す", async () => {
    mocks.invoke.mockResolvedValue({ content: `どうぞ。\n${modelPayload}\n以上です。` });
    const response = await handleOpeningsRequest("c1", post());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ openings: JSON.parse(modelPayload) });
  });

  it("4 件以上・長すぎる場面は壊れた出力として扱い、次の候補へ進む", async () => {
    const second = vi.fn().mockResolvedValue({ content: modelPayload });
    mocks.createModelChain.mockReturnValue([
      { name: "m1", model: { invoke: mocks.invoke } },
      { name: "m2", model: { invoke: second } },
    ]);
    const four = Array.from({ length: 4 }, (_, index) => ({
      scene: `場面${index}`,
      relation: "友だち",
    }));
    mocks.invoke.mockResolvedValue({ content: JSON.stringify(four) });
    const response = await handleOpeningsRequest("c1", post());
    expect(response.status).toBe(200);
    expect(second).toHaveBeenCalledTimes(1);

    second.mockClear();
    mocks.invoke.mockResolvedValue({
      content: JSON.stringify([{ scene: "あ".repeat(81), relation: "友だち" }]),
    });
    expect((await handleOpeningsRequest("c1", post())).status).toBe(200);
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("関係が長すぎて、ほかの候補も無ければ 502", async () => {
    mocks.invoke.mockResolvedValue({
      content: JSON.stringify([{ scene: "駅前で", relation: "い".repeat(41) }]),
    });
    expect((await handleOpeningsRequest("c1", post())).status).toBe(502);
  });

  it("よその Origin・cross-site の要求は 403 でモデルを呼ばない", async () => {
    const foreign = new Request("https://example.com/api/characters/c1/openings", {
      method: "POST",
      headers: { origin: "https://evil.example" },
    });
    expect((await handleOpeningsRequest("c1", foreign)).status).toBe(403);
    const crossSite = new Request("https://example.com/api/characters/c1/openings", {
      method: "POST",
      headers: { "sec-fetch-site": "cross-site" },
    });
    expect((await handleOpeningsRequest("c1", crossSite)).status).toBe(403);
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it("旧名義のキャラは、その名義の版の資料から組み立てる", async () => {
    mocks.resolveEditorUserId.mockResolvedValue("legacy-user");
    const response = await handleOpeningsRequest("c1", post());
    expect(response.status).toBe(200);
    expect(mocks.readCharacterDetail).toHaveBeenCalledWith(expect.anything(), "c1", "legacy-user");
    expect(JSON.stringify(mocks.invoke.mock.calls[0]?.[0])).toContain("夜勤明けの看護師");
  });

  it("ほかの名義の公式キャラは、会話と同じ指示文から組み立てて 404 にしない", async () => {
    mocks.readCharacterDetail.mockResolvedValue(null);
    const response = await handleOpeningsRequest("c1", post());
    expect(response.status).toBe(200);
    expect(JSON.stringify(mocks.invoke.mock.calls[0]?.[0])).toContain("港町の喫茶店");
  });

  it("18 歳未満の内容のキャラは 422 で、モデルを呼ばない", async () => {
    mocks.readCharacterDetail.mockResolvedValue({
      ...characterDetail,
      content: { ...characterDetail.content, background: "17歳" },
    });
    expect((await handleOpeningsRequest("c1", post())).status).toBe(422);
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it("モデルへ渡す指示文に 18 歳未満を出さない行がある", async () => {
    await handleOpeningsRequest("c1", post());
    const [messages] = mocks.invoke.mock.calls[0] as [{ content: string }[]];
    expect(messages[0]?.content).toContain("登場人物は 18 歳未満を出さん。");
  });

  it("安全モードを切り替えた後は、前の鍵を送っても作り直す", async () => {
    const first = await handleOpeningsRequest("c1", post());
    const key = first.headers.get(OPENINGS_KEY_HEADER) ?? "";
    vi.mocked(readSafeMode).mockResolvedValueOnce(true);
    const request = post();
    request.headers.set(OPENINGS_KNOWN_HEADER, key);
    const second = await handleOpeningsRequest("c1", request);
    expect(second.headers.get(OPENINGS_KEY_HEADER)).not.toBe(key);
    expect(mocks.invoke).toHaveBeenCalledTimes(2);
  });
});
