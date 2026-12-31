// @vitest-environment node
import { DEFAULT_CONTEXT_BUDGET } from "@v2/engine";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MAX_MESSAGE_LENGTH } from "../lib/chat-limits";

import type * as V2Db from "@v2/db";

import type * as Engine from "./engine";
import type { JobPeek } from "./chat-room";

const submit = vi.hoisted(() => vi.fn());
const usageLimit = vi.hoisted(() => vi.fn(async () => ({ allowed: true, limit: 300, used: 0 })));
const platform = vi.hoisted(() => ({ env: {} as Record<string, unknown> }));
const roomStop = vi.hoisted(() => vi.fn());
const roomPeek = vi.hoisted(() => vi.fn(async (): Promise<JobPeek | null> => null));
const roomWaitEvents = vi.hoisted(() => vi.fn());
const roomWake = vi.hoisted(() => vi.fn(async () => undefined));
const truncate = vi.hoisted(() => vi.fn());
const deleteVectors = vi.hoisted(() => vi.fn(async () => undefined));
const loadHistory = vi.hoisted(() =>
  vi.fn(async () => ({ conversationId: "conv", turn: 1, history: [] })),
);
const loadTurnState = vi.hoisted(() => vi.fn(async () => ({ exists: true, turn: 1 })));

const clearRewound = vi.hoisted(() => vi.fn(async () => undefined));

vi.mock("./platform", () => ({ getPlatform: async () => platform }));
vi.mock("./usage-limit", () => ({ checkDailyTurnLimit: usageLimit }));
vi.mock("./memory-reset", () => ({ deleteMemoryVectors: deleteVectors }));
vi.mock("@v2/db", async (importOriginal) => ({
  ...(await importOriginal<typeof V2Db>()),
  createDb: () => ({}),
  clearRewoundFrom: clearRewound,
  truncateAssistantReply: truncate,
}));
vi.mock("./engine", async (importOriginal) => ({
  ...(await importOriginal<typeof Engine>()),
  loadConversationTurnState: loadTurnState,
  loadHistory,
}));

const { handleChatRequest, handleHistoryRequest, handleStopRequest } = await import("./api-chat");

const post = (extra: Record<string, unknown> = {}) =>
  handleChatRequest(
    "c",
    new Request("https://example.com/api/chat/c", {
      method: "POST",
      body: JSON.stringify({ conversationId: "conv", requestId: "r1", text: "今", ...extra }),
    }),
  );

const stop = (shownSeq: number | null = null) =>
  handleStopRequest(
    "c",
    new Request("https://example.com/api/chat/c/stop", {
      method: "POST",
      body: JSON.stringify({ conversationId: "conv", requestId: "r1", shownSeq }),
    }),
  );

beforeEach(() => {
  submit.mockReset();
  submit.mockResolvedValue({ status: "busy", requestId: "r1" });
  usageLimit.mockClear();
  usageLimit.mockResolvedValue({ allowed: true, limit: 300, used: 0 });
  roomStop.mockReset();
  roomPeek.mockReset();
  roomPeek.mockResolvedValue(null);
  roomWake.mockClear();
  truncate.mockReset();
  deleteVectors.mockClear();
  clearRewound.mockClear();
  loadHistory.mockClear();
  loadHistory.mockResolvedValue({ conversationId: "conv", turn: 1, history: [] });
  loadTurnState.mockClear();
  loadTurnState.mockResolvedValue({ exists: true, turn: 1 });
});

const envWith = (vars: Record<string, unknown>) => ({
  CHAT_ROOMS: {
    getByName: () => ({
      submit,
      // 使いすぎ止めの前に「部屋に同じ受付が在るか」、busy の返事に「走っとる受付」を聞く口。
      peek: roomPeek,
      current: vi.fn(async () => null),
      stop: roomStop,
      wake: roomWake,
      waitEvents: roomWaitEvents,
    }),
  },
  ...vars,
});

describe("GET /api/chat/:id/history のページ指定", () => {
  it("beforeTurn と fromTurn を履歴の読込へ渡す", async () => {
    platform.env = envWith({});

    const before = await handleHistoryRequest(
      "c",
      new Request("https://example.com/api/chat/c/history?conversationId=conv&beforeTurn=3"),
    );
    expect(before.status).toBe(200);
    expect(loadHistory).toHaveBeenLastCalledWith({
      characterId: "c",
      conversationId: "conv",
      beforeTurn: 3,
    });

    const from = await handleHistoryRequest(
      "c",
      new Request("https://example.com/api/chat/c/history?conversationId=conv&fromTurn=2"),
    );
    expect(from.status).toBe(200);
    expect(loadHistory).toHaveBeenLastCalledWith({
      characterId: "c",
      conversationId: "conv",
      fromTurn: 2,
    });
  });

  it("ページ指定は正の整数だけを受け、beforeTurn と fromTurn の同時指定は拒否する", async () => {
    platform.env = envWith({});

    for (const query of ["beforeTurn=0", "fromTurn=abc", "beforeTurn=3&fromTurn=2"]) {
      const response = await handleHistoryRequest(
        "c",
        new Request(`https://example.com/api/chat/c/history?conversationId=conv&${query}`),
      );
      expect(response.status).toBe(400);
    }
    expect(loadHistory).not.toHaveBeenCalled();
  });
});

