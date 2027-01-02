// @vitest-environment node
import { buildConversationContext, DEFAULT_CONTEXT_BUDGET, type ContextBudget } from "@v2/engine";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as V2Db from "@v2/db";
import type * as V2Engine from "@v2/engine";

const platform = vi.hoisted(() => ({ env: {} as Record<string, unknown> }));
const captured = vi.hoisted(() => ({
  budget: undefined as Partial<ContextBudget> | undefined,
  burst: undefined as boolean | undefined,
  relation: undefined as string | undefined,
  model: undefined as { responses?: string[] } | undefined,
  retrieveLoreEntries: undefined as ((query: string) => Promise<unknown[]>) | undefined,
  retrieveMemories: undefined as
    | ((conversationId: string, query: string) => Promise<unknown>)
    | undefined,
  memoryScopes: [] as { topK?: number }[],
  storeOptions: undefined as { historyMessageLimit?: number } | undefined,
}));
const modelNameState = vi.hoisted(() => {
  const state: { names: string[] | undefined } = { names: undefined };
  return state;
});
const loreState = vi.hoisted(() => ({
  scopes: [] as { userId: string; characterId: string }[],
  entries: [] as {
    id: string;
    keyword: string;
    content: string;
    createdAt: number;
    updatedAt: number;
  }[],
  error: undefined as Error | undefined,
}));
const relationState = vi.hoisted(() => ({ stored: "", keys: [] as unknown[] }));
const versionState = vi.hoisted(() => ({ available: true, calls: [] as string[] }));

vi.mock("./platform", () => ({ getPlatform: async () => platform }));
vi.mock("./memory-rag", () => ({
  retrieveMemories: async (_db: unknown, _env: unknown, scope: { topK?: number }) => {
    captured.memoryScopes.push(scope);
    return [];
  },
}));
vi.mock("./character-data.server", () => ({
  readCharacter: async () => ({
    ok: { id: "c", name: "案内役", systemPrompt: "丁寧に話す。", greeting: "こんにちは。" },
    failures: [],
  }),
}));
vi.mock("@v2/db", async (importOriginal) => ({
  ...(await importOriginal<typeof V2Db>()),
  createDb: () => ({}),
  readConversationMeta: async (_db: unknown, key: unknown) => {
    relationState.keys.push(key);
    return { title: "", relation: relationState.stored, createdAt: 0 };
  },
  createD1TurnStore: (_db: unknown, opts: { historyMessageLimit?: number }) => {
    captured.storeOptions = opts;
    return {};
  },
  listLegacySourceUserIds: async () => [],
  listLoreEntries: async (_db: unknown, scope: { userId: string; characterId: string }) => {
    loreState.scopes.push(scope);
    if (loreState.error) throw loreState.error;
    return loreState.entries;
  },
  ensureCurrentVersion: async () => {
    versionState.calls.push("ensure-current");
    return { versionId: "version-1", revision: 1 };
  },
  ensureConversationVersion: async () => {
    versionState.calls.push("pin-conversation");
    return "version-1";
  },
  loadVersionedCharacter: async () => {
    versionState.calls.push("load-pinned");
    return versionState.available
      ? {
          characterId: "c",
          content: {
            name: "案内役",
            bio: "",
            personality: "丁寧に話す。",
            speechStyle: "穏やか。",
            appearance: "",
            background: "",
            worldSetting: "",
            prologue: "",
            greeting: "こんにちは。",
            privateNotes: "",
            tags: [],
            voiceRef: null,
            avatarRef: null,
            visibility: "private",
          },
        }
      : null;
  },
}));
vi.mock("@v2/engine", async (importOriginal) => ({
  ...(await importOriginal<typeof V2Engine>()),
  createTurnGraph: (deps: {
    contextBudget?: Partial<ContextBudget>;
    burst?: boolean;
    relation?: string;
    model?: { responses?: string[] };
    models?: { name: string }[];
    retrieveLoreEntries?: (query: string) => Promise<unknown[]>;
    retrieveMemories?: (conversationId: string, query: string) => Promise<unknown>;
  }) => {
    versionState.calls.push("create-graph");
    captured.budget = deps.contextBudget;
    captured.burst = deps.burst;
    captured.relation = deps.relation;
    captured.model = deps.model;
    modelNameState.names = deps.models?.map((m) => m.name);
    captured.retrieveLoreEntries = deps.retrieveLoreEntries;
    captured.retrieveMemories = deps.retrieveMemories;
    return {};
  },
  runTurn: async function* () {},
}));

const { CharacterNotFoundError, startTurn } = await import("./engine");

const start = () => startTurn({ characterId: "c", conversationId: "conv", text: "今" });

