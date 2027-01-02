import {
  aiGatewayHeaders,
  createModelChain,
  createOpenRouterModel,
  OPENROUTER_PROVIDER_POLICY,
} from "../src/model";

// RIT-100 の「壊しにいく確かめ」: DeepSeek 本家の除外・data_collection=deny が
// 外れた時に検査が止まること。provider フィールドはリクエストの provider プリファレンスへ
// そのまま出る（@langchain/openrouter の invocationParams 参照）。
// BaseChatModel の型には provider/baseURL が無いので modelNameOf と同じく Reflect で読む。
const fieldOf = (model: object, key: string): unknown => Reflect.get(model, key);

const providerOf = (candidate: { model: unknown }) =>
  fieldOf(candidate.model as object, "provider") as Record<string, unknown> | undefined;

describe("createOpenRouterModel のセーフモード", () => {
  test("safeMode=true はセーフ側チェーンの先頭を使う", () => {
    const model = createOpenRouterModel({ OPENROUTER_API_KEY: "test-key" }, { safeMode: true });
    expect(fieldOf(model, "model")).toBe("openai/gpt-6-luna");
  });
});

describe("createOpenRouterModel の provider ポリシー", () => {
  test("DeepSeek 本家を除外し data_collection は deny", () => {
    const model = createOpenRouterModel({ OPENROUTER_API_KEY: "test-key" });
    expect(fieldOf(model, "provider")).toMatchObject({
      ignore: ["DeepSeek"],
      data_collection: "deny",
    });
  });

  test("ポリシー定数は契約どおりの形", () => {
    // 除外を消したり形を変えた時にここで落ちる。
    expect(OPENROUTER_PROVIDER_POLICY).toEqual({
      ignore: ["DeepSeek"],
      data_collection: "deny",
    });
  });

  test("AI Gateway の baseURL を env で差せる", () => {
    const gateway = "https://gateway.ai.cloudflare.com/v1/acct/gw/openrouter";
    const model = createOpenRouterModel({
      OPENROUTER_API_KEY: "test-key",
      V2_OPENROUTER_BASE_URL: gateway,
    });
    expect(fieldOf(model, "baseURL")).toBe(gateway);
  });

  test("baseURL 未設定は OpenRouter 既定のまま", () => {
    const model = createOpenRouterModel({ OPENROUTER_API_KEY: "test-key" });
    expect(fieldOf(model, "baseURL")).toBe("https://openrouter.ai/api/v1");
  });
});

// RIT-66 FR-9: 接続先が AI Gateway の時だけ cf-aig-collect-log-payload: false を
// 全要求のヘッダに付ける。OpenRouter 直・壊れた URL・素性の違うホストでは付かん。
describe("aiGatewayHeaders（RIT-66）", () => {
  const headersOf = (model: object): Record<string, string> =>
    (fieldOf(model, "buildHeaders") as () => Record<string, string>).call(model);

  test("gateway.ai.cloudflare.com のホストならヘッダを返す", () => {
    expect(aiGatewayHeaders("https://gateway.ai.cloudflare.com/v1/acct/gw/openrouter")).toEqual({
      "cf-aig-collect-log-payload": "false",
    });
  });

  test.each([
    ["https://openrouter.ai/api/v1"],
    ["https://not-gateway.ai.cloudflare.com.evil.example/v1"],
    ["gateway.ai.cloudflare.com"],
    [""],
    [undefined],
  ])("Gateway でない/読めない接続先 %s では空", (baseUrl) => {
    expect(aiGatewayHeaders(baseUrl)).toEqual({});
  });

  test("Gateway 経由のモデルは要求ヘッダへ載る（既存ヘッダは残る）", () => {
    const model = createOpenRouterModel({
      OPENROUTER_API_KEY: "test-key",
      V2_OPENROUTER_BASE_URL: "https://gateway.ai.cloudflare.com/v1/acct/gw/openrouter",
    });
    const headers = headersOf(model);
    expect(headers["cf-aig-collect-log-payload"]).toBe("false");
    expect(headers.Authorization).toBe("Bearer test-key");
    expect(headers["Content-Type"]).toBe("application/json");
  });

  test("OpenRouter 直のモデルはヘッダを載せん", () => {
    const model = createOpenRouterModel({ OPENROUTER_API_KEY: "test-key" });
    expect(headersOf(model)["cf-aig-collect-log-payload"]).toBeUndefined();
  });

  test("チェーンの全候補にヘッダが載る", () => {
    const chain = createModelChain({
      OPENROUTER_API_KEY: "test-key",
      V2_OPENROUTER_BASE_URL: "https://gateway.ai.cloudflare.com/v1/acct/gw/openrouter",
    });
    for (const candidate of chain) {
      expect(headersOf(candidate.model as object)["cf-aig-collect-log-payload"]).toBe("false");
    }
  });
});