describe("POST /api/chat の履歴予算設定", () => {
  it.each([
    ["V2_HISTORY_CHARACTERS", "abc"],
    ["V2_HISTORY_MESSAGES", "-1"],
    ["V2_SUMMARY_CHARACTERS", "1.5"],
  ])("不正な値 %s=%s では受け付けず、ジョブを積まずに設定エラーを返す", async (name, value) => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    platform.env = envWith({ [name]: value });
    const response = await post();
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ message: "サーバー設定に誤りがあります。" });
    expect(submit).not.toHaveBeenCalled();
    // 記録は出来事と例外クラス名だけ。設定の誤りを説明する例外の message は出さん。
    const logged = error.mock.calls.flat().join(" ");
    expect(JSON.parse(String(error.mock.calls[0]?.[0]))).toMatchObject({
      event: "context_budget_config_invalid",
      reason: "unexpected:ContextBudgetConfigError",
    });
    expect(logged).not.toContain(name);
    error.mockRestore();
  });

  it("未設定なら既定値のままジョブを受け付ける", async () => {
    platform.env = envWith({});
    await post();
    expect(submit).toHaveBeenCalledOnce();
  });
});

describe("POST /api/chat のストーリー連携（#371）", () => {
  const dbWith = (story: unknown, conversation: unknown) => {
    const binds = { conversation: [] as unknown[], story: [] as unknown[] };
    return {
      binds,
      prepare: (sql: string) => ({
        bind: (...values: unknown[]) => {
          if (sql.includes("FROM v2_story")) binds.story = values;
          else binds.conversation = values;
          return {
            first: async () => (sql.includes("FROM v2_story") ? story : conversation),
          };
        },
      }),
    };
  };

  it("自分のストーリーなら会話作成の受付へ storyId を渡す", async () => {
    const db = dbWith({ user_id: "local", character_id: "c" }, null);
    platform.env = envWith({ DB: db });
    submit.mockResolvedValue({ status: "busy", requestId: "r1" });
    const response = await post({ storyId: "story1" });
    expect(response.status).toBe(409);
    expect(db.binds.conversation).toEqual(["conv"]);
    expect(db.binds.story).toEqual(["story1"]);
    expect(submit).toHaveBeenCalledWith(expect.objectContaining({ storyId: "story1" }));
  });

  it.each([
    ["存在しない", null],
    ["他人の", { user_id: "other", character_id: "c" }],
  ])("%sストーリーは404で受け付けない", async (_label, story) => {
    platform.env = envWith({ DB: dbWith(story, null) });
    const response = await post({ storyId: "missing" });
    expect(response.status).toBe(404);
    expect(submit).not.toHaveBeenCalled();
  });

  it("別キャラのストーリーは400で受け付けない", async () => {
    platform.env = envWith({
      DB: dbWith({ user_id: "local", character_id: "other" }, null),
    });
    const response = await post({ storyId: "story1" });
    expect(response.status).toBe(400);
    expect(submit).not.toHaveBeenCalled();
  });

  it("既存会話では入力よりDBの結び付きを優先する", async () => {
    const db = dbWith(null, { story_id: "other-story" });
    platform.env = envWith({ DB: db });
    submit.mockResolvedValue({ status: "busy", requestId: "r1" });
    const response = await post({ storyId: "story1" });
    expect(response.status).toBe(409);
    expect(db.binds.conversation).toEqual(["conv"]);
    expect(db.binds.story).toEqual([]);
    expect(submit).toHaveBeenCalledWith(expect.objectContaining({ storyId: "other-story" }));
  });

  it("結んだストーリーが消えた既存会話では後続送信を止めない", async () => {
    const db = dbWith(null, { story_id: null });
    platform.env = envWith({ DB: db });
    submit.mockResolvedValue({ status: "busy", requestId: "r1" });
    const response = await post({ storyId: "deleted-story" });
    expect(response.status).toBe(409);
    expect(db.binds.conversation).toEqual(["conv"]);
    expect(db.binds.story).toEqual([]);
    expect(submit).toHaveBeenCalledWith(expect.objectContaining({ storyId: undefined }));
  });
});