beforeEach(() => {
  captured.budget = undefined;
  captured.burst = undefined;
  captured.relation = undefined;
  relationState.stored = "";
  relationState.keys = [];
  captured.model = undefined;
  modelNameState.names = undefined;
  captured.retrieveLoreEntries = undefined;
  captured.retrieveMemories = undefined;
  captured.memoryScopes = [];
  captured.storeOptions = undefined;
  loreState.scopes = [];
  loreState.entries = [];
  loreState.error = undefined;
  versionState.available = true;
  versionState.calls = [];
});

// 設定の行だけを返す最小の D1。reply_style 以外の列は行なし（既定値）で読ませる。
const dbWithReplyStyle = (replyStyle: string) => ({
  prepare: (sql: string) => ({
    bind: () => ({
      first: async () => (sql.includes("SELECT reply_style") ? { reply_style: replyStyle } : null),
    }),
  }),
});

describe("startTurn の返答スタイル（#436）", () => {
  it.each([
    ["burst", true],
    ["normal", undefined],
    ["choices", undefined],
  ])("設定が %s の時、グラフへ渡す burst は %s", async (replyStyle, expected) => {
    platform.env = { APP_ENV: "test", V2_FAKE_MODEL: "1", DB: dbWithReplyStyle(replyStyle) };
    await start();
    expect(captured.burst).toBe(expected);
  });
});

// safe_mode 以外の列は行なし（既定値）で読ませる最小の D1。
const dbWithSafeMode = (safeMode: number | null) => ({
  prepare: (sql: string) => ({
    bind: () => ({
      first: async () =>
        sql.includes("SELECT safe_mode") && safeMode !== null ? { safe_mode: safeMode } : null,
    }),
  }),
});

describe("startTurn のふたりの関係（#305）", () => {
  it.each([
    ["となりの部屋の住人", "となりの部屋の住人"],
    ["", undefined],
  ])("保存した値が %j の時、自分の会話から読んで %j を渡す", async (stored, expected) => {
    platform.env = { APP_ENV: "test", V2_FAKE_MODEL: "1" };
    relationState.stored = stored;
    await start();
    expect(relationState.keys).toEqual([{ id: "conv", userId: "local", characterId: "c" }]);
    expect(captured.relation).toBe(expected);
  });
});

describe("startTurn のセーフモード（#345 #369）", () => {
  const SAFE_CHAIN = JSON.stringify([{ model: "safe/one" }]);
  const OPEN_CHAIN = JSON.stringify([{ model: "open/one" }]);
  const realModelEnv = (safeMode: number | null) => ({
    OPENROUTER_API_KEY: "test-key",
    V2_MODEL_CHAIN: OPEN_CHAIN,
    V2_SAFE_MODEL_CHAIN: SAFE_CHAIN,
    DB: dbWithSafeMode(safeMode),
  });

  it("設定がオンなら、心の声も載る生成グラフへ渡すモデル列がセーフ側だけになる", async () => {
    platform.env = realModelEnv(1);
    await start();
    expect(modelNameState.names).toEqual(["safe/one"]);
  });

  it("設定の行が無ければ、通常のモデル列を渡す", async () => {
    platform.env = realModelEnv(null);
    await start();
    expect(modelNameState.names).toEqual(["open/one"]);
  });

  it("設定がオフなら、通常のモデル列を渡す", async () => {
    platform.env = realModelEnv(0);
    await start();
    expect(modelNameState.names).toEqual(["open/one"]);
  });
});