// RIT-104: チェーンの順序・env 上書き・全候補への provider 制約の試験。
describe("createModelChain（RIT-104）", () => {
  test("既定は deepseek-v4.1-flash-1017 → dolphin → Venice 固定 flash の順", () => {
    const chain = createModelChain({ OPENROUTER_API_KEY: "test-key" });
    expect(chain.map((c) => c.name)).toEqual([
      "deepseek/deepseek-v4.1-flash-1017",
      "cognitivecomputations/dolphin-mistral-24b-venice-edition",
      "deepseek/deepseek-v4.1-flash",
    ]);
  });

  test("全候補に DeepSeek 実行先除外と学習利用の拒否が載る", () => {
    for (const candidate of createModelChain({ OPENROUTER_API_KEY: "test-key" })) {
      const provider = providerOf(candidate);
      expect(provider?.ignore).toContain("DeepSeek");
      expect(provider?.data_collection).toBe("deny");
    }
  });

  test("逃げ道 2 だけ実行先を Venice へ固定する", () => {
    const chain = createModelChain({ OPENROUTER_API_KEY: "test-key" });
    expect(providerOf(chain[0])?.only).toBeUndefined();
    expect(providerOf(chain[1])?.only).toBeUndefined();
    expect(providerOf(chain[2])?.only).toEqual(["Venice"]);
  });

  test("V2_MODEL は単モデル指定として 1 本だけの列になる", () => {
    const chain = createModelChain({ OPENROUTER_API_KEY: "test-key", V2_MODEL: "foo/bar" });
    expect(chain.map((c) => c.name)).toEqual(["foo/bar"]);
  });

  test("V2_MODEL_CHAIN の JSON で候補列を上書きできる", () => {
    const chain = createModelChain({
      OPENROUTER_API_KEY: "test-key",
      V2_MODEL_CHAIN: JSON.stringify([
        { model: "a/one" },
        { model: "b/two", providerOnly: ["Venice"] },
      ]),
    });
    expect(chain.map((c) => c.name)).toEqual(["a/one", "b/two"]);
    expect(providerOf(chain[1])?.only).toEqual(["Venice"]);
  });

  test("V2_MODEL_CHAIN が壊れとる・空列の時は黙って止まらず既定へ倒す", () => {
    for (const broken of ["not json", "[]", "{}", JSON.stringify([{ wrong: 1 }])]) {
      const chain = createModelChain({ OPENROUTER_API_KEY: "test-key", V2_MODEL_CHAIN: broken });
      expect(chain).toHaveLength(3);
    }
  });
});

// RIT-199: セーフモードはアダルト応答をモデル自身が拒否する側のチェーンへ切り替える。
describe("createModelChain セーフモード（RIT-199）", () => {
  test("safeMode=true はセーフ既定チェーン（主流モデル）になる", () => {
    const chain = createModelChain({ OPENROUTER_API_KEY: "test-key" }, { safeMode: true });
    expect(chain.map((c) => c.name)).toEqual(["openai/gpt-6-luna", "google/gemini-3.5-flash-lite"]);
  });

  test("safeMode=false・未指定は従来チェーンのまま", () => {
    for (const options of [{}, { safeMode: false }]) {
      const chain = createModelChain({ OPENROUTER_API_KEY: "test-key" }, options);
      expect(chain.map((c) => c.name)).toEqual([
        "deepseek/deepseek-v4.1-flash-1017",
        "cognitivecomputations/dolphin-mistral-24b-venice-edition",
        "deepseek/deepseek-v4.1-flash",
      ]);
    }
  });

  test("V2_SAFE_MODEL_CHAIN の JSON でセーフ側チェーンを上書きできる", () => {
    const chain = createModelChain(
      {
        OPENROUTER_API_KEY: "test-key",
        V2_SAFE_MODEL_CHAIN: JSON.stringify([{ model: "safe/one" }]),
      },
      { safeMode: true },
    );
    expect(chain.map((c) => c.name)).toEqual(["safe/one"]);
  });

  test("セーフ側チェーンが壊れとる時はセーフ既定へ倒す", () => {
    for (const broken of ["not json", "[]", "{}"]) {
      const chain = createModelChain(
        { OPENROUTER_API_KEY: "test-key", V2_SAFE_MODEL_CHAIN: broken },
        { safeMode: true },
      );
      expect(chain.map((c) => c.name)).toEqual([
        "openai/gpt-6-luna",
        "google/gemini-3.5-flash-lite",
      ]);
    }
  });

  test("V2_MODEL ピン留めはセーフ切替でも上書きせん", () => {
    const chain = createModelChain(
      { OPENROUTER_API_KEY: "test-key", V2_MODEL: "pinned/model" },
      { safeMode: true },
    );
    expect(chain.map((c) => c.name)).toEqual(["pinned/model"]);
  });
});