describe("done の配信（#195）", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  // 開き直しで再生された done も、サーバが「配った瞬間」の時刻を付けて経過を画面に出させる。
  // 端末の時計は使わんので、保存から何分たったかがずれずに伝わる。
  it("保存済みの done には配る時のサーバ時刻 serverNow が付き、保存はされん", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(2_000_000);
    const stored = {
      type: "done",
      conversationId: "conv",
      turn: 1,
      generationId: null,
      sendAt: [0, 500],
      savedAt: 1_880_000,
    };
    roomWaitEvents.mockResolvedValueOnce({
      events: [{ id: 1, event: stored }],
      status: "succeeded",
      hasMore: false,
    });
    submit.mockResolvedValue({ status: "accepted", requestId: "r1", created: false });
    platform.env = envWith({});
    const body = await (await post()).text();
    vi.useRealTimers();
    const data = body.split("\n").find((line) => line.startsWith("data:"));
    expect(JSON.parse(String(data).slice(5))).toMatchObject({
      sendAt: [0, 500],
      savedAt: 1_880_000,
      serverNow: 2_000_000,
    });
    expect(stored).not.toHaveProperty("serverNow");
  });

  it("生成の途中から流れてくる done にも、その時点のサーバ時刻 serverNow が付く", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(5_000_000);
    const chunk = { type: "token", text: "こん" };
    const liveDone = {
      type: "done",
      conversationId: "conv",
      turn: 1,
      generationId: null,
      sendAt: [0, 700],
      savedAt: 5_000_000,
    };
    // 1 回目は生成中の出来事だけ、2 回目で終わりの done が届く（ライブの待ちを再現）。
    roomWaitEvents
      .mockImplementationOnce(async () => ({
        events: [{ id: 1, event: chunk }],
        status: "running",
        hasMore: false,
      }))
      .mockImplementationOnce(async () => {
        vi.setSystemTime(5_000_400);
        return { events: [{ id: 2, event: liveDone }], status: "succeeded", hasMore: false };
      });
    submit.mockResolvedValue({ status: "accepted", requestId: "r1", created: true });
    platform.env = envWith({});
    const body = await (await post()).text();
    const doneLine = body
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => JSON.parse(line.slice(5)))
      .find((data) => data.sendAt !== undefined);
    expect(doneLine).toMatchObject({ sendAt: [0, 700], savedAt: 5_000_000, serverNow: 5_000_400 });
    expect(liveDone).not.toHaveProperty("serverNow");
  });
});

describe("送信文の上限", () => {
  // 画面・API・model へ渡す文脈の 3 か所で上限がずれると、どこかで受けた文が後ろで弾かれる。
  it("画面と API の上限は、model へ渡す現在の発言の予算と同じ", () => {
    expect(MAX_MESSAGE_LENGTH).toBe(DEFAULT_CONTEXT_BUDGET.currentMessageCharacters);
  });

  it.each([
    [20_000, 200],
    [20_001, 400],
  ])("%i 文字の発言は %i", async (length, status) => {
    submit.mockResolvedValue({ status: "accepted", requestId: "r1", created: true });
    platform.env = envWith({});
    const response = await post({ text: "あ".repeat(length) });
    expect(response.status).toBe(status);
  });
});

describe("戻した位置と次の送信（#311）", () => {
  it.each([
    ["新しい受付は戻した位置を消す", { status: "accepted", created: true }, 1],
    ["再接続は消さない", { status: "accepted", created: false }, 0],
    ["受け付けられない送信は消さない", { status: "busy", created: false }, 0],
  ])("%s", async (_name, receipt, calls) => {
    submit.mockResolvedValue({ requestId: "r1", ...receipt });
    roomWaitEvents.mockResolvedValue({ events: [], status: "succeeded", hasMore: false });
    platform.env = envWith({});
    await post();
    expect(clearRewound).toHaveBeenCalledTimes(calls);
  });

  it("受け付けた後で消去に失敗しても、返事は流す", async () => {
    submit.mockResolvedValue({ requestId: "r1", status: "accepted", created: true });
    roomWaitEvents.mockResolvedValue({ events: [], status: "succeeded", hasMore: false });
    clearRewound.mockRejectedValueOnce(new Error("D1_ERROR"));
    platform.env = envWith({});
    expect((await post()).status).toBe(200);
  });
});

describe("使いすぎ止め", () => {
  it("上限に達したら 429 で理由を返し、ジョブは積まれん", async () => {
    usageLimit.mockResolvedValue({ allowed: false, limit: 300, used: 300 });
    platform.env = envWith({});
    const response = await post();
    expect(response.status).toBe(429);
    expect(submit).not.toHaveBeenCalled();
    expect(await response.json()).toMatchObject({
      code: "daily_limit",
      message: expect.stringContaining("300"),
    });
  });

  it("上限未満なら受け付ける", async () => {
    usageLimit.mockResolvedValue({ allowed: true, limit: 300, used: 299 });
    platform.env = envWith({});
    await post();
    expect(submit).toHaveBeenCalledOnce();
  });
});

