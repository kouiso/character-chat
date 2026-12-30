// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  createModelChain: vi.fn(),
  env: {
    APP_ENV: "test",
    V2_FAKE_MODEL: "1",
    OPENROUTER_API_KEY: "test-key",
  } as Record<string, unknown>,
}));

vi.mock("./platform", () => ({
  getPlatform: vi.fn(async () => ({ env: { ...mocks.env, DB: {} } })),
}));

vi.mock("./user-settings", () => ({
  readSafeMode: vi.fn(async () => false),
  readChatMode: vi.fn(async () => "light"),
}));

vi.mock("@v2/engine", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createModelChain: mocks.createModelChain,
}));

const { handleCharacterInterviewRequest, parseInterviewQuestion, INTERVIEW_MAX_QUESTIONS } =
  await import("./api-character-interview");

const post = (body: unknown) =>
  new Request("https://example.com/api/characters/interview", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

const validQuestion = {
  question: "どんな態度で接してくる子ですか？",
  choices: ["甘々", "ツンデレ", "そっけない"],
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.env.V2_FAKE_MODEL = "0";
  mocks.createModelChain.mockReturnValue([{ name: "m", model: { invoke: mocks.invoke } }]);
});

describe("POST /api/characters/interview", () => {
  it("18 歳未満の答えは 422 で、モデルを呼ばない", async () => {
    const response = await handleCharacterInterviewRequest(
      post({ keywords: "", answers: [{ question: "年は？", answer: "17歳" }] }),
    );
    expect(response.status).toBe(422);
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it("指示文に 18 歳未満を出さない行がある", async () => {
    mocks.invoke.mockResolvedValue({ content: JSON.stringify(validQuestion) });
    await handleCharacterInterviewRequest(post({ keywords: "カフェの子", answers: [] }));
    const [messages] = mocks.invoke.mock.calls[0] as [{ content: string }[]];
    expect(messages[0]?.content).toContain("登場人物は 18 歳未満を出さん。");
  });

  it("fake 経路は固定の質問を返し、モデルを呼ばない", async () => {
    mocks.env.V2_FAKE_MODEL = "1";
    const response = await handleCharacterInterviewRequest(
      post({ keywords: "花が好きな子", answers: [] }),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(typeof body.question).toBe("string");
    expect(Array.isArray(body.choices)).toBe(true);
    expect(body.index).toBe(1);
    expect(body.total).toBe(INTERVIEW_MAX_QUESTIONS);
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it("実経路は入力と答えをモデルへ渡し、質問を読んで返す", async () => {
    mocks.invoke.mockResolvedValue({ content: JSON.stringify(validQuestion) });
    const response = await handleCharacterInterviewRequest(
      post({
        keywords: "カフェの子",
        answers: [{ question: "どんな子に会いたいですか？", answer: "明るい子" }],
      }),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body.question).toBe(validQuestion.question);
    expect(body.index).toBe(2);
    const [messages] = mocks.invoke.mock.calls[0] as [{ content: string }[]];
    expect(messages[1]?.content).toContain("カフェの子");
    expect(messages[1]?.content).toContain("明るい子");
  });

  it("質問が 2 つ終わったあとは 409 で返し、モデルを呼ばない", async () => {
    const answers = [
      { question: "q1", answer: "a1" },
      { question: "q2", answer: "a2" },
    ];
    const response = await handleCharacterInterviewRequest(post({ keywords: "", answers }));
    expect(response.status).toBe(409);
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it("入力が欠けている・答えが 3 つ以上だと 400", async () => {
    for (const body of [
      {},
      { keywords: "x" },
      {
        keywords: "",
        answers: [
          { question: "q", answer: "a" },
          { question: "q", answer: "a" },
          { question: "q", answer: "a" },
        ],
      },
    ]) {
      const response = await handleCharacterInterviewRequest(post(body));
      expect(response.status).toBe(400);
    }
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it("モデルの出力が読めない時は 502", async () => {
    mocks.invoke.mockResolvedValue({ content: "質問を考えられませんでした" });
    const response = await handleCharacterInterviewRequest(post({ keywords: "", answers: [] }));
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({
      message: "次の質問を用意できませんでした。入れた内容は残っています。",
    });
  });

  it("コードブロック付きの JSON も読める", async () => {
    mocks.invoke.mockResolvedValue({
      content: `はい。\n\`\`\`json\n${JSON.stringify(validQuestion)}\n\`\`\``,
    });
    const response = await handleCharacterInterviewRequest(post({ keywords: "", answers: [] }));
    expect(response.status).toBe(200);
  });
});

describe("parseInterviewQuestion", () => {
  it("本文に紛れた JSON だけを取り出す", () => {
    expect(parseInterviewQuestion(`前書き ${JSON.stringify(validQuestion)} 後書き`)).toEqual(
      validQuestion,
    );
  });

  it("選択肢が 1 つしかない物は読まない", () => {
    expect(parseInterviewQuestion(JSON.stringify({ question: "q", choices: ["only"] }))).toBeNull();
  });
});