describe("createModelChain チャットモード（RIT-205）", () => {
  test("quality は NSFW 耐性実測済み筆頭＋逃げ道、light は軽い単モデルになる", () => {
    const quality = createModelChain({ OPENROUTER_API_KEY: "test-key" }, { chatMode: "quality" });
    expect(quality.map((c) => c.name)).toEqual([
      "deepseek/deepseek-v4.1-flash-1017",
      "cognitivecomputations/dolphin-mistral-24b-venice-edition",
      "deepseek/deepseek-v4.1-flash",
    ]);
    const light = createModelChain({ OPENROUTER_API_KEY: "test-key" }, { chatMode: "light" });
    expect(light.map((c) => c.name)).toEqual([
      "cognitivecomputations/dolphin-mistral-24b-venice-edition",
    ]);
  });

  test("standard・未指定は従来チェーンのまま", () => {
    for (const options of [{}, { chatMode: "standard" as const }]) {
      const chain = createModelChain({ OPENROUTER_API_KEY: "test-key" }, options);
      expect(chain.map((c) => c.name)).toEqual([
        "deepseek/deepseek-v4.1-flash-1017",
        "cognitivecomputations/dolphin-mistral-24b-venice-edition",
        "deepseek/deepseek-v4.1-flash",
      ]);
    }
  });

  test("セーフはモードより先に効く（quality でもセーフチェーン）", () => {
    const chain = createModelChain(
      { OPENROUTER_API_KEY: "test-key" },
      { safeMode: true, chatMode: "quality" },
    );
    expect(chain.map((c) => c.name)).toEqual(["openai/gpt-6-luna", "google/gemini-3.5-flash-lite"]);
  });

  test("V2_QUALITY_MODEL_CHAIN / V2_LIGHT_MODEL_CHAIN で上書きできる", () => {
    const quality = createModelChain(
      {
        OPENROUTER_API_KEY: "test-key",
        V2_QUALITY_MODEL_CHAIN: JSON.stringify([{ model: "heavy/one" }]),
      },
      { chatMode: "quality" },
    );
    expect(quality.map((c) => c.name)).toEqual(["heavy/one"]);
    const light = createModelChain(
      {
        OPENROUTER_API_KEY: "test-key",
        V2_LIGHT_MODEL_CHAIN: JSON.stringify([{ model: "tiny/one" }]),
      },
      { chatMode: "light" },
    );
    expect(light.map((c) => c.name)).toEqual(["tiny/one"]);
  });

  test("V2_MODEL ピン留めはモード切替でも上書きせん", () => {
    const chain = createModelChain(
      { OPENROUTER_API_KEY: "test-key", V2_MODEL: "pinned/model" },
      { chatMode: "light" },
    );
    expect(chain.map((c) => c.name)).toEqual(["pinned/model"]);
  });
});

describe("推論モデルの effort 指定", () => {
  const kwargsOf = (candidate: { model: unknown }): Record<string, unknown> | undefined =>
    (candidate.model as { modelKwargs?: Record<string, unknown> }).modelKwargs;

  it("deepseek 系は reasoning effort=minimal を付ける（推論が max_tokens を食う欠落防止）", () => {
    const [candidate] = createModelChain({
      OPENROUTER_API_KEY: "test-key",
      V2_MODEL_CHAIN: JSON.stringify([{ model: "deepseek/deepseek-v4.1-flash-1017" }]),
    });
    expect(kwargsOf(candidate)).toEqual({ reasoning: { effort: "minimal" } });
  });

  it("セーフチェーンは本命の推論を切り、控えは minimal にする（返事の途中切れ防止）", () => {
    const chain = createModelChain({ OPENROUTER_API_KEY: "test-key" }, { safeMode: true });
    expect(chain.map(kwargsOf)).toEqual([
      { reasoning: { effort: "none" } },
      { reasoning: { effort: "minimal" } },
    ]);
  });

  it.each(["openai/gpt-6-sol", "openai/gpt-6-luna-2026-10-01", "openai/gpt-6-luna:batch"])(
    "推論を切れる gpt-6 系 %s は effort=none にする",
    (model) => {
      const [candidate] = createModelChain({ OPENROUTER_API_KEY: "test-key", V2_MODEL: model });
      expect(kwargsOf(candidate)).toEqual({ reasoning: { effort: "none" } });
    },
  );

  it.each(["openai/gpt-6-astra", "openai/gpt-6-luna-pro", "openai/gpt-6-luna-decisions"])(
    "推論を切れない gpt-6 系 %s は effort=low にする",
    (model) => {
      const [candidate] = createModelChain({ OPENROUTER_API_KEY: "test-key", V2_MODEL: model });
      expect(kwargsOf(candidate)).toEqual({ reasoning: { effort: "low" } });
    },
  );

  it.each(["openai/gpt-5-mini", "openai/o3-mini", "google/gemini-2.5-flash"])(
    "既存の推論モデル %s は effort=minimal のまま",
    (model) => {
      const [candidate] = createModelChain({ OPENROUTER_API_KEY: "test-key", V2_MODEL: model });
      expect(kwargsOf(candidate)).toEqual({ reasoning: { effort: "minimal" } });
    },
  );

  it.each(["cognitivecomputations/dolphin-mistral-24b-venice-edition", "sao10k/l3.3-euryale-70b"])(
    "非推論モデル %s には reasoning を付けない",
    (model) => {
      const [candidate] = createModelChain({
        OPENROUTER_API_KEY: "test-key",
        V2_MODEL_CHAIN: JSON.stringify([{ model }]),
      });
      expect(kwargsOf(candidate)).toBeUndefined();
    },
  );
});