// T-1: 部屋の返事をそのまま画面へ写す。missing は 404、already_failed は failed。
describe("POST /api/chat/:id/stop の部屋の返事の写し方（T-1）", () => {
  it.each([
    ["stopped", "stopped"],
    ["already_failed", "failed"],
  ])("部屋が %s と答えたら outcome %s を返す", async (roomOutcome, outcome) => {
    platform.env = envWith({});
    // peek null の道は「印を書く stop」と「結果を聞く stop」の 2 回呼ばれる。
    roomStop.mockResolvedValue({ outcome: roomOutcome, turn: 2 });
    const response = await stop();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ outcome, turn: 2 });
    expect(roomStop).toHaveBeenCalledWith("r1");
    expect(truncate).not.toHaveBeenCalled();
  });

  it("部屋に受付が無い（missing）なら 404 で、後処理は呼ばん", async () => {
    platform.env = envWith({});
    roomStop.mockResolvedValue({ outcome: "missing", turn: null });
    const response = await stop();
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ code: "missing" });
    expect(truncate).not.toHaveBeenCalled();
    expect(roomWake).not.toHaveBeenCalled();
  });
});

// T-2: 送信の受付が保存済みだった場合だけ切り詰める。切れた時だけ記憶を戻して部屋を起こす。
describe("POST /api/chat/:id/stop の保存済みの後片付け（T-2）", () => {
  it("send が保存済みで画面に出てない塊があるなら切り詰め、記憶を pending へ戻して部屋を起こす", async () => {
    platform.env = envWith({});
    roomPeek.mockResolvedValue({
      requestId: "r1",
      status: "succeeded",
      turn: 2,
      kind: "send",
      failureCode: null,
    });
    roomStop.mockResolvedValue({ outcome: "already_saved", turn: 2 });
    truncate.mockResolvedValue({ truncated: true, removedMemories: [{ id: "mem-1" }] });
    const response = await stop(1);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ outcome: "truncated", turn: 2 });
    expect(truncate).toHaveBeenCalledOnce();
    expect(deleteVectors).toHaveBeenCalledOnce();
    expect(roomWake).toHaveBeenCalledOnce();
  });

  it("送った塊が全部画面に出てるなら saved のまま、記憶の後処理も起こしも要らん", async () => {
    platform.env = envWith({});
    roomPeek.mockResolvedValue({
      requestId: "r1",
      status: "succeeded",
      turn: 2,
      kind: "send",
      failureCode: null,
    });
    roomStop.mockResolvedValue({ outcome: "already_saved", turn: 2 });
    truncate.mockResolvedValue({ truncated: false, removedMemories: [] });
    const response = await stop();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ outcome: "saved", turn: 2 });
    expect(deleteVectors).not.toHaveBeenCalled();
    expect(roomWake).not.toHaveBeenCalled();
  });

  it("再生成の受付が保存済みなら触らず saved を返す", async () => {
    platform.env = envWith({});
    roomPeek.mockResolvedValue({
      requestId: "r1",
      status: "succeeded",
      turn: 2,
      kind: "regenerate",
      failureCode: null,
    });
    roomStop.mockResolvedValue({ outcome: "already_saved", turn: 2 });
    const response = await stop();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ outcome: "saved", turn: 2 });
    expect(truncate).not.toHaveBeenCalled();
  });

  it("切り詰め自体に失敗したら 503 で、止めた事実は隠さん", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    platform.env = envWith({});
    roomPeek.mockResolvedValue({
      requestId: "r1",
      status: "succeeded",
      turn: 2,
      kind: "send",
      failureCode: null,
    });
    roomStop.mockResolvedValue({ outcome: "already_saved", turn: 2 });
    truncate.mockRejectedValue(new Error("d1 down"));
    const response = await stop();
    expect(response.status).toBe(503);
    expect(roomWake).not.toHaveBeenCalled();
    error.mockRestore();
  });
});

// T-3: 境界と入力の検証。他人の会話は 404、shownSeq の不正は 400。
describe("POST /api/chat/:id/stop の境界と入力（T-3）", () => {
  it("URL のキャラと会話が噛み合わんなら 404 で、部屋も D1 も呼ばん", async () => {
    const { ConversationAccessError } = await import("@v2/db");
    loadTurnState.mockRejectedValue(new ConversationAccessError());
    platform.env = envWith({});
    const response = await stop();
    expect(response.status).toBe(404);
    expect(roomStop).not.toHaveBeenCalled();
    expect(truncate).not.toHaveBeenCalled();
  });

  it.each([["-1"], ["1.5"]])("shownSeq が %s なら 400 で、部屋は呼ばん", async (value) => {
    platform.env = envWith({});
    const response = await stop(Number(value));
    expect(response.status).toBe(400);
    expect(roomStop).not.toHaveBeenCalled();
  });
});
