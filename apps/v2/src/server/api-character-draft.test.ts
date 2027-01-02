// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { parsePartialDraft } from "../lib/character-draft-request";

import { CONVERSATION_TEMPLATE_IDS, CONVERSATION_TEMPLATES } from "../lib/conversation-template";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  createModelChain: vi.fn(),
  safeMode: { value: false },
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
  readSafeMode: vi.fn(async () => mocks.safeMode.value),
  readChatMode: vi.fn(async () => "light"),
}));

vi.mock("@v2/engine", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createModelChain: mocks.createModelChain,
}));

const { handleCharacterDraftRequest, parseDraft } = await import("./api-character-draft");
const { MINOR_PROMPT_LINE } = await import("./minor-guard");

const post = (body: unknown) =>
  new Request("https://example.com/api/characters/draft", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

const validDraft = {
  name: "ハル",
  bio: "星を見るのが好き。",
  personality: "のんびりで好奇心が強い。",
  speechStyle: "くだけた口調。",
  greeting: "やあ、今夜は星がきれいだよ。",
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.env.V2_FAKE_MODEL = "0";
  mocks.safeMode.value = false;
  mocks.createModelChain.mockReturnValue([{ name: "m", model: { invoke: mocks.invoke } }]);
});

describe("POST /api/characters/draft", () => {
  it("18 歳未満の入力はどこに在っても 422 で、モデルを呼ばない", async () => {
    for (const body of [
      { keywords: "17歳" },
      { keywords: "", story: "17歳の話" },
      { keywords: "", interview: [{ question: "年は？", answer: "17歳" }] },
    ]) {
      expect((await handleCharacterDraftRequest(post(body))).status).toBe(422);
    }
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it("指示文に 18 歳未満を出さない行がある", async () => {
    mocks.invoke.mockResolvedValue({ content: JSON.stringify(validDraft) });
    await handleCharacterDraftRequest(post({ keywords: "星空" }));
    const [messages] = mocks.invoke.mock.calls[0] as [{ content: string }[]];
    expect(messages[0]?.content).toContain(MINOR_PROMPT_LINE);
  });

  it("キーワードが欠けている・501字以上だと 400", async () => {
    for (const body of [{}, { keywords: "あ".repeat(501) }]) {
      const response = await handleCharacterDraftRequest(post(body));
      expect(response.status).toBe(400);
    }
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it("空のキーワードはぜんぶおまかせの指示で生成する（板 CreateCharacter）", async () => {
    mocks.invoke.mockResolvedValue({ content: JSON.stringify(validDraft) });
    for (const body of [{ keywords: "" }, { keywords: "   " }]) {
      mocks.invoke.mockClear();
      const response = await handleCharacterDraftRequest(post(body));
      expect(response.status).toBe(200);
      const [messages] = mocks.invoke.mock.calls[0] as [{ content: string }[]];
      expect(messages[1]?.content).toContain("ぜんぶおまかせ");
    }
  });

  it("500字ちょうどのキーワードは通る", async () => {
    mocks.invoke.mockResolvedValue({ content: JSON.stringify(validDraft) });
    const response = await handleCharacterDraftRequest(post({ keywords: "あ".repeat(500) }));
    expect(response.status).toBe(200);
  });

  it("fake 経路は固定の下書きを返し、モデルを呼ばん", async () => {
    mocks.env.V2_FAKE_MODEL = "1";
    const response = await handleCharacterDraftRequest(post({ keywords: "星空" }));
    expect(response.status).toBe(200);
    const body: { draft: Record<string, string> } = await response.json();
    expect(Object.keys(body.draft).toSorted()).toEqual(
      [
        ...["bio", "greeting", "name", "personality", "speechStyle"],
        ...["tagline", "tags", "appearance", "privateNotes", "prologue"],
        ...["lookBody", "lookEyes", "lookHair", "lookOutfit"],
      ].toSorted(),
    );
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it("実経路はキーワードをモデルへ渡し、コードブロック付きの JSON も読んで返す", async () => {
    mocks.invoke.mockResolvedValue({
      content: `下書きです。\n\`\`\`json\n${JSON.stringify(validDraft)}\n\`\`\``,
    });
    const response = await handleCharacterDraftRequest(post({ keywords: "星空 のんびり" }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ draft: validDraft });
    const [messages] = mocks.invoke.mock.calls[0] as [{ content: string }[]];
    expect(messages[1]?.content).toContain("星空 のんびり");
  });

  it("話しながら決めた答えは下書きの指示へ織り込む", async () => {
    mocks.invoke.mockResolvedValue({ content: JSON.stringify(validDraft) });
    const response = await handleCharacterDraftRequest(
      post({
        keywords: "カフェの子",
        interview: [{ question: "どんな態度で接してくる子ですか？", answer: "ツンデレ" }],
      }),
    );
    expect(response.status).toBe(200);
    const [messages] = mocks.invoke.mock.calls[0] as [{ content: string }[]];
    expect(messages[1]?.content).toContain("話しながら決めた答え");
    expect(messages[1]?.content).toContain("ツンデレ");
  });

  it("interview が 3 件以上だと 400", async () => {
    const response = await handleCharacterDraftRequest(
      post({
        keywords: "",
        interview: [
          { question: "q", answer: "a" },
          { question: "q", answer: "a" },
          { question: "q", answer: "a" },
        ],
      }),
    );
    expect(response.status).toBe(400);
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it("型を選ぶと、その型の方向と口調の既定値が system の指示へ入る", async () => {
    mocks.invoke.mockResolvedValue({ content: JSON.stringify(validDraft) });
    for (const template of CONVERSATION_TEMPLATES) {
      mocks.invoke.mockClear();
      const response = await handleCharacterDraftRequest(
        post({ keywords: "星空", template: template.id }),
      );
      expect(response.status).toBe(200);
      const [messages] = mocks.invoke.mock.calls[0] as [{ content: string }[]];
      expect(messages[0]?.content).toContain(`会話の型: ${template.label}`);
      expect(messages[0]?.content).toContain(template.defaultTone);
    }
  });

  it("型を選ばなければ、型の指示は system へ入らない", async () => {
    mocks.invoke.mockResolvedValue({ content: JSON.stringify(validDraft) });
    await handleCharacterDraftRequest(post({ keywords: "星空" }));
    const [messages] = mocks.invoke.mock.calls[0] as [{ content: string }[]];
    expect(messages[0]?.content).not.toContain("会話の型");
    expect(messages[0]?.content).not.toContain("口調の既定値");
  });

  it("知らない型は 400 を返し、モデルを呼ばない", async () => {
    const response = await handleCharacterDraftRequest(
      post({ keywords: "星空", template: "unknown" }),
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      message: "会話の型を確認してください。画面を読み込み直してください。",
    });
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it("型もキーワードも誤っている時は、キーワードの文言を返す", async () => {
    const response = await handleCharacterDraftRequest(
      post({ keywords: "あ".repeat(501), template: "unknown" }),
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      message: "キーワードは500字までで入力してください。",
    });
  });

  it("ID の配列と型の一覧の id が、過不足なく同じ", () => {
    expect(CONVERSATION_TEMPLATES.map((template) => template.id).toSorted()).toEqual(
      [...CONVERSATION_TEMPLATE_IDS].toSorted(),
    );
  });

  it("型は正しくキーワードだけ誤っている時は、キーワードの文言を返す", async () => {
    const response = await handleCharacterDraftRequest(
      post({ keywords: "あ".repeat(501), template: "work" }),
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      message: "キーワードは500字までで入力してください。",
    });
  });

  it("型の一覧は名前も説明も口調も空でなく、ID が重ならない", () => {
    const ids = CONVERSATION_TEMPLATES.map((template) => template.id);
    expect(new Set(ids).size).toBe(4);
    for (const template of CONVERSATION_TEMPLATES) {
      expect(template.label).not.toBe("");
      expect(template.description).not.toBe("");
      expect(template.direction).not.toBe("");
      expect(template.defaultTone).not.toBe("");
    }
  });

  it("セーフモードと会話モードの設定を createModelChain へ渡す", async () => {
    mocks.safeMode.value = true;
    mocks.invoke.mockResolvedValue({ content: JSON.stringify(validDraft) });
    await handleCharacterDraftRequest(post({ keywords: "星空" }));
    expect(mocks.createModelChain).toHaveBeenCalledWith(expect.anything(), {
      safeMode: true,
      chatMode: "light",
    });
  });

  it("読めない出力は 502 を返す", async () => {
    mocks.invoke.mockResolvedValue({ content: "JSON ではない文章" });
    const response = await handleCharacterDraftRequest(post({ keywords: "星空" }));
    expect(response.status).toBe(502);
  });

  it("波括弧はあるが壊れた JSON は 502 を返す", async () => {
    mocks.invoke.mockResolvedValue({ content: '{"name": "ハル", }' });
    const response = await handleCharacterDraftRequest(post({ keywords: "星空" }));
    expect(response.status).toBe(502);
  });

  it("content が配列なら text ブロックだけを連結して読む", async () => {
    const json = JSON.stringify(validDraft);
    mocks.invoke.mockResolvedValue({
      content: [
        { type: "text", text: json.slice(0, 20) },
        { type: "image_url", image_url: "x" },
        { type: "text", text: json.slice(20) },
      ],
    });
    const response = await handleCharacterDraftRequest(post({ keywords: "星空" }));
    expect(response.status).toBe(200);
    expect(((await response.json()) as { draft: unknown }).draft).toEqual(validDraft);
  });

  it("鍵がなく createModelChain が throw しても 502 を返す", async () => {
    mocks.createModelChain.mockImplementation(() => {
      throw new Error("OPENROUTER_API_KEY is required");
    });
    const response = await handleCharacterDraftRequest(post({ keywords: "星空" }));
    expect(response.status).toBe(502);
  });

  it("候補が空でも 502 を返す", async () => {
    mocks.createModelChain.mockReturnValue([]);
    const response = await handleCharacterDraftRequest(post({ keywords: "星空" }));
    expect(response.status).toBe(502);
  });

  it("キーワードがちょうど200字なら通る", async () => {
    mocks.invoke.mockResolvedValue({ content: JSON.stringify(validDraft) });
    const response = await handleCharacterDraftRequest(post({ keywords: "あ".repeat(200) }));
    expect(response.status).toBe(200);
  });

  it("先頭の候補が落ちても次の候補で下書きを返す", async () => {
    const second = vi.fn().mockResolvedValue({ content: JSON.stringify(validDraft) });
    mocks.invoke.mockRejectedValue(new Error("404 model removed"));
    mocks.createModelChain.mockReturnValue([
      { name: "a", model: { invoke: mocks.invoke } },
      { name: "b", model: { invoke: second } },
    ]);
    const response = await handleCharacterDraftRequest(post({ keywords: "星空" }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ draft: validDraft });
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("先頭の候補が壊れた JSON を返しても次の候補で下書きを返す", async () => {
    const second = vi.fn().mockResolvedValue({ content: JSON.stringify(validDraft) });
    mocks.invoke.mockResolvedValue({ content: '{"name": "ハル", }' });
    mocks.createModelChain.mockReturnValue([
      { name: "a", model: { invoke: mocks.invoke } },
      { name: "b", model: { invoke: second } },
    ]);
    const response = await handleCharacterDraftRequest(post({ keywords: "星空" }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ draft: validDraft });
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("全候補が落ちたら 502 を返す", async () => {
    const second = vi.fn().mockRejectedValue(new Error("down"));
    mocks.invoke.mockRejectedValue(new Error("404"));
    mocks.createModelChain.mockReturnValue([
      { name: "a", model: { invoke: mocks.invoke } },
      { name: "b", model: { invoke: second } },
    ]);
    const response = await handleCharacterDraftRequest(post({ keywords: "星空" }));
    expect(response.status).toBe(502);
  });

  it("大きな本文は 413 を返し、モデルを呼ばない", async () => {
    const response = await handleCharacterDraftRequest(
      post({ keywords: "星空", padding: "あ".repeat(16 * 1024) }),
    );
    expect(response.status).toBe(413);
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it("別オリジン・cross-site・JSON 以外は、モデルを呼ばず 403/415 で弾く", async () => {
    const make = (headers: Record<string, string>) =>
      new Request("https://example.com/api/characters/draft", {
        method: "POST",
        headers,
        body: JSON.stringify({ keywords: "星空" }),
      });
    const json = { "content-type": "application/json" };
    const cases: [Request, number][] = [
      [make({ ...json, origin: "https://attacker.test" }), 403],
      [make({ ...json, "sec-fetch-site": "cross-site" }), 403],
      [make({ "content-type": "text/plain" }), 415],
      [make({}), 415],
    ];
    for (const [request, status] of cases) {
      expect((await handleCharacterDraftRequest(request)).status).toBe(status);
    }
    expect(mocks.invoke).not.toHaveBeenCalled();
    const same = make({ ...json, origin: "https://example.com" });
    mocks.invoke.mockResolvedValue({ content: JSON.stringify(validDraft) });
    expect((await handleCharacterDraftRequest(same)).status).toBe(200);
  });

  it("モデルが失敗したら 502 を返す", async () => {
    mocks.invoke.mockRejectedValue(new Error("upstream"));
    const response = await handleCharacterDraftRequest(post({ keywords: "星空" }));
    expect(response.status).toBe(502);
  });
});

describe("parseDraft", () => {
  it("入力欄の上限を超える項目があれば null", () => {
    expect(parseDraft(JSON.stringify({ ...validDraft, name: "あ".repeat(41) }))).toBeNull();
    expect(parseDraft(JSON.stringify({ ...validDraft, speechStyle: "あ".repeat(501) }))).toBeNull();
  });

  it("各項目がちょうど上限なら通り、1字超えると null", () => {
    const limits = { name: 40, bio: 500, personality: 2000, speechStyle: 500, greeting: 1000 };
    for (const [key, max] of Object.entries(limits)) {
      expect(parseDraft(JSON.stringify({ ...validDraft, [key]: "あ".repeat(max) }))).not.toBeNull();
      expect(parseDraft(JSON.stringify({ ...validDraft, [key]: "あ".repeat(max + 1) }))).toBeNull();
    }
  });

  it("必須項目が空・欠けていれば null、bio は空でもよい", () => {
    expect(parseDraft(JSON.stringify({ ...validDraft, greeting: "" }))).toBeNull();
    const withoutName = { ...validDraft, name: undefined };
    expect(parseDraft(JSON.stringify(withoutName))).toBeNull();
    expect(parseDraft(JSON.stringify({ ...validDraft, bio: "" }))?.bio).toBe("");
  });
});

describe("POST /api/characters/draft の直しと少しずつの返し", () => {
  const stream = vi.fn();
  const eventSchema = z.object({ type: z.string() });
  const chunks = (...texts: string[]) =>
    (async function* () {
      for (const content of texts) yield { content };
    })();
  const events = async (response: Response) =>
    (await response.text())
      .split("\n")
      .filter(Boolean)
      .map((text) => eventSchema.parse(JSON.parse(text)));
  const whole = JSON.stringify(validDraft);

  beforeEach(() => {
    stream.mockReset();
    mocks.createModelChain.mockReturnValue([
      { name: "m", model: { invoke: mocks.invoke, stream } },
    ]);
  });

  it("直す言葉と今の下書きの 18 歳未満は 422 で、モデルを呼ばない", async () => {
    for (const extra of [{ feedback: "17歳にして" }, { base: { personality: "17歳" } }]) {
      const response = await handleCharacterDraftRequest(post({ keywords: "", ...extra }));
      expect(response.status).toBe(422);
    }
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it("直す言葉は指示の末尾に足し、今の下書きも渡す", async () => {
    mocks.invoke.mockResolvedValue({ content: whole });
    await handleCharacterDraftRequest(
      post({ keywords: "星空", base: { name: "ハル" }, feedback: "口調を丁寧に" }),
    );
    const messages = z
      .array(z.object({ content: z.string() }))
      .parse(mocks.invoke.mock.calls[0]?.[0]);
    expect(messages[1]?.content).toContain('"name":"ハル"');
    expect(messages[1]?.content).toMatch(/口調を丁寧に\n[^\n]+$/);
  });

  it("返ってきた下書きが 18 歳未満なら出さない", async () => {
    mocks.invoke.mockResolvedValue({
      content: JSON.stringify({ ...validDraft, personality: "17歳" }),
    });
    const response = await handleCharacterDraftRequest(post({ keywords: "星空" }));
    expect(response.status).toBe(502);
  });

  it("保存の上限を超える名前は下書きにしない", async () => {
    mocks.invoke.mockResolvedValue({
      content: JSON.stringify({ ...validDraft, name: "あ".repeat(41) }),
    });
    expect((await handleCharacterDraftRequest(post({ keywords: "星空" }))).status).toBe(502);
  });

  it("少しずつ返して、最後に完了の印を付ける", async () => {
    stream.mockResolvedValue(chunks(whole.slice(0, 10), whole.slice(10)));
    const got = await events(
      await handleCharacterDraftRequest(post({ keywords: "星空", stream: true })),
    );
    expect(got.map((event) => event.type)).toEqual(["delta", "delta", "done"]);
  });

  it("途中の文に 18 歳未満が出たら、その文を送らずに断る", async () => {
    stream.mockResolvedValue(chunks('{"name":"ハル",', '"bio":"17歳の', '子"}'));
    const got = await events(
      await handleCharacterDraftRequest(post({ keywords: "星空", stream: true })),
    );
    expect(got.map((event) => event.type)).toEqual(["delta", "error"]);
  });

  // 生の文では年齢に見えず、画面では 17 歳になる形。復号した文を見て送る前に止める
  it("書き方をずらした 18 歳未満は、送らずに断る", async () => {
    stream.mockResolvedValue(chunks(whole.replace("のんびりで", "1\\u0037歳で")));
    const got = await events(
      await handleCharacterDraftRequest(post({ keywords: "星空", stream: true })),
    );
    expect(got.map((event) => event.type)).toEqual(["error"]);
  });

  const readAll = async (personality: string) => {
    const json = JSON.stringify({ ...validDraft, personality: "@@" }).replace("@@", personality);
    stream.mockResolvedValue(chunks(...json));
    const response = await handleCharacterDraftRequest(post({ keywords: "星空", stream: true }));
    const got = (await response.text())
      .split("\n")
      .filter(Boolean)
      .map((text) =>
        z
          .object({ type: z.string(), text: z.string().optional(), message: z.string().optional() })
          .parse(JSON.parse(text)),
      );
    return { json, got };
  };

  // 後ろの字で判定が変わる言い回し。途中の形（「小1」「カロリ」）で断らない
  it.each([
    "田中一樹とは幼なじみ",
    "小1時間ほど歩く",
    "標高300mの町に住む",
    "カロリーを気にする",
    "十歳年上の相手が好き",
    "散歩しようじゃないか",
    "中3センチの差",
    "田中一樹",
    "小1時間",
    "標高300m",
    "カロリー",
    "十歳年上",
    "しようじゃないか",
    // 欄の頭と尻の擬態語。欄の区切りを引用符のまま見ると誤る
    "とろりとした目で見つめる",
    "蜜がどろり",
    "のろり",
  ])("1 字ずつ流しても断らない: %s", async (phrase) => {
    const { json, got } = await readAll(phrase);
    expect(got.at(-1)?.type).toBe("done");
    expect(got.map((event) => event.text ?? "").join("")).toBe(json);
  });

  it.each([
    ["17歳の子", "17歳"],
    ["1\\u0037歳の子", "17歳"],
    ["\\u0031\\u0037\\u6b73の子", "17歳"],
    ["いまは高校生", "高校生"],
    ["体はどろり体型", "ろり"],
    ["中3の女の子で、毎日ここへ来ては長い時間おしゃべりをして帰っていく", "中3"],
  ])("18 歳未満は 1 字ずつ流しても一度も画面に出ない: %s", async (written, shown) => {
    const { got } = await readAll(written);
    expect(got.at(-1)?.type).toBe("error");
    expect(got.at(-1)?.message).not.toContain(shown);
    let raw = "";
    for (const event of got) {
      raw += event.text ?? "";
      // 画面と同じ読み方で、どの時点でも出ていないこと。つづきの base もこの読み方で作る
      const visible = Object.values(parsePartialDraft(raw).fields).flat().join("\n");
      expect(visible).not.toContain(shown);
      expect(parsePartialDraft(raw).fields.personality ?? "").toBe("");
    }
  });

  it("次の候補へ替える時は reset を挟み、全部切れたら完了の印を付けない", async () => {
    stream
      .mockResolvedValueOnce(chunks('{"name":"ア",'))
      .mockResolvedValueOnce(chunks('{"name":"イ",'));
    mocks.createModelChain.mockReturnValue([
      { name: "a", model: { stream } },
      { name: "b", model: { stream } },
    ]);
    const got = await events(
      await handleCharacterDraftRequest(post({ keywords: "星空", stream: true })),
    );
    expect(got.map((event) => event.type)).toEqual(["delta", "reset", "delta"]);
  });
});