describe("startTurn の履歴予算", () => {
  it.each([
    ["vars を持たない環境（env.staging など）", {}],
    ["空文字", { V2_HISTORY_CHARACTERS: "", V2_HISTORY_MESSAGES: "" }],
  ])("%s では既定値でターンを組める", async (_label, vars) => {
    platform.env = { APP_ENV: "test", V2_FAKE_MODEL: "1", ...vars };
    await start();
    expect({ ...DEFAULT_CONTEXT_BUDGET, ...captured.budget }).toEqual(DEFAULT_CONTEXT_BUDGET);
    expect(() => buildConversationContext([], "今", captured.budget)).not.toThrow();
  });

  it("履歴件数の窓が組み立て用の最小件数より小さい時は最小件数だけ読む", async () => {
    platform.env = {
      APP_ENV: "test",
      V2_FAKE_MODEL: "1",
      V2_HISTORY_MESSAGES: 6,
    };
    await start();
    expect(captured.storeOptions?.historyMessageLimit).toBe(12);
  });

  it("履歴件数の窓が組み立て用の最小件数より大きい時はその件数だけ読む", async () => {
    platform.env = {
      APP_ENV: "test",
      V2_FAKE_MODEL: "1",
      V2_HISTORY_MESSAGES: 20,
    };
    await start();
    expect(captured.storeOptions?.historyMessageLimit).toBe(20);
  });

  it("wrangler.jsonc の数値をそのまま使う", async () => {
    platform.env = {
      APP_ENV: "test",
      V2_FAKE_MODEL: "1",
      V2_HISTORY_CHARACTERS: 300,
      V2_HISTORY_MESSAGES: 6,
    };
    await start();
    expect(captured.budget).toEqual({ historyCharacters: 300, historyMessages: 6 });
  });

  it("fixed conversation の版が欠落していれば最新 character へフォールバックしない", async () => {
    platform.env = { APP_ENV: "test", V2_FAKE_MODEL: "1" };
    versionState.available = false;
    await expect(start()).rejects.toBeInstanceOf(CharacterNotFoundError);
    expect(versionState.calls).toEqual(["ensure-current", "pin-conversation", "load-pinned"]);
  });

  it("資料の取得は local user × 対象キャラで絞り、当たった語だけを資料形で返す (#380)", async () => {
    platform.env = { APP_ENV: "test", V2_FAKE_MODEL: "1" };
    loreState.entries = [
      {
        id: "lore-1",
        keyword: "王都",
        content: "城壁の都",
        createdAt: 1,
        updatedAt: 1,
      },
    ];
    await start();
    const entries = await captured.retrieveLoreEntries?.("王都へ着いた");
    expect(loreState.scopes).toEqual([{ userId: "local", characterId: "c" }]);
    expect(entries).toEqual([{ id: "lore-1", content: "【王都】城壁の都" }]);
    expect(await captured.retrieveLoreEntries?.("宿を探す")).toEqual([]);
  });

  it("記憶の検索は検索箱の上限の 50 件を topK に渡す (#355)", async () => {
    platform.env = { APP_ENV: "test", V2_FAKE_MODEL: "1" };
    await start();
    await captured.retrieveMemories?.("conv", "今");
    expect(captured.memoryScopes).toEqual([expect.objectContaining({ topK: 50 })]);
  });

  it("資料の読み取りに失敗しても空の資料で返答生成へ進める (#380)", async () => {
    platform.env = { APP_ENV: "test", V2_FAKE_MODEL: "1" };
    loreState.error = new Error("d1 read failed");
    await start();
    expect(await captured.retrieveLoreEntries?.("王都へ着いた")).toEqual([]);
  });

  it("pins the conversation version before creating the generation graph", async () => {
    platform.env = { APP_ENV: "test", V2_FAKE_MODEL: "1" };
    await start();
    expect(versionState.calls).toEqual([
      "ensure-current",
      "pin-conversation",
      "load-pinned",
      "create-graph",
    ]);
  });
});

describe("V2_FAKE_RESPONSE", () => {
  it("JSON の文字列配列なら、その並びのまま複数の返事を持つ", async () => {
    platform.env = {
      APP_ENV: "test",
      V2_FAKE_MODEL: "1",
      V2_FAKE_RESPONSE: JSON.stringify(["一つ目の返事", "二つ目の返事"]),
    };
    await start();
    expect(captured.model?.responses).toEqual(["一つ目の返事", "二つ目の返事"]);
  });

  it("配列で始まらない値は 1 本の本文として扱う", async () => {
    platform.env = {
      APP_ENV: "test",
      V2_FAKE_MODEL: "1",
      V2_FAKE_RESPONSE: "固定の返事",
    };
    await start();
    expect(captured.model?.responses).toEqual(["固定の返事"]);
  });

  it("壊れた JSON の配列風は 1 本の本文として扱う", async () => {
    platform.env = {
      APP_ENV: "test",
      V2_FAKE_MODEL: "1",
      V2_FAKE_RESPONSE: '["壊れた',
    };
    await start();
    expect(captured.model?.responses).toEqual(['["壊れた']);
  });

  it("文字列以外を含む配列は 1 本の本文として扱う", async () => {
    platform.env = {
      APP_ENV: "test",
      V2_FAKE_MODEL: "1",
      V2_FAKE_RESPONSE: '["返事", 42]',
    };
    await start();
    expect(captured.model?.responses).toEqual(['["返事", 42]']);
  });

  it("未設定なら、組み立て中のターン番号で既定の返事を選ぶ（2 ターン目が反復で落ちんように）", async () => {
    platform.env = { APP_ENV: "test", V2_FAKE_MODEL: "1" };
    await startTurn({ characterId: "c", conversationId: "conv", text: "今", expectedTurn: 1 });
    const first = captured.model?.responses;
    await startTurn({ characterId: "c", conversationId: "conv", text: "次", expectedTurn: 2 });
    const second = captured.model?.responses;
    expect(first).toHaveLength(1);
    expect(second).toHaveLength(1);
    expect(second).not.toEqual(first);
  });

  it("未設定なら既定の固定応答 1 本", async () => {
    platform.env = { APP_ENV: "test", V2_FAKE_MODEL: "1" };
    await start();
    expect(captured.model?.responses).toHaveLength(1);
    expect(captured.model?.responses?.[0]).toContain("<response>");
  });
});
