// @vitest-environment node
// ChatRoom を本物の engine・D1（ローカル Miniflare）で回す。差し替えるのはモデルと
// Durable Object の器（storage.sql を node:sqlite で持つ）だけ。画面が見る結果
// （job の状態・配る事象・D1 から読み直す履歴）を通しで確かめる。
import { DatabaseSync } from "node:sqlite";

import { FakeListChatModel } from "@langchain/core/utils/testing";
import { fakeResponsesFromEnv } from "@v2/engine";
import { PROMPT_VERSION } from "@v2/prompt";
import {
  createDb,
  ensureConversationVersion,
  ensureCurrentVersion,
  loadCharacter,
  v2MessageTable,
} from "@v2/db";
import { judgeChunk, extractVoice } from "@v2/judge";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { openLocalD1, type LocalD1 } from "../../../../packages/db/src/test/local-d1";

import type { ChatSseEvent } from "../lib/sse-events";
import type * as EngineModule from "@v2/engine";

const VALID_REPLY =
  "<response><action>窓辺から振り向いて、湯気の立つ湯呑みを差し出す。</action><dialogue>おかえり。寒かったでしょ、先に温まって。</dialogue><inner>声を聞けただけで肩の力が抜けた。</inner></response>";

const SECOND_REPLY =
  "<response><action>マフラーをほどいて、隣の椅子をそっと引いた。</action><dialogue>座って。今日あったこと、全部聞かせてよ。</dialogue><inner>帰ってきてくれて、ほんまに嬉しい。</inner></response>";
const THIRD_REPLY =
  "<response><action>湯呑みを両手で包んで、柔らかく目を細めた。</action><dialogue>慌てんでいいよ。順番に話してくれたら、ちゃんと聞くから。</dialogue><inner>ここでは急がせんでいい。そう伝えたい。</inner></response>";

const replyFor = (turn: number) => fakeResponsesFromEnv({}, turn)[0] ?? VALID_REPLY;

const unlockReply = (candidateId: string) =>
  `<response><action>窓辺から振り向いて、湯気の立つ湯呑みを差し出す。</action><dialogue>おかえり。約束の話、覚えててくれたんやね。</dialogue><inner>ずっと隠してたことを話す覚悟がようやくできた。</inner><unlock id="${candidateId}"/><unlock id="unknown"/><unlock id="already"/></response>`;

const platform = vi.hoisted(() => ({ env: {} as Record<string, unknown> }));
const replies = vi.hoisted(() => ({ queue: [] as string[][], calls: 0, log: [] as string[] }));

vi.mock("cloudflare:workers", () => ({
  waitUntil: (job: Promise<unknown>) => void job.catch(() => undefined),
  DurableObject: class {
    protected ctx: unknown;
    protected env: unknown;
    constructor(ctx: unknown, env: unknown) {
      this.ctx = ctx;
      this.env = env;
    }
  },
  env: {},
}));

vi.mock("./platform", () => ({
  getPlatform: async () => ({ env: platform.env }),
}));

// 要約の係（RIT-72）は差し替える。既定はすぐ済む idle。止まらん要約・失敗の再現は
// summary.impl へ試験ごとに仕込む。
const summary = vi.hoisted(() => ({
  calls: 0,
  impl: undefined as
    | ((input: { signal?: AbortSignal; conversationId: string }) => Promise<string>)
    | undefined,
}));

vi.mock("./summary-runner", () => ({
  summarizeConversation: async (
    _env: unknown,
    input: { signal?: AbortSignal; conversationId: string },
  ) => {
    summary.calls += 1;
    if (summary.impl) return summary.impl(input);
    return "idle";
  },
}));

vi.mock("@v2/engine", async (importOriginal) => {
  const original = await importOriginal<typeof EngineModule>();
  return {
    ...original,
    // startTurn 1 回ごとに 1 つ作られる。続きの書き足し（invoke）も同じ並びから取る。
    // RIT-102 でモデル取得はチェーン経由になったのでチェーンごと差し替える。
    createModelChain: (): EngineModule.ModelCandidate[] => {
      replies.calls += 1;
      replies.log.push("generate");
      const responses = replies.queue.shift() ?? [""];
      return [{ name: "fake", model: new FakeListChatModel({ responses }) }];
    },
  };
});

const { ChatRoom } = await import("./chat-room");
const { consumeMemoryJobs } = await import("./memory-queue");
const { LOCAL_USER_ID } = await import("./identity");
const { loadHistory } = await import("./engine");
const { handleChatRequest, handleHistoryRequest, handleWithdrawRequest } =
  await import("./api-chat");
const { handleBranchAction } = await import("./api-branch");

const HistoryBodySchema = z
  .object({ turn: z.number(), storedTurn: z.unknown().optional() })
  .passthrough();
const historyBody = async (response: Response) => HistoryBodySchema.parse(await response.json());

type SqlValue = string | number | null;

// Durable Object の SQLite storage と同じ呼び口だけを持つ器。
const createDurableState = () => {
  const sqlite = new DatabaseSync(":memory:");
  const alarms: number[] = [];
  // 予約中の alarm の時刻。storage の alarm は 1 本だけなので、上書き・取り消しを真似る。
  let scheduled: number | null = null;
  return {
    sqlite,
    alarms,
    storage: {
      sql: {
        exec: <T>(query: string, ...bindings: SqlValue[]) => {
          const rows = sqlite.prepare(query).all(...bindings) as T[];
          return { toArray: () => rows };
        },
      },
      transactionSync: <T>(callback: () => T): T => {
        sqlite.exec("BEGIN");
        try {
          const result = callback();
          sqlite.exec("COMMIT");
          return result;
        } catch (error) {
          sqlite.exec("ROLLBACK");
          throw error;
        }
      },
      setAlarm: async (at: number) => {
        scheduled = at;
        alarms.push(at);
      },
      getAlarm: async () => scheduled,
      deleteAlarm: async () => {
        scheduled = null;
      },
    },
    waitUntil: (promise: Promise<unknown>) => void promise.catch(() => undefined),
  };
};

let state: ReturnType<typeof createDurableState>;

// 履歴は 1 回の batch か、v2_message を読む 1 つの select で読む。どちらでも、その読み込みが
// 済んだ所で 1 回だけ onRead を走らせる D1 を作る（受付と alarm の競り合いを再現する）。
const interruptAfterHistoryRead = (d1: D1Database, onRead: () => Promise<void>) => {
  const progress = { armed: true };
  const interrupt = async <T>(result: T): Promise<T> => {
    if (progress.armed) {
      progress.armed = false;
      await onRead();
    }
    return result;
  };
  const watch = (statement: D1PreparedStatement, query: string): D1PreparedStatement =>
    new Proxy(statement, {
      get(target, property) {
        const value = Reflect.get(target, property, target);
        if (typeof value !== "function") return value;
        if (property === "bind")
          return (...values: unknown[]) => watch(target.bind(...values), query);
        if (
          ["all", "raw", "first"].includes(String(property)) &&
          /from\s+(?:"v2_message"|v2_message)/i.test(query)
        )
          return async (...args: unknown[]) => interrupt(await value.apply(target, args));
        return value.bind(target);
      },
    });
  const db = new Proxy(d1, {
    get(target, property) {
      if (property === "batch")
        return async (statements: D1PreparedStatement[]) =>
          interrupt(await target.batch(statements));
      if (property === "prepare") return (query: string) => watch(target.prepare(query), query);
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return { db, state: progress };
};

// 受付が読む SQL を記録する。send 系の処理は D1 を毎回新しく引くので、
// 部屋へ渡す DB だけを差し替えれば実装を触らず SELECT 列を確かめられる。
const recordMessageQueries = (d1: D1Database) => {
  const queries: string[] = [];
  const db = new Proxy(d1, {
    get(target, property) {
      if (property === "prepare") {
        return (query: string) => {
          if (/from\s+(?:"v2_message"|v2_message)/i.test(query)) queries.push(query);
          return target.prepare(query);
        };
      }
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return { db, queries };
};

const isMessageReadQuery = (query: string): boolean =>
  /^\s*(select|with)\b/i.test(query) &&
  /\b(from|join)\s+(?:"v2_message"|v2_message)(?![\w$])/i.test(query);

const rowsReadFromMeta = (result: unknown): number | null => {
  if (typeof result !== "object" || result === null || !("meta" in result)) return null;
  const meta = (result as { meta?: unknown }).meta;
  if (typeof meta !== "object" || meta === null || !("rows_read" in meta)) return null;
  const rowsRead = (meta as { rows_read?: unknown }).rows_read;
  return typeof rowsRead === "number" ? rowsRead : null;
};

const returnedRowCount = (result: unknown): number => {
  if (Array.isArray(result)) return result.length;
  if (typeof result !== "object" || result === null || !("results" in result))
    return result ? 1 : 0;
  const rows = (result as { results?: unknown }).results;
  return Array.isArray(rows) ? rows.length : 0;
};

// D1 の meta.rows_read は raw()/first() では返らない。SELECT だけを同じ引数で
// all() に流し直して読み取り行数を取る。書き込みは二重に実行しない。
const measureMessageRowsRead = (d1: D1Database) => {
  let rowsRead = 0;
  const statementInfo = new WeakMap<object, { query: string; bindings: unknown[] }>();
  const addRowsRead = (result: unknown) => {
    rowsRead += rowsReadFromMeta(result) ?? returnedRowCount(result);
  };
  const meterRawResult = async (query: string, bindings: unknown[]) => {
    const meter = await d1
      .prepare(query)
      .bind(...bindings)
      .all();
    addRowsRead(meter);
  };
  const watch = (
    statement: D1PreparedStatement,
    query: string,
    bindings: unknown[],
  ): D1PreparedStatement => {
    const proxied = new Proxy(statement, {
      get(target, property) {
        const value = Reflect.get(target, property, target);
        if (property === "bind" && typeof value === "function") {
          return (...nextBindings: unknown[]) => {
            const bound = value.apply(target, nextBindings) as D1PreparedStatement;
            return watch(bound, query, nextBindings);
          };
        }
        if (
          (property === "all" || property === "raw" || property === "first") &&
          typeof value === "function"
        ) {
          return async (...args: unknown[]) => {
            const result = await value.apply(target, args);
            if (isMessageReadQuery(query)) {
              if (property === "all") addRowsRead(result);
              else await meterRawResult(query, bindings);
            }
            return result;
          };
        }
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    statementInfo.set(proxied, { query, bindings });
    return proxied;
  };
  const db = new Proxy(d1, {
    get(target, property) {
      if (property === "prepare") {
        return (query: string) => watch(target.prepare(query), query, []);
      }
      if (property === "batch") {
        return async (statements: D1PreparedStatement[]) => {
          const results = await target.batch(statements);
          results.forEach((result, index) => {
            const info = statementInfo.get(statements[index]);
            if (info && isMessageReadQuery(info.query)) addRowsRead(result);
          });
          return results;
        };
      }
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return { db, rowsRead: () => rowsRead };
};

describe("ChatRoom", () => {
  let local: LocalD1;
  let characterId: string;
  const conversationIds: string[] = [];

  const newRoom = (env: Record<string, unknown> = {}) => {
    platform.env = { DB: local.d1, APP_ENV: "test", ...env };
    state = createDurableState();
    return new ChatRoom(
      state as unknown as DurableObjectState,
      platform.env as unknown as Cloudflare.Env,
    );
  };

  const newConversation = (): string => {
    const id = `chat-room-test-${crypto.randomUUID()}`;
    conversationIds.push(id);
    return id;
  };

  beforeAll(async () => {
    local = await openLocalD1();
    const { results: rows } = await local.d1
      .prepare("SELECT id FROM character ORDER BY display_order, created_at")
      .all<{ id: string }>();
    for (const row of rows) {
      const { ok } = await loadCharacter(createDb(local.d1), row.id);
      if (ok) {
        characterId = row.id;
        break;
      }
    }
    if (!characterId) throw new Error("ローカル D1 に読める character が無い");
  }, 120_000);

  beforeEach(() => {
    replies.queue = [];
    replies.calls = 0;
    summary.calls = 0;
    summary.impl = undefined;
  });

  afterAll(async () => {
    // 子の表から消す（v2_chunk → v2_message → … → v2_conversation の FK 順）。
    for (const id of conversationIds) {
      await local.d1.batch([
        local.d1.prepare("DELETE FROM v2_memory WHERE conversation_id = ?").bind(id),
        local.d1
          .prepare(
            "DELETE FROM v2_chunk WHERE message_id IN (SELECT id FROM v2_message WHERE conversation_id = ?)",
          )
          .bind(id),
        local.d1.prepare("DELETE FROM v2_message WHERE conversation_id = ?").bind(id),
        local.d1.prepare("DELETE FROM v2_ledger WHERE conversation_id = ?").bind(id),
        local.d1.prepare("DELETE FROM v2_generation WHERE conversation_id = ?").bind(id),
        local.d1.prepare("DELETE FROM v2_conversation WHERE id = ?").bind(id),
      ]);
    }
    await local?.dispose();
  });

  async function submitAndRun(
    room: InstanceType<typeof ChatRoom>,
    input: {
      requestId: string;
      conversationId: string;
      text: string;
      storyId?: string;
      retry?: boolean;
    },
  ) {
    const receipt = await room.submit({ ...input, characterId });
    expect(receipt.status).toBe("accepted");
    await room.alarm();
    return room.readEvents(input.requestId, 0);
  }

  const seedConversation = async (turns: number): Promise<string> => {
    const conversationId = newConversation();
    const version = await ensureCurrentVersion(createDb(local.d1), characterId, LOCAL_USER_ID);
    if (!version) throw new Error("seed 用のキャラ版を作れない");
    await ensureConversationVersion(createDb(local.d1), {
      conversationId,
      userId: LOCAL_USER_ID,
      characterId,
      promptVersion: PROMPT_VERSION,
      versionId: version.versionId,
    });
    const now = Date.now();
    const rows = Array.from({ length: turns }, (_, index) => index + 1).flatMap((turn) => [
      {
        id: crypto.randomUUID(),
        conversationId,
        turn,
        role: "user" as const,
        content: `user ${turn}`,
        createdAt: now + turn * 2,
      },
      {
        id: crypto.randomUUID(),
        conversationId,
        turn,
        role: "assistant" as const,
        content: `assistant ${turn}`,
        createdAt: now + turn * 2 + 1,
      },
    ]);
    // D1 は 1 文に入る変数の数が狭い。件数を増やす seed なので小さく分ける。
    for (let index = 0; index < rows.length; index += 6) {
      await createDb(local.d1)
        .insert(v2MessageTable)
        .values(rows.slice(index, index + 6));
    }
    return conversationId;
  };

  it("戻した後に履歴を読み、次を送ると、戻した位置が消えて新しい返事が載る", async () => {
    const room = newRoom();
    const conversationId = await seedConversation(3);
    const history = async () => {
      const response = await handleHistoryRequest(
        characterId,
        new Request(`https://example.com/api/chat/c/history?conversationId=${conversationId}`),
      );
      return z
        .object({
          turn: z.number(),
          rewoundFrom: z.number().nullable(),
          history: z.array(z.object({ content: z.string() })),
        })
        .parse(await response.json());
    };
    const truncated = await handleBranchAction(
      characterId,
      new Request("https://example.com/api/chat/c/branch", {
        method: "POST",
        body: JSON.stringify({ action: "truncate", conversationId, fromTurn: 2 }),
      }),
    );
    expect(truncated.status).toBe(200);
    expect(await history()).toMatchObject({ turn: 2, rewoundFrom: 2 });

    replies.queue.push([VALID_REPLY]);
    platform.env = { ...platform.env, CHAT_ROOMS: { getByName: () => room } };
    const sent = await handleChatRequest(
      characterId,
      new Request(`https://example.com/api/chat/${characterId}`, {
        method: "POST",
        body: JSON.stringify({ conversationId, requestId: "req-rewound", text: "つづき" }),
      }),
    );
    expect(sent.status).toBe(200);
    await room.alarm();
    await sent.body?.cancel();

    const after = await history();
    expect(after).toMatchObject({ turn: 3, rewoundFrom: null });
    expect(after.history.map((row) => row.content)).toContain("つづき");
    expect(after.history.map((row) => row.content)).not.toContain("user 3");
  });

  it("storyId 付きの受付は jobs を通って会話の story_id まで届く", async () => {
    const storyId = `story-room-${crypto.randomUUID()}`;
    await local.d1
      .prepare(
        "INSERT INTO v2_story (id,user_id,character_id,title,worldview,created_at,updated_at) VALUES (?,?,?,?,?,?,?)",
      )
      .bind(storyId, LOCAL_USER_ID, characterId, "部屋試験", "", 1, 1)
      .run();
    const room = newRoom();
    const conversationId = newConversation();
    const requestId = `req-story-${crypto.randomUUID()}`;
    replies.queue.push([VALID_REPLY]);

    const result = await submitAndRun(room, {
      requestId,
      conversationId,
      text: "ただいま",
      storyId,
    });

    expect(result.status).toBe("succeeded");
    const job = state.sqlite.prepare("SELECT story_id FROM jobs WHERE id = ?").get(requestId) as
      | { story_id: string | null }
      | undefined;
    expect(job?.story_id).toBe(storyId);
    const conversation = await local.d1
      .prepare("SELECT story_id FROM v2_conversation WHERE id = ?")
      .bind(conversationId)
      .first<{ story_id: string | null }>();
    expect(conversation?.story_id).toBe(storyId);
  });

  it("保持期限を過ぎた完了受付の本文と返信イベントを消し、受付の識別子は残す", async () => {
    const room = newRoom({ V2_CHAT_ROOM_RETENTION_MS: "1000" });
    const conversationId = newConversation();
    const requestId = `req-retention-${crypto.randomUUID()}`;
    replies.queue.push([VALID_REPLY]);

    const result = await submitAndRun(room, {
      requestId,
      conversationId,
      text: "消える入力",
    });

    expect(result.status).toBe("succeeded");
    state.sqlite
      .prepare("UPDATE jobs SET finished_at = ? WHERE id = ?")
      .run(Date.now() - 2000, requestId);

    await room.alarm();

    const job = state.sqlite
      .prepare("SELECT text,digest,status,turn FROM jobs WHERE id = ?")
      .get(requestId) as { text: string; digest: string; status: string; turn: number } | undefined;
    expect(job).toMatchObject({ text: "", status: "succeeded", turn: 1 });
    expect(job?.digest).toMatch(/^[0-9a-f]{64}$/);
    const events = (
      state.sqlite
        .prepare("SELECT event FROM events WHERE job_id = ? ORDER BY id")
        .all(requestId) as {
        event: string;
      }[]
    ).map((row) => JSON.parse(row.event) as { type: string });
    expect(events.some((event) => event.type === "chunk")).toBe(false);
    expect(events.some((event) => event.type === "done")).toBe(true);
    expect(JSON.stringify(events)).not.toContain("消える入力");
    expect(JSON.stringify(events)).not.toContain("おかえり");

    const callsBeforeReconnect = replies.calls;
    const page = room.readEvents(requestId, 0);
    expect(page.events.some((item) => item.event.type === "chunk")).toBe(false);
    expect(replies.calls).toBe(callsBeforeReconnect);
    const history = await loadHistory({ characterId, conversationId });
    expect(history.history.some((message) => message.content.includes("消える入力"))).toBe(true);
    expect(history.history.some((message) => message.content.includes("おかえり"))).toBe(true);
  });

  it("完了した受付を掃除した後、同じ受付番号で再度 submit しても返信を作り直さない", async () => {
    // 端末に受付番号が残ったまま再接続すると、同じ番号の submit が届く。
    // 掃除で本文を消した後も受付番号とハッシュが残っていれば再生成にならない。
    // 再生成は課金と二重返信になるので、created が偽で LLM を呼ばないことを守る。
    const room = newRoom({ V2_CHAT_ROOM_RETENTION_MS: "1000" });
    const conversationId = newConversation();
    const requestId = `req-reconnect-${crypto.randomUUID()}`;
    replies.queue.push([VALID_REPLY]);

    const first = await submitAndRun(room, { requestId, conversationId, text: "ただいま帰った" });
    expect(first.status).toBe("succeeded");
    expect(replies.calls).toBe(1);

    // 掃除の対象にするため仕上げ時刻を保持期限より前へ送る
    state.sqlite
      .prepare("UPDATE jobs SET finished_at = ? WHERE id = ?")
      .run(Date.now() - 2000, requestId);

    // 再接続。submit の頭で掃除が走り、同じ受付番号の行は本文だけ消えて残る
    const receipt = await room.submit({
      requestId,
      conversationId,
      characterId,
      text: "ただいま帰った",
    });
    expect(receipt.status).toBe("accepted");
    expect(receipt.created).toBe(false);
    expect(replies.calls).toBe(1);

    // 表示は履歴の読み直しで出来る（D1 の message が残っている）
    const history = await loadHistory({ characterId, conversationId });
    expect(history.history.some((message) => message.content.includes("ただいま帰った"))).toBe(
      true,
    );
  });

  it("finished_at の無い古い完了受付は作成時刻で掃除する", async () => {
    const room = newRoom({ V2_CHAT_ROOM_RETENTION_MS: "1000" });
    const conversationId = newConversation();
    const requestId = `req-retention-legacy-${crypto.randomUUID()}`;
    replies.queue.push([VALID_REPLY]);

    const result = await submitAndRun(room, { requestId, conversationId, text: "古い完了入力" });
    expect(result.status).toBe("succeeded");
    state.sqlite
      .prepare("UPDATE jobs SET finished_at = NULL, created_at = ? WHERE id = ?")
      .run(Date.now() - 2000, requestId);

    const trigger = await room.submit({
      requestId: `req-retention-legacy-trigger-${crypto.randomUUID()}`,
      conversationId,
      characterId,
      text: "掃除を起こす入力",
    });
    expect(trigger.status).toBe("accepted");

    const job = state.sqlite.prepare("SELECT text FROM jobs WHERE id = ?").get(requestId) as
      | { text: string }
      | undefined;
    expect(job?.text).toBe("");
  });

  it("作成中の送信は保持期限を過ぎても掃除しない", async () => {
    const room = newRoom({ V2_CHAT_ROOM_RETENTION_MS: "1000" });
    const conversationId = newConversation();
    const requestId = `req-retention-active-${crypto.randomUUID()}`;

    const receipt = await room.submit({
      requestId,
      conversationId,
      characterId,
      text: "作成中の入力",
    });
    expect(receipt.status).toBe("accepted");
    state.sqlite
      .prepare("UPDATE jobs SET created_at = ? WHERE id = ?")
      .run(Date.now() - 2000, requestId);

    const nextReceipt = await room.submit({
      requestId: `req-retention-trigger-${crypto.randomUUID()}`,
      conversationId,
      characterId,
      text: "掃除を起こす入力",
    });
    expect(nextReceipt.status).toBe("busy");

    const job = state.sqlite
      .prepare("SELECT text,finished_at FROM jobs WHERE id = ?")
      .get(requestId) as { text: string; finished_at: number | null } | undefined;
    expect(job?.text).toBe("作成中の入力");
    expect(job?.finished_at).toBeNull();
  });

  it("保持期間内の完了受付は掃除しない", async () => {
    const room = newRoom({ V2_CHAT_ROOM_RETENTION_MS: "1000" });
    const conversationId = newConversation();
    const requestId = `req-retention-fresh-${crypto.randomUUID()}`;
    replies.queue.push([VALID_REPLY]);

    const result = await submitAndRun(room, {
      requestId,
      conversationId,
      text: "残る入力",
    });

    expect(result.status).toBe("succeeded");
    await room.alarm();
    const job = state.sqlite.prepare("SELECT text FROM jobs WHERE id = ?").get(requestId) as
      | { text: string }
      | undefined;
    expect(job?.text).toBe("残る入力");
    const chunkCount = state.sqlite
      .prepare(
        'SELECT count(*) AS count FROM events WHERE job_id = ? AND event LIKE \'%"type":"chunk"%\'',
      )
      .get(requestId) as { count: number };
    expect(chunkCount.count).toBeGreaterThan(0);
  });

  it("伏線を指示文へ渡し、有効な unlock だけを D1 へ記録して本文からは消す (#373)", async () => {
    const storyId = `story-unlock-room-${crypto.randomUUID()}`;
    const candidateId = crypto.randomUUID();
    const conversationId = newConversation();
    await local.d1.batch([
      local.d1
        .prepare(
          "INSERT INTO v2_story (id,user_id,character_id,title,worldview,created_at,updated_at) VALUES (?,?,?,?,?,?,?)",
        )
        .bind(storyId, LOCAL_USER_ID, characterId, "伏線試験", "", 1, 1),
      local.d1
        .prepare(
          "INSERT INTO v2_foreshadow (id,story_id,hint,condition,reveal,ord,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)",
        )
        .bind(
          candidateId,
          storyId,
          "昔の約束を匂わせる",
          "利用者が約束に触れた時",
          "二人は幼い頃に同じ約束をしていた",
          0,
          1,
          1,
        ),
    ]);
    const room = newRoom();
    replies.queue.push([unlockReply(candidateId)]);

    const first = await submitAndRun(room, {
      requestId: `req-unlock-${crypto.randomUUID()}`,
      conversationId,
      storyId,
      text: "あの約束を思い出したよ",
    });

    expect(first.status).toBe("succeeded");
    const firstGeneration = await local.d1
      .prepare(
        "SELECT request_json, raw_output FROM v2_generation WHERE conversation_id = ? AND turn = 1",
      )
      .bind(conversationId)
      .first<{ request_json: string; raw_output: string }>();
    const firstRequest = JSON.parse(firstGeneration?.request_json ?? "[]") as {
      role: string;
      content: string;
    }[];
    const firstBlock = firstRequest.find((message) =>
      message.content.startsWith("【伏線】"),
    )?.content;
    expect(firstBlock).toContain("昔の約束を匂わせる");
    expect(firstBlock).toContain("利用者が約束に触れた時");
    expect(firstBlock).not.toContain("二人は幼い頃に同じ約束をしていた");
    expect(firstGeneration?.raw_output).toContain("<unlock id=");

    const unlocks = await local.d1
      .prepare(
        "SELECT foreshadow_id, unlocked_turn, unlocked_by FROM v2_foreshadow_unlock WHERE conversation_id = ? ORDER BY unlocked_turn, foreshadow_id",
      )
      .bind(conversationId)
      .all<{ foreshadow_id: string; unlocked_turn: number; unlocked_by: string }>();
    expect(unlocks.results).toEqual([
      { foreshadow_id: candidateId, unlocked_turn: 1, unlocked_by: "model" },
    ]);

    const assistant = await local.d1
      .prepare(
        "SELECT content FROM v2_message WHERE conversation_id = ? AND turn = 1 AND role = 'assistant'",
      )
      .bind(conversationId)
      .first<{ content: string }>();
    expect(assistant?.content).not.toContain("unlock");
    const chunks = await local.d1
      .prepare(
        "SELECT text, dropped FROM v2_chunk WHERE message_id IN (SELECT id FROM v2_message WHERE conversation_id = ? AND turn = 1)",
      )
      .bind(conversationId)
      .all<{ text: string; dropped: number }>();
    expect(chunks.results.length).toBeGreaterThan(0);
    expect(chunks.results.filter((row) => row.text.includes("unlock"))).toEqual([]);

    replies.queue.push([SECOND_REPLY]);
    const second = await submitAndRun(room, {
      requestId: `req-after-unlock-${crypto.randomUUID()}`,
      conversationId,
      text: "続きを聞かせて",
    });
    expect(second.status).toBe("succeeded");
    const secondGeneration = await local.d1
      .prepare("SELECT request_json FROM v2_generation WHERE conversation_id = ? AND turn = 2")
      .bind(conversationId)
      .first<{ request_json: string }>();
    const secondRequest = JSON.parse(secondGeneration?.request_json ?? "[]") as {
      role: string;
      content: string;
    }[];
    const secondBlock = secondRequest.find((message) =>
      message.content.startsWith("【伏線】"),
    )?.content;
    expect(secondBlock).toContain("二人は幼い頃に同じ約束をしていた");
    expect(secondBlock).not.toContain("利用者が約束に触れた時");

    await local.d1.batch([
      local.d1.prepare("DELETE FROM v2_foreshadow WHERE story_id = ?").bind(storyId),
      local.d1.prepare("DELETE FROM v2_story WHERE id = ?").bind(storyId),
    ]);
  });

  it("同じ受付番号で storyId だけが違う送信は conflict にする", async () => {
    const room = newRoom();
    const conversationId = newConversation();
    const input = { requestId: "req-story-conflict", conversationId, text: "同じ文", characterId };
    const first = await room.submit({ ...input, storyId: "story-a" });
    expect(first.status).toBe("accepted");
    const second = await room.submit({ ...input, storyId: "story-b" });
    expect(second.status).toBe("conflict");
  });

  it("storyId の無い更新前の受付は、同じ文の retry を conflict にしない", async () => {
    const room = newRoom();
    const conversationId = newConversation();
    const requestId = `req-legacy-storyless-${crypto.randomUUID()}`;
    const text = "同じ文";
    // 更新前の部屋は storyId の無い送信を3要素で digest していた。
    // 既存の受付を消さず retry できるかは、この古い並びとの一致で決まる。
    const bytes = new TextEncoder().encode(JSON.stringify([characterId, conversationId, text]));
    const digestBytes = await crypto.subtle.digest("SHA-256", bytes);
    const legacyDigest = Array.from(new Uint8Array(digestBytes), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
    state.sqlite
      .prepare(
        "INSERT INTO jobs (id,character_id,conversation_id,text,digest,turn,attempts,status,kind,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
      )
      .run(
        requestId,
        characterId,
        conversationId,
        text,
        legacyDigest,
        1,
        1,
        "failed",
        "send",
        Date.now(),
      );

    const receipt = await room.submit({
      requestId,
      conversationId,
      text,
      characterId,
      retry: true,
    });

    expect(receipt.status).toBe("accepted");
  });

  it("確定した返信の記憶をQueue失敗後も配送し、再配送で二重保存しない", async () => {
    const delivered: { body: unknown }[] = [];
    let offline = true;
    const queue = {
      sendBatch: vi.fn(async (messages: Iterable<{ body: unknown }>) => {
        if (offline) throw new Error("offline");
        delivered.push(...messages);
      }),
    };
    const room = newRoom({ MEMORY_QUEUE: queue });
    const conversationId = newConversation();
    replies.queue.push([VALID_REPLY]);
    const startedAt = Date.now();
    const result = await submitAndRun(room, {
      requestId: crypto.randomUUID(),
      conversationId,
      text: "私は紅茶が好きです。",
    });
    expect(result.status).toBe("succeeded");
    expect(state.alarms.some((alarm) => alarm >= startedAt + 30_000)).toBe(true);
    const calls = replies.calls;
    offline = false;
    await room.alarm();
    expect(replies.calls).toBe(calls);
    expect(delivered).toHaveLength(1);
    const ack = vi.fn();
    const retry = vi.fn();
    const batch: MessageBatch<unknown> = {
      queue: "memory",
      metadata: { metrics: { backlogCount: 0, backlogBytes: 0 } },
      ackAll: vi.fn(),
      retryAll: vi.fn(),
      messages: delivered.map(({ body }) => ({
        id: crypto.randomUUID(),
        timestamp: new Date(),
        body,
        attempts: 1,
        ack,
        retry,
      })),
    };
    const env = {
      DB: local.d1,
      APP_ENV: "test",
      V2_FAKE_MODEL: "1",
      V2_MODEL: "fake",
      OPENROUTER_API_KEY: "unused",
    };
    await consumeMemoryJobs(batch, { ...env, V2_FAKE_MODEL: "0" });
    expect(retry).toHaveBeenCalledWith({ delaySeconds: 30 });
    expect(ack).not.toHaveBeenCalled();
    retry.mockClear();
    await consumeMemoryJobs(batch, env);
    await consumeMemoryJobs(batch, env);
    const { results } = await local.d1
      .prepare("SELECT content FROM v2_memory WHERE conversation_id = ?")
      .bind(conversationId)
      .all();
    expect(results).toEqual([{ content: "私は紅茶が好きです。" }]);
    expect(ack).toHaveBeenCalledTimes(2);
    expect(retry).not.toHaveBeenCalled();
  });

  it("モデルが空の返事を返したら失敗として配り、再試行で同じ番号に本文を保存する", async () => {
    const room = newRoom();
    const conversationId = newConversation();
    const input = { requestId: "req-1", conversationId, text: "ただいま" };

    replies.queue.push([""]);
    const failed = await submitAndRun(room, input);
    expect(failed.status).toBe("failed");
    // 出来事の流れは試行の印（attempt）から始まり、終わりは再試行できる失敗の印。
    expect(failed.events.at(0)?.event).toMatchObject({
      type: "attempt",
      attempt: 1,
    });
    expect(failed.events.at(-1)?.event).toMatchObject({
      type: "error",
      message: "返信を完了できませんでした。再試行してください。",
      terminal: false,
    });
    const afterFailure = await loadHistory({ characterId, conversationId });
    expect(afterFailure.turn).toBe(1);
    expect(afterFailure.history).toEqual([]);

    replies.queue.push([VALID_REPLY]);
    const retried = await submitAndRun(room, { ...input, retry: true });
    expect(retried.status).toBe("succeeded");
    expect(retried.events.at(-1)?.event).toMatchObject({
      type: "done",
      turn: 1,
    });
    const saved = await loadHistory({ characterId, conversationId });
    expect(saved.turn).toBe(2);
    expect(saved.history[0]).toMatchObject({
      turn: 1,
      role: "user",
      content: "ただいま",
    });
    expect(saved.history[1]?.content).toContain("おかえり");
  });

  it("長い会話では履歴窓の件数だけを読み、要約の無い会話でもモデルへ渡る履歴は同じ窓になる", async () => {
    const room = newRoom({ V2_HISTORY_MESSAGES: 3 });
    const conversationId = newConversation();
    for (const turn of [1, 2, 3, 4]) {
      replies.queue.push([replyFor(turn)]);
      const result = await submitAndRun(room, {
        requestId: `req-window-${turn}-${crypto.randomUUID()}`,
        conversationId,
        text: `質問 ${turn}`,
      });
      expect(result.status).toBe("succeeded");
    }

    const stored = await local.d1
      .prepare(
        "SELECT content FROM v2_message WHERE conversation_id = ? AND active = 1 AND turn < 4 ORDER BY turn, case when role = 'user' then 0 else 1 end",
      )
      .bind(conversationId)
      .all<{ content: string }>();
    const storedContents = (stored.results ?? []).map((row) => row.content);
    const generation = await local.d1
      .prepare(
        "SELECT request_json, context_usage_json FROM v2_generation WHERE conversation_id = ? AND turn = 4",
      )
      .bind(conversationId)
      .first<{ request_json: string; context_usage_json: string }>();
    const contextUsage = JSON.parse(generation?.context_usage_json ?? "{}") as {
      omittedHistoryMessages?: number;
    };
    const request = JSON.parse(generation?.request_json ?? "[]") as {
      role: string;
      content: string;
    }[];
    const storedSet = new Set(storedContents);
    const historyInRequest = request
      .filter((message) => storedSet.has(message.content))
      .map((message) => message.content);

    expect(historyInRequest).toEqual(storedContents.slice(-3));
    expect(historyInRequest).toHaveLength(3);
    // 資料検索と反復判定のため直近 12 行までは読むが、model へ渡すのは件数窓の末尾 3 行。
    // turn 4 の手前にある 6 行のうち、窓から外れた 3 行を省略数として記録する。
    expect(contextUsage.omittedHistoryMessages).toBe(3);
    expect(request.some((message) => message.content === "質問 4")).toBe(true);

    replies.queue.push([replyFor(4)]);
    const regenerated = await handleBranchAction(
      characterId,
      new Request("https://example.com/api/chat/c/branch", {
        method: "POST",
        body: JSON.stringify({ action: "regenerate", conversationId, turn: 4 }),
      }),
    );
    expect(regenerated.status).toBe(200);
    const regeneratedGeneration = await local.d1
      .prepare(
        "SELECT request_json FROM v2_generation WHERE conversation_id = ? AND turn = 4 ORDER BY created_at DESC, rowid DESC LIMIT 1",
      )
      .bind(conversationId)
      .first<{ request_json: string }>();
    const regeneratedRequest = JSON.parse(regeneratedGeneration?.request_json ?? "[]") as {
      role: string;
      content: string;
    }[];
    const regeneratedHistory = regeneratedRequest
      .filter((message) => storedSet.has(message.content))
      .map((message) => message.content);
    expect(regeneratedHistory).toEqual(historyInRequest);
  });

  it("1回の送信で読む履歴行数は 10 ターンと 200 ターンでほぼ同じ", async () => {
    const runOneSend = async (turns: number): Promise<number> => {
      const conversationId = await seedConversation(turns);
      const measured = measureMessageRowsRead(local.d1);
      const room = newRoom({ DB: measured.db, V2_HISTORY_MESSAGES: 3 });
      replies.queue.push([VALID_REPLY]);

      const result = await submitAndRun(room, {
        requestId: `req-read-count-${turns}-${crypto.randomUUID()}`,
        conversationId,
        text: `送信 ${turns}`,
      });
      expect(result.status).toBe("succeeded");

      // 送信後の画面は届いたターンだけを読み直す。初回表示のページングとは別の経路なので、
      // ここでは fromTurn を指定した実際の再読込を計測する。
      const history = await loadHistory({ characterId, conversationId, fromTurn: turns + 1 });
      expect(history.turn).toBe(turns + 2);
      expect(history.history).toHaveLength(2);
      expect(history.history.every((message) => message.turn === turns + 1)).toBe(true);
      return measured.rowsRead();
    };

    const shortRowsRead = await runOneSend(10);
    const longRowsRead = await runOneSend(200);

    expect(shortRowsRead).toBeGreaterThan(0);
    expect(longRowsRead).toBeGreaterThan(0);
    expect(longRowsRead - shortRowsRead).toBeLessThanOrEqual(8);
  });

  it("履歴件数の窓が小さくても資料検索と反復判定に要る直近の履歴は残る", async () => {
    const room = newRoom({ V2_HISTORY_MESSAGES: 3 });
    const conversationId = newConversation();
    const keyword = `窓資料${crypto.randomUUID().replaceAll("-", "").slice(0, 8)}`;
    const now = Date.now();
    await local.d1
      .prepare(
        "INSERT INTO v2_lore_entry (id, user_id, character_id, keyword, content, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .bind(
        crypto.randomUUID(),
        LOCAL_USER_ID,
        characterId,
        keyword,
        "窓の外へ落ちない資料",
        now,
        now,
      )
      .run();

    for (const [turn, text] of [
      [1, `${keyword}へ着いた`],
      [2, "途中の話"],
      [3, "宿を探す"],
    ] as const) {
      replies.queue.push([replyFor(turn)]);
      const result = await submitAndRun(room, {
        requestId: `req-lore-window-${turn}-${crypto.randomUUID()}`,
        conversationId,
        text,
      });
      expect(result.status).toBe("succeeded");
    }

    const generation = await local.d1
      .prepare("SELECT request_json FROM v2_generation WHERE conversation_id = ? AND turn = 3")
      .bind(conversationId)
      .first<{ request_json: string }>();
    expect(generation?.request_json).toContain(`【${keyword}】窓の外へ落ちない資料`);
  });

  it("受付の次の番号確認は失敗ターンの空判定だけを読み、本文は取り出さない", async () => {
    const room = newRoom();
    const conversationId = newConversation();
    replies.queue.push([""]);
    const first = await submitAndRun(room, {
      requestId: "req-admission-read-1",
      conversationId,
      text: "ただいま",
    });
    expect(first.status).toBe("failed");

    const recorded = recordMessageQueries(local.d1);
    const admissionRoom = newRoom({ DB: recorded.db });
    replies.queue.push([VALID_REPLY]);
    const receipt = await admissionRoom.submit({
      requestId: "req-admission-read-1",
      characterId,
      conversationId,
      text: "ただいま",
      retry: true,
    });
    expect(receipt.status).toBe("accepted");

    const messageQuery = recorded.queries.find((query) => query.includes("v2_message"));
    expect(messageQuery).toBeDefined();
    expect(messageQuery).toContain("trim");
    const selectList = messageQuery?.match(/select\s+([\s\S]*?)\s+from/i)?.[1] ?? "";
    const withoutEmptyCheck = selectList.replace(
      /trim\((?:"content"|content),\s*char\([^)]*\)\)\s*=\s*''/g,
      "",
    );
    expect(withoutEmptyCheck).not.toMatch(/\bcontent\b/i);
  });

  it("3 回とも空の返事なら入力へ戻す失敗で終え、送信文を履歴に残さん", async () => {
    const room = newRoom();
    const conversationId = newConversation();
    const input = { requestId: "req-2", conversationId, text: "聞こえてる？" };
    replies.queue.push([""], ["  "], ["<response></response>"]);

    const first = await submitAndRun(room, input);
    expect(first.status).toBe("failed");
    await submitAndRun(room, { ...input, retry: true });
    const last = await submitAndRun(room, { ...input, retry: true });
    expect(last.status).toBe("failed");
    expect(last.events.at(0)?.event).toMatchObject({ type: "attempt" });
    expect(last.events.at(-1)?.event).toMatchObject({
      type: "error",
      message: "返信を完了できませんでした。入力に戻してください。",
      terminal: true,
    });
    // 「入力に戻す」は次の番号が送信時の番号以下かで判断する（chat-view の recoverPending）。
    const history = await loadHistory({ characterId, conversationId });
    expect(history.turn).toBe(1);
    expect(history.history).toEqual([]);
    expect(replies.calls).toBe(3);
  });

  it("保存の直後に落ちた job は、再試行で作り直さず保存済みの返事で成功にする", async () => {
    const room = newRoom({ V2_TEST_FAULT: "after-persist-once" });
    const conversationId = newConversation();
    const input = {
      requestId: "req-3",
      conversationId,
      text: "続きを聞かせて",
    };
    replies.queue.push([VALID_REPLY]);

    const interrupted = await submitAndRun(room, input);
    expect(interrupted.status).toBe("failed");
    const stored = await loadHistory({ characterId, conversationId });
    expect(stored.turn).toBe(2);

    const recovered = await submitAndRun(room, { ...input, retry: true });
    expect(recovered.status).toBe("succeeded");
    // 回復は試行を作り直さんので、前の試行の出来事の末尾に完了だけ足す。
    expect(recovered.events.at(-1)?.event).toEqual({
      type: "done",
      conversationId,
      turn: 1,
      generationId: null,
      sendAt: [],
    });
    expect(replies.calls).toBe(1);
    expect((await loadHistory({ characterId, conversationId })).history).toEqual(stored.history);
  });

  it("最後の試行が保存した直後に止まった job は、試行上限で失敗にせず保存済みの返事で成功にする", async () => {
    const room = newRoom();
    const conversationId = newConversation();
    const input = { requestId: "req-4", conversationId, text: "三度目の正直" };
    replies.queue.push([""], [""], [VALID_REPLY]);

    await submitAndRun(room, input);
    await submitAndRun(room, { ...input, retry: true });
    const third = await submitAndRun(room, { ...input, retry: true });
    expect(third.status).toBe("succeeded");
    // D1 への保存は済んだが、finish() が成功を記録する前に Worker が止まった状態を作る。
    state.sqlite.exec("UPDATE jobs SET status = 'running' WHERE id = 'req-4'");
    state.sqlite.exec("DELETE FROM events WHERE job_id = 'req-4'");

    await room.alarm();
    const resumed = room.readEvents("req-4", 0);
    expect(resumed.status).toBe("succeeded");
    // 回復は試行を作り直さんので、試行の印の後に完了が来る。
    expect(resumed.events.at(-1)?.event).toEqual({
      type: "done",
      conversationId,
      turn: 1,
      generationId: null,
      sendAt: [],
    });
    expect(replies.calls).toBe(3);
  });

  it("失敗した送信の再試行は、その間に受け付けた別の送信が残っとる間は busy で断る", async () => {
    const room = newRoom();
    const conversationId = newConversation();
    const first = { requestId: "req-5a", conversationId, text: "一通目" };
    replies.queue.push([""]);
    expect((await submitAndRun(room, first)).status).toBe("failed");

    const second = await room.submit({
      requestId: "req-5b",
      conversationId,
      text: "別のタブから",
      characterId,
    });
    expect(second.status).toBe("accepted");
    const retried = await room.submit({ ...first, retry: true, characterId });
    expect(retried.status).toBe("busy");

    replies.queue.push([VALID_REPLY]);
    await room.alarm();
    expect(room.readEvents("req-5b", 0).status).toBe("succeeded");
    expect(room.readEvents("req-5a", 0).status).toBe("failed");
    const history = await loadHistory({ characterId, conversationId });
    expect(history.history[0]).toMatchObject({
      turn: 1,
      role: "user",
      content: "別のタブから",
    });
  });

  it("Queueなしで最後のjobが完了したら記憶回復用alarmを予約しない", async () => {
    const room = newRoom();
    const conversationId = newConversation();
    const requestId = crypto.randomUUID();
    replies.queue.push([VALID_REPLY]);
    expect(
      (
        await room.submit({
          requestId,
          conversationId,
          text: "お茶を飲もう",
          characterId,
        })
      ).status,
    ).toBe("accepted");
    state.alarms.length = 0;
    await room.alarm();
    expect(room.readEvents(requestId, 0).status).toBe("succeeded");
    // 走っとる job の見張りは処理中だけ残る。全部終わったら予約を畳む。
    expect(await state.storage.getAlarm()).toBeNull();
  });

  it("alarm は残った job があれば次の alarm を予約する", async () => {
    const room = newRoom();
    const conversationId = newConversation();
    replies.queue.push([VALID_REPLY]);
    expect(
      (
        await room.submit({
          requestId: "req-6a",
          conversationId,
          text: "先",
          characterId,
        })
      ).status,
    ).toBe("accepted");
    state.sqlite
      .prepare(
        "INSERT INTO jobs (id,character_id,conversation_id,text,digest,turn,status,created_at) VALUES (?,?,?,?,?,?,'queued',?)",
      )
      .run("req-6b", characterId, conversationId, "後", "digest", 2, Date.now() + 1000);
    state.alarms.length = 0;

    await room.alarm();
    expect(room.readEvents("req-6a", 0).status).toBe("succeeded");
    // 処理中の見張りとは別に、残った job のために直近の alarm が予約される。
    expect(await state.storage.getAlarm()).toBeLessThanOrEqual(Date.now() + 1000);
    expect(state.alarms.length).toBeGreaterThanOrEqual(1);
  });

  it("失敗の記録には固定の理由だけを出し、送信文や例外の本文を出さん", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const room = newRoom();
      const conversationId = newConversation();
      replies.queue.push([""]);
      await submitAndRun(room, {
        requestId: "req-7",
        conversationId,
        text: "秘密の合言葉",
      });
      const logged = errors.mock.calls.map((call) => String(call[0]));
      expect(logged).toHaveLength(1);
      expect(JSON.parse(logged[0] ?? "{}")).toEqual({
        event: "chat_turn_failed",
        level: "error",
        jobId: "req-7",
        attempt: 1,
        terminal: false,
        reason: "generation_failed",
      });
      expect(logged[0]).not.toContain("秘密の合言葉");
    } finally {
      errors.mockRestore();
    }
  });

  it("取り下げ API は送信が割り当てられたターンに残った発言と、返信が残ったかを返す", async () => {
    const room = newRoom();
    platform.env = { ...platform.env, CHAT_ROOMS: { getByName: () => room } };
    const conversationId = newConversation();
    replies.queue.push([""]);
    await submitAndRun(room, {
      requestId: "req-8a",
      conversationId,
      text: "届かん質問",
    });
    const withdraw = (character: string, requestId: string) =>
      handleWithdrawRequest(
        character,
        new Request(`https://example.com/api/chat/x/withdraw`, {
          method: "POST",
          body: JSON.stringify({ conversationId, requestId }),
        }),
      );

    const dead = await withdraw(characterId, "req-8a");
    expect((await historyBody(dead)).storedTurn).toEqual({
      turn: 1,
      user: "届かん質問",
      answered: false,
    });

    // 取り下げ済みになるので、同じ文は新しい受付番号で送る。
    replies.queue.push([VALID_REPLY]);
    await submitAndRun(room, {
      requestId: "req-8c",
      conversationId,
      text: "届かん質問",
    });
    const saved = await historyBody(await withdraw(characterId, "req-8c"));
    expect(saved.storedTurn).toEqual({
      turn: 1,
      user: "届かん質問",
      answered: true,
    });

    // 受け付けたがまだ処理しとらん送信は 409 busy。キャラが読めん時でも、履歴より先に答える。
    await room.submit({
      requestId: "req-8b",
      conversationId,
      text: "待ち中",
      characterId,
    });
    const queued = await withdraw(characterId, "req-8b");
    expect(queued.status).toBe(409);
    const missingCharacter = await withdraw("no-such-character", "req-8b");
    expect(missingCharacter.status).toBe(409);
    expect(saved.turn).toBe(2);

    // サーバーに届いとらん送信は null（保存されてへん）。
    const unknown = await historyBody(await withdraw(characterId, "req-never-sent"));
    expect(unknown.storedTurn).toBeNull();
    // requestId つきの履歴は取り下げへ誘導する（読み取りで状態を変えんため）。
    const viaHistory = await handleHistoryRequest(
      characterId,
      new Request(
        `https://example.com/api/chat/x/history?conversationId=${conversationId}&requestId=req-8c`,
      ),
    );
    expect(viaHistory.status).toBe(400);
    expect(((await viaHistory.json()) as { code?: string }).code).toBe("use_withdraw");
    const plain = await handleHistoryRequest(
      characterId,
      new Request(`https://example.com/api/chat/x/history?conversationId=${conversationId}`),
    );
    expect(await historyBody(plain)).not.toHaveProperty("storedTurn");
  });

  it("別の送信が同じターンを埋めた後の再試行は、1 回で入力へ戻す失敗にし、それ以上受けん", async () => {
    const room = newRoom();
    const conversationId = newConversation();
    const first = { requestId: "req-10a", conversationId, text: "一通目" };
    replies.queue.push([""]);
    await submitAndRun(room, first);
    replies.queue.push([VALID_REPLY]);
    await submitAndRun(room, {
      requestId: "req-10b",
      conversationId,
      text: "別のタブから",
    });

    const retried = await submitAndRun(room, { ...first, retry: true });
    expect(retried.status).toBe("failed");
    // ターンが進んだ衝突は生成を回す前に確定するので、出来事は終わりの印だけ。
    expect(retried.events.map((item) => item.event)).toEqual([
      {
        type: "error",
        code: "conversation_advanced",
        message: "返信を完了できませんでした。入力に戻してください。",
        terminal: true,
      },
    ]);
    await room.submit({ ...first, retry: true, characterId });
    expect(state.sqlite.prepare("SELECT status FROM jobs WHERE id = 'req-10a'").get()).toEqual({
      status: "failed",
    });
    expect(replies.calls).toBe(2);
  });

  it("1 回失敗しただけの送信も取り下げられ、取り下げた後は同じ受付番号で生成し直さん", async () => {
    const room = newRoom();
    const conversationId = newConversation();
    const input = {
      requestId: "req-w1",
      conversationId,
      text: "取り下げる質問",
    };
    replies.queue.push([""]);
    const failed = await submitAndRun(room, input);
    expect(failed.events.at(-1)?.event).toMatchObject({
      type: "error",
      message: "返信を完了できませんでした。再試行してください。",
      terminal: false,
    });

    expect(room.withdraw("req-w1")).toEqual({ turn: 1, active: false });
    // 古いタブからの再試行は、戻した文を二重に生成させず、入力へ戻す失敗を返すだけ。
    await room.submit({ ...input, retry: true, characterId });
    await room.alarm();
    const after = room.readEvents("req-w1", 0);
    expect(after.status).toBe("failed");
    expect(after.events.at(-1)?.event).toMatchObject({
      type: "error",
      message: "返信を完了できませんでした。入力に戻してください。",
      terminal: true,
    });
    expect(replies.calls).toBe(1);

    // 戻した後に同じ文を新しい受付番号で送っても、返信は 1 つだけ保存される。
    replies.queue.push([VALID_REPLY]);
    const resent = await submitAndRun(room, { ...input, requestId: "req-w2" });
    expect(resent.status).toBe("succeeded");
    const saved = await loadHistory({ characterId, conversationId });
    expect(saved.turn).toBe(2);
    expect(saved.history.filter((item) => item.role === "user")).toHaveLength(1);
    expect(saved.history.filter((item) => item.role === "assistant")).toHaveLength(1);
  });

  it("作成中の送信は取り下げられず、状態も変えん", async () => {
    const room = newRoom();
    const conversationId = newConversation();
    await room.submit({
      requestId: "req-w3",
      conversationId,
      text: "作成中",
      characterId,
    });
    expect(room.withdraw("req-w3")).toEqual({ turn: 1, active: true });
    expect(
      state.sqlite.prepare("SELECT status, attempts FROM jobs WHERE id = 'req-w3'").get(),
    ).toEqual({
      status: "queued",
      attempts: 0,
    });
    expect(room.withdraw("req-never-sent")).toBeNull();
  });

  it("履歴を読む間に別の job が終わっても、古いターン番号で受け付けず読み直す", async () => {
    const room = newRoom();
    const conversationId = newConversation();
    // 会話が無い受付は履歴表まで読まないので、競り合いを作る前に 1 ターン保存する。
    replies.queue.push([VALID_REPLY]);
    const first = await submitAndRun(room, {
      requestId: "req-9-pre",
      conversationId,
      text: "最初の送信",
    });
    expect(first.status).toBe("succeeded");
    replies.queue.push([SECOND_REPLY], [THIRD_REPLY]);
    expect(
      (
        await room.submit({
          requestId: "req-9a",
          conversationId,
          text: "先の送信",
          characterId,
        })
      ).status,
    ).toBe("accepted");

    // 次の送信が履歴を読み終えた直後に、先の job を最後まで走らせる。
    const d1 = local.d1;
    const { db: racing, state: race } = interruptAfterHistoryRead(d1, async () => {
      platform.env = { ...platform.env, DB: d1 };
      await room.alarm();
    });
    platform.env = { ...platform.env, DB: racing };

    const late = await room.submit({
      requestId: "req-9b",
      conversationId,
      text: "後の送信",
      characterId,
    });
    platform.env = { ...platform.env, DB: d1 };
    expect(race.armed).toBe(false);
    expect(state.sqlite.prepare("SELECT turn FROM jobs WHERE id = ?").get("req-9b")).toEqual({
      turn: 3,
    });
    expect(room.readEvents("req-9a", 0).status).toBe("succeeded");
    expect(late.status).toBe("accepted");

    await room.alarm();
    const done = room.readEvents("req-9b", 0);
    expect(done.status).toBe("succeeded");
    expect(done.events.at(-1)?.event).toMatchObject({ type: "done", turn: 3 });
    const history = await loadHistory({ characterId, conversationId });
    expect(history.history.filter((message) => message.role === "user")).toMatchObject([
      { turn: 1, role: "user", content: "最初の送信" },
      { turn: 2, role: "user", content: "先の送信" },
      { turn: 3, role: "user", content: "後の送信" },
    ]);
  });

  it("履歴を読む間に alarm が空振りしても、受け付けた job には次の alarm が残る", async () => {
    const room = newRoom();
    const conversationId = newConversation();
    // 上と同じく、履歴表を読む状態を先に作る。
    replies.queue.push([VALID_REPLY]);
    const first = await submitAndRun(room, {
      requestId: "req-11-pre",
      conversationId,
      text: "最初の送信",
    });
    expect(first.status).toBe("succeeded");
    const d1 = local.d1;
    // 履歴の読み込みが済んだ所で、先に予約された alarm が走り切った状態を作る。
    const { db, state: race } = interruptAfterHistoryRead(d1, async () => {
      await room.alarm();
      state.alarms.length = 0;
    });
    platform.env = { ...platform.env, DB: db };
    const receipt = await room.submit({
      requestId: "req-11",
      conversationId,
      text: "遅い読み込み",
      characterId,
    });
    platform.env = { ...platform.env, DB: d1 };
    expect(race.armed).toBe(false);
    expect(receipt.status).toBe("accepted");
    expect(room.readEvents("req-11", 0).status).toBe("queued");
    expect(state.alarms).toHaveLength(1);
  });

  it("再実行の印が残った要約は、次の返信と並走せず終わってから拾う", async () => {
    const room = newRoom();
    const conversationId = newConversation();
    let finishFirst: ((value: string) => void) | undefined;
    let overlapped = false;
    summary.impl = () => {
      if (summary.calls === 1) {
        return new Promise<string>((resolve) => {
          finishFirst = resolve;
        });
      }
      const active = state.sqlite
        .prepare("SELECT COUNT(*) AS count FROM jobs WHERE status IN ('queued','running')")
        .get() as { count: number };
      overlapped = overlapped || active.count > 0;
      return Promise.resolve("idle");
    };

    replies.queue.push([VALID_REPLY]);
    expect(
      (
        await room.submit({
          requestId: "req-summary-race-a",
          conversationId,
          text: "先",
          characterId,
        })
      ).status,
    ).toBe("accepted");
    await room.alarm();
    expect(summary.calls).toBe(1);
    // job が無い alarm がもう一度走ると、要約の再実行印だけが残る。
    await room.alarm();

    replies.queue.push([SECOND_REPLY]);
    expect(
      (
        await room.submit({
          requestId: "req-summary-race-b",
          conversationId,
          text: "後",
          characterId,
        })
      ).status,
    ).toBe("accepted");
    finishFirst?.("aborted");
    await room.alarm();
    await vi.waitFor(() =>
      expect(room.readEvents("req-summary-race-b", 0).status).toBe("succeeded"),
    );
    await vi.waitFor(() => expect(summary.calls).toBe(2));
    expect(overlapped).toBe(false);
  });

  it("受付後に別の送信が同じターンへ保存されとったら、生成せず衝突で畳む", async () => {
    const room = newRoom();
    const conversationId = newConversation();
    const input = {
      requestId: "req-turn-race",
      conversationId,
      text: "送信",
      characterId,
    };
    expect((await room.submit(input)).status).toBe("accepted");

    // 生成へ進む前に、別の送信が同じ本文でターン 1 を完結させた形を作る。未開始の送信は
    // 保存されえへんので衝突として畳む。履歴からの回復（recover）なら本文が同じだけで
    // 成功扱いにしてしまうため、assertQueuedTurnCurrent だけがこれを衝突と見なす。
    const now = Date.now();
    await local.d1.batch([
      local.d1
        .prepare(
          "INSERT INTO v2_conversation (id,user_id,character_id,thread_id,prompt_version,created_at,updated_at) VALUES (?,?,?,?,?,?,?)",
        )
        .bind(
          conversationId,
          LOCAL_USER_ID,
          characterId,
          crypto.randomUUID(),
          PROMPT_VERSION,
          now,
          now,
        ),
      local.d1
        .prepare(
          "INSERT INTO v2_message (id,conversation_id,turn,role,content,image_key,branch_no,active,created_at) VALUES (?,?,?,?,?,?,?,?,?)",
        )
        .bind(crypto.randomUUID(), conversationId, 1, "user", "送信", null, 0, 1, now),
      local.d1
        .prepare(
          "INSERT INTO v2_message (id,conversation_id,turn,role,content,image_key,branch_no,active,created_at) VALUES (?,?,?,?,?,?,?,?,?)",
        )
        .bind(crypto.randomUUID(), conversationId, 1, "assistant", "別の返事", null, 0, 1, now),
    ]);
    replies.queue.push([VALID_REPLY]);
    await room.alarm();

    expect(room.readEvents(input.requestId, 0).status).toBe("failed");
    expect(room.readEvents(input.requestId, 0).events.at(-1)?.event).toMatchObject({
      type: "error",
      code: "conversation_advanced",
    });
    expect(replies.calls).toBe(0);
    const rows = await local.d1
      .prepare("SELECT content FROM v2_message WHERE conversation_id = ? AND turn = 1")
      .bind(conversationId)
      .all<{ content: string }>();
    expect(rows.results.map((row) => row.content).sort()).toEqual(["別の返事", "送信"].sort());
  });

  it("ターン衝突の確認中に止められた送信は、失敗へ上書きされん", async () => {
    const room = newRoom();
    const conversationId = newConversation();
    const input = {
      requestId: "req-stop-conflict",
      conversationId,
      text: "送信",
      characterId,
    };
    expect((await room.submit(input)).status).toBe("accepted");

    const now = Date.now();
    await local.d1.batch([
      local.d1
        .prepare(
          "INSERT INTO v2_conversation (id,user_id,character_id,thread_id,prompt_version,created_at,updated_at) VALUES (?,?,?,?,?,?,?)",
        )
        .bind(
          conversationId,
          LOCAL_USER_ID,
          characterId,
          crypto.randomUUID(),
          PROMPT_VERSION,
          now,
          now,
        ),
      local.d1
        .prepare(
          "INSERT INTO v2_message (id,conversation_id,turn,role,content,image_key,branch_no,active,created_at) VALUES (?,?,?,?,?,?,?,?,?)",
        )
        .bind(
          crypto.randomUUID(),
          conversationId,
          1,
          "assistant",
          "",
          "images/stop-race.png",
          0,
          1,
          now,
        ),
    ]);

    const d1 = local.d1;
    const { db: racing, state: race } = interruptAfterHistoryRead(d1, async () => {
      await room.stop(input.requestId);
    });
    const roomEnv = platform.env as unknown as { DB: D1Database };
    roomEnv.DB = racing;
    replies.queue.push([VALID_REPLY]);
    await room.alarm();
    roomEnv.DB = d1;

    expect(race.armed).toBe(false);
    expect(room.readEvents(input.requestId, 0).status).toBe("stopped");
    expect(room.readEvents(input.requestId, 0).events.map((item) => item.event)).toEqual([
      { type: "stopped" },
    ]);
    expect(replies.calls).toBe(0);
  });

  it("履歴の確認中に止められた再試行は、stopped を running へ起こし直さん", async () => {
    const room = newRoom();
    const conversationId = newConversation();
    const input = {
      requestId: "req-stop-recover",
      conversationId,
      text: "止める質問",
    };
    replies.queue.push([""]);
    const failed = await submitAndRun(room, input);
    expect(failed.status).toBe("failed");
    expect(replies.calls).toBe(1);

    const d1 = local.d1;
    const { db: racing, state: race } = interruptAfterHistoryRead(d1, async () => {
      platform.env = { ...platform.env, DB: d1 };
      await room.stop(input.requestId);
    });
    race.armed = false;
    platform.env = { ...platform.env, DB: racing };
    expect((await room.submit({ ...input, retry: true, characterId })).status).toBe("accepted");
    race.armed = true;
    replies.queue.push([VALID_REPLY]);
    await room.alarm();
    platform.env = { ...platform.env, DB: d1 };

    expect(race.armed).toBe(false);
    expect(room.readEvents(input.requestId, 0).status).toBe("stopped");
    expect(room.readEvents(input.requestId, 0).events.map((item) => item.event)).toEqual([
      { type: "stopped" },
    ]);
    expect(replies.calls).toBe(1);
  });

  describe("POST /api/chat", () => {
    const post = (
      body: Record<string, unknown>,
      headers: Record<string, string> = {},
    ): Promise<Response> =>
      handleChatRequest(
        characterId,
        new Request("https://example.com/api/chat/x", {
          method: "POST",
          headers: { "content-type": "application/json", ...headers },
          body: JSON.stringify(body),
        }),
      );
    const withRoom = (room: InstanceType<typeof ChatRoom>) => {
      platform.env = { ...platform.env, CHAT_ROOMS: { getByName: () => room } };
    };
    const ErrorBodySchema = z.object({
      code: z.string().optional(),
      message: z.string(),
    });

    it("作成中の会話への別の送信は 409 busy、同じ受付番号で中身が違う送信は 409 conflict を返す", async () => {
      const room = newRoom();
      withRoom(room);
      const conversationId = newConversation();
      await room.submit({
        requestId: "req-12a",
        conversationId,
        text: "先",
        characterId,
      });

      const busy = await post({
        conversationId,
        requestId: "req-12b",
        text: "後",
      });
      expect(busy.status).toBe(409);
      expect(ErrorBodySchema.parse(await busy.json()).code).toBe("busy");

      const conflict = await post({
        conversationId,
        requestId: "req-12a",
        text: "書き換え",
      });
      expect(conflict.status).toBe(409);
      expect(ErrorBodySchema.parse(await conflict.json()).code).toBe("conflict");
    });

    const insertStory = async (storyId: string) => {
      await local.d1
        .prepare(
          "INSERT INTO v2_story (id,user_id,character_id,title,worldview,created_at,updated_at) VALUES (?,?,?,?,?,?,?)",
        )
        .bind(storyId, LOCAL_USER_ID, characterId, "再送試験", "", 1, 1)
        .run();
    };

    it("結んだストーリーが消えても同じ受付番号の retry を conflict にしない", async () => {
      const room = newRoom();
      withRoom(room);
      const conversationId = newConversation();
      const storyId = `story-retry-${crypto.randomUUID()}`;
      const requestId = `req-retry-${crypto.randomUUID()}`;
      await insertStory(storyId);
      replies.queue.push([""]);

      const first = await post({
        conversationId,
        requestId,
        text: "同じ文",
        storyId,
      });
      expect(first.status).toBe(200);
      await first.body?.cancel();
      await room.alarm();
      expect(room.readEvents(requestId, 0).status).toBe("failed");

      await local.d1.prepare("DELETE FROM v2_story WHERE id = ?").bind(storyId).run();
      const conversation = await local.d1
        .prepare("SELECT story_id FROM v2_conversation WHERE id = ?")
        .bind(conversationId)
        .first<{ story_id: string | null }>();
      expect(conversation?.story_id).toBeNull();

      replies.queue.push([VALID_REPLY]);
      const retry = await post({
        conversationId,
        requestId,
        text: "同じ文",
        storyId,
        retry: true,
      });

      expect(retry.status).toBe(200);
      await retry.body?.cancel();
    });

    it("会話作成前にストーリーが消えても同じ受付番号の再接続を 404 にしない", async () => {
      const room = newRoom();
      withRoom(room);
      const conversationId = newConversation();
      const storyId = `story-precreate-${crypto.randomUUID()}`;
      const requestId = `req-precreate-${crypto.randomUUID()}`;
      await insertStory(storyId);

      const first = await post({
        conversationId,
        requestId,
        text: "同じ文",
        storyId,
      });
      expect(first.status).toBe(200);
      await first.body?.cancel();

      await local.d1.prepare("DELETE FROM v2_story WHERE id = ?").bind(storyId).run();
      const reconnect = await post({
        conversationId,
        requestId,
        text: "同じ文",
        storyId,
      });

      expect(reconnect.status).toBe(200);
      await reconnect.body?.cancel();
    });

    it("同じ受付番号で画面入力の storyId が違えば API 経路でも conflict にする", async () => {
      const room = newRoom();
      withRoom(room);
      const conversationId = newConversation();
      const storyA = `story-conflict-a-${crypto.randomUUID()}`;
      const storyB = `story-conflict-b-${crypto.randomUUID()}`;
      const requestId = `req-conflict-${crypto.randomUUID()}`;
      await insertStory(storyA);
      await insertStory(storyB);

      const first = await post({
        conversationId,
        requestId,
        text: "同じ文",
        storyId: storyA,
      });
      expect(first.status).toBe(200);
      await first.body?.cancel();

      const conflict = await post({
        conversationId,
        requestId,
        text: "同じ文",
        storyId: storyB,
      });

      expect(conflict.status).toBe(409);
      expect(ErrorBodySchema.parse(await conflict.json()).code).toBe("conflict");
    });

    it("同じ受付番号で storyId の無しと有りが違えば conflict にする", async () => {
      const room = newRoom();
      withRoom(room);
      const conversationId = newConversation();
      const storyId = `story-undefined-${crypto.randomUUID()}`;
      const requestId = `req-undefined-${crypto.randomUUID()}`;
      await insertStory(storyId);

      const first = await post({ conversationId, requestId, text: "同じ文" });
      expect(first.status).toBe(200);
      await first.body?.cancel();

      const conflict = await post({
        conversationId,
        requestId,
        text: "同じ文",
        storyId,
      });

      expect(conflict.status).toBe(409);
      expect(ErrorBodySchema.parse(await conflict.json()).code).toBe("conflict");
    });

    it.each([["abc"], ["-1"], ["1.5"]])(
      "Last-Event-ID が %s なら 400 で受け付けない",
      async (value) => {
        withRoom(newRoom());
        const response = await post(
          { conversationId: newConversation(), requestId: "req-13", text: "x" },
          { "last-event-id": value },
        );
        expect(response.status).toBe(400);
      },
    );

    it("終わった job の事象が 1 ページを超えても、途中で切らずに最後まで配る", async () => {
      const room = newRoom();
      withRoom(room);
      const conversationId = newConversation();
      await room.submit({
        requestId: "req-14",
        conversationId,
        text: "長い返事",
        characterId,
      });
      const insert = state.sqlite.prepare("INSERT INTO events (job_id,event) VALUES (?,?)");
      const judge = await judgeChunk("synthetic fixture", {
        previousChunks: [],
        voice: extractVoice("synthetic"),
      });
      for (let seq = 0; seq < 150; seq++) {
        const event = {
          type: "chunk",
          seq,
          text: `t${seq}`,
          judge,
          attempt: 1,
          preExtend: false,
        } satisfies ChatSseEvent;
        insert.run("req-14", JSON.stringify(event));
      }
      insert.run(
        "req-14",
        JSON.stringify({
          type: "done",
          conversationId,
          turn: 1,
          generationId: null,
        }),
      );
      state.sqlite.exec("UPDATE jobs SET status = 'succeeded' WHERE id = 'req-14'");

      const first = room.readEvents("req-14", 0);
      expect(first.events).toHaveLength(100);
      expect(first.hasMore).toBe(true);

      const response = await post({
        conversationId,
        requestId: "req-14",
        text: "長い返事",
      });
      expect(response.status).toBe(200);
      const text = await response.text();
      expect(text.match(/^event: chunk$/gm)).toHaveLength(150);
      expect(text).toMatch(/^event: done$/m);
    });
  });

  // 「止める」（RIT-65）。queued・実行中・終わった後・届いてない、の 4 つの時点で確かめる。
  describe("stop", () => {
    it("受付済みでまだ処理してない送信は畳み、出来事は stopped の 1 行だけ残る", async () => {
      const room = newRoom();
      const conversationId = newConversation();
      replies.queue.push([VALID_REPLY]);
      await room.submit({
        requestId: "req-s1",
        conversationId,
        text: "まだ読まれてない",
        characterId,
      });

      const result = await room.stop("req-s1");
      expect(result).toEqual({ outcome: "stopped", turn: 1 });

      const page = room.readEvents("req-s1", 0);
      expect(page.status).toBe("stopped");
      expect(page.events.map((item) => item.event)).toEqual([{ type: "stopped" }]);

      // 畳んだ後に alarm が回っても生成は起きず、止めた job は retry でも起き直さん。
      await room.alarm();
      expect(replies.calls).toBe(0);
      await room.submit({
        requestId: "req-s1",
        conversationId,
        text: "まだ読まれてない",
        characterId,
        retry: true,
      });
      expect(state.sqlite.prepare("SELECT status FROM jobs WHERE id = 'req-s1'").get()).toEqual({
        status: "stopped",
      });
      expect(replies.calls).toBe(0);
    });

    it("生成の途中で止めたら stopped を返し、止めた合図の後は D1 にも書かれん", async () => {
      const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
      try {
        // slow-events で 1 出来事ごとに待ちを入れ、生成の途中で stop を挟む窓を作る。
        const room = newRoom({ V2_TEST_FAULT: "slow-events" });
        const conversationId = newConversation();
        replies.queue.push([VALID_REPLY]);
        await room.submit({
          requestId: "req-s2",
          conversationId,
          text: "返事の途中で止める",
          characterId,
        });

        const run = room.alarm();
        const result = await room.stop("req-s2");
        expect(result.outcome).toBe("stopped");
        await run;

        const page = room.readEvents("req-s2", 0);
        expect(page.status).toBe("stopped");
        expect(page.events.map((item) => item.event)).toEqual([{ type: "stopped" }]);

        // 止めたターンは D1 に残さん（発言も返事も）。次の送信は同じ番号を使う。
        const history = await loadHistory({ characterId, conversationId });
        expect(history.turn).toBe(1);
        expect(history.history).toHaveLength(0);
      } finally {
        errors.mockRestore();
      }
    });

    it("返事が届く前の受付を止めると印が残り、遅れて届く同じ番号の送信は生成し直さん（S-13b）", async () => {
      const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
      try {
        // slow-admit: submit が履歴を読む前に 2 秒止まる。その間に stop が先に届く。
        const room = newRoom({ V2_TEST_FAULT: "slow-admit" });
        const conversationId = newConversation();
        replies.queue.push([VALID_REPLY]);
        const submitting = room.submit({
          requestId: "req-s3",
          conversationId,
          text: "まだ届いてない送信",
          characterId,
        });

        const stopped = await room.stop("req-s3");
        // 部屋に受付が無い時は missing を返すが、印は残す。
        expect(stopped).toEqual({ outcome: "missing", turn: null });

        const receipt = await submitting;
        expect(receipt.status).toBe("accepted");
        const page = room.readEvents("req-s3", 0);
        expect(page.status).toBe("failed");
        expect(page.events.map((item) => item.event)).toEqual([
          {
            type: "error",
            code: "withdrawn",
            message: "返信を完了できませんでした。入力に戻してください。",
            terminal: true,
          },
        ]);
        await room.alarm();
        expect(replies.calls).toBe(0);
      } finally {
        errors.mockRestore();
      }
    });

    it("終わった job の stop は保存・失敗の結果をそのまま返し、見つからん受付は missing", async () => {
      const room = newRoom();
      const conversationId = newConversation();
      replies.queue.push([VALID_REPLY]);
      await submitAndRun(room, {
        requestId: "req-s4a",
        conversationId,
        text: "済んだ送信",
      });
      expect(await room.stop("req-s4a")).toEqual({
        outcome: "already_saved",
        turn: 1,
      });

      replies.queue.push([""]);
      await submitAndRun(room, {
        requestId: "req-s4b",
        conversationId,
        text: "失敗した送信",
      });
      expect(await room.stop("req-s4b")).toEqual({
        outcome: "already_failed",
        turn: 2,
      });

      // 部屋の job を通らん再生成は、この印を見て止まる（板 TalkWaiting 4）。
      expect(room.wasStopped("req-never-sent")).toBe(false);
      expect(await room.stop("req-never-sent")).toEqual({
        outcome: "missing",
        turn: null,
      });
      expect(room.wasStopped("req-never-sent")).toBe(true);
    });

    it("試験故障 fail-after-chunk-once: 最初の塊が 1 個届いた直後に失敗で畳む（cut_off の再現）", async () => {
      const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
      try {
        const room = newRoom({ V2_TEST_FAULT: "fail-after-chunk-once" });
        const conversationId = newConversation();
        replies.queue.push([VALID_REPLY]);
        const events = await submitAndRun(room, {
          requestId: "req-s5",
          conversationId,
          text: "途中で切れる返事",
        });

        const kinds = events.events.map((item) => item.event.type);
        expect(kinds.filter((type) => type === "chunk")).toHaveLength(1);
        const last = events.events.at(-1)?.event;
        expect(last).toMatchObject({
          type: "error",
          code: "generation_failed",
          terminal: false,
        });
        expect(events.status).toBe("failed");

        // 再試行（retry:true）は故障が一回きりなので最後まで届く。
        replies.queue.push([VALID_REPLY]);
        const retried = await submitAndRun(room, {
          requestId: "req-s5",
          conversationId,
          text: "途中で切れる返事",
          retry: true,
        });
        expect(retried.status).toBe("succeeded");
        expect(retried.events.at(-1)?.event.type).toBe("done");
      } finally {
        errors.mockRestore();
      }
    });
  });

  describe("要約の係（RIT-72）", () => {
    it("要約の失敗は、届き終わった返事を失敗に戻さん（UR-4）", async () => {
      const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
      try {
        const room = newRoom();
        const conversationId = newConversation();
        replies.queue.push([VALID_REPLY]);
        summary.impl = async () => {
          throw new Error("summary model down");
        };
        const requestId = "req-sum-fail";
        const receipt = await room.submit({
          requestId,
          conversationId,
          text: "こんにちは",
          characterId,
        });
        expect(receipt.status).toBe("accepted");
        await room.alarm();
        const page = room.readEvents(requestId, 0);
        expect(page.status).toBe("succeeded");
        expect(page.events.map((item) => item.event.type)).toContain("done");
        expect(summary.calls).toBe(1);
        // 失敗は summary_failed だけを記録し、返事の失敗記録（chat_turn_failed）には触れん。
        await vi.waitFor(() => {
          const events = errors.mock.calls.map((call) => JSON.parse(String(call[0])).event);
          expect(events).toContain("summary_failed");
        });
        const events = errors.mock.calls.map((call) => JSON.parse(String(call[0])).event);
        expect(events).not.toContain("chat_turn_failed");
      } finally {
        errors.mockRestore();
      }
    });

    it("待ちの job が在る alarm では要約を回さん（FR-5）", async () => {
      const room = newRoom();
      const conversationId = newConversation();
      replies.queue.push([VALID_REPLY]);
      expect(
        (
          await room.submit({
            requestId: "req-sum-a",
            conversationId,
            text: "先",
            characterId,
          })
        ).status,
      ).toBe("accepted");
      // 直に queued の job を 1 本足す（alarm が走る時点で待ちが在る状態）。
      state.sqlite
        .prepare(
          "INSERT INTO jobs (id,character_id,conversation_id,text,digest,turn,status,created_at) VALUES (?,?,?,?,?,?,'queued',?)",
        )
        .run("req-sum-b", characterId, conversationId, "後", "digest-b", 2, Date.now() + 1000);
      await room.alarm();
      expect(room.readEvents("req-sum-a", 0).status).toBe("succeeded");
      expect(summary.calls).toBe(0);
      // 待ちが無くなった次の alarm では要約が回る。
      replies.queue.push([VALID_REPLY]);
      await room.alarm();
      expect(summary.calls).toBe(1);
    });

    it("発言が届いたら走っとる要約は止め、中断の後に次の生成が始まる（FR-5）", async () => {
      const room = newRoom();
      const conversationId = newConversation();
      replies.queue.push([VALID_REPLY]);
      let observedSignal: AbortSignal | undefined;
      let hung = true;
      // 止めの合図が来るまで終わらん要約（最初の 1 回だけ。2 回目以降は普通に済ませる）。
      summary.impl = (input) => {
        if (!hung) return Promise.resolve("idle");
        hung = false;
        return new Promise((resolve) => {
          observedSignal = input.signal;
          input.signal?.addEventListener(
            "abort",
            () => {
              replies.log.push("abort");
              resolve("aborted");
            },
            { once: true },
          );
        });
      };
      const first = await room.submit({
        requestId: "req-sum-first",
        conversationId,
        text: "先の発言",
        characterId,
      });
      expect(first.status).toBe("accepted");
      // alarm は返事の後で要約へ入る。要約が終わらんので await は後回し。
      const alarmRun = room.alarm();
      // 全部の試験が並ぶ環境でも要約が始まるまで待てるよう、締切は長めに取る。
      await vi.waitFor(() => expect(observedSignal).toBeDefined(), {
        timeout: 10_000,
      });
      expect(observedSignal?.aborted).toBe(false);

      const second = await room.submit({
        requestId: "req-sum-second",
        conversationId,
        text: "次の発言",
        characterId,
      });
      expect(second.status).toBe("accepted");
      expect(observedSignal?.aborted).toBe(true);
      await alarmRun;

      const callsBefore = replies.calls;
      // 2 つ目の返事は 1 つ目と別文にしとく（同じ文は反復判定で落ちて生成が失敗になる）。
      replies.queue.push([SECOND_REPLY]);
      // 実時間は測らん。runner が混むと上限を超えて落ちるため。
      // 要約のモックは中断で即座に解決するので、ここで確かめるのは中断と生成開始の順序まで。
      // 要約の終了待ちの有無はこの試験では検出できん。
      await room.alarm();
      const generated = room.readEvents("req-sum-second", 0);
      expect(generated.status).toBe("succeeded");
      expect(replies.calls).toBe(callsBefore + 1);
      expect(replies.log.slice(-2)).toEqual(["abort", "generate"]);
      // 止めた要約の後始末を待っとる間に見送った分は、最後に拾い直す。
      await vi.waitFor(() => expect(summary.calls).toBe(2));
    });

    it("要約の後始末が残っとる間の次回は、重ねずに終わってから拾う", async () => {
      const room = newRoom();
      const conversationId = newConversation();
      let finishFirst: ((value: string) => void) | undefined;
      summary.impl = () => {
        if (summary.calls === 1) {
          return new Promise<string>((resolve) => {
            finishFirst = resolve;
          });
        }
        return Promise.resolve("idle");
      };
      replies.queue.push([VALID_REPLY]);
      expect(
        (
          await room.submit({
            requestId: "req-sum-pending-a",
            conversationId,
            text: "先",
            characterId,
          })
        ).status,
      ).toBe("accepted");
      await room.alarm();
      expect(summary.calls).toBe(1);

      replies.queue.push([SECOND_REPLY]);
      expect(
        (
          await room.submit({
            requestId: "req-sum-pending-b",
            conversationId,
            text: "後",
            characterId,
          })
        ).status,
      ).toBe("accepted");
      await room.alarm();
      expect(room.readEvents("req-sum-pending-b", 0).status).toBe("succeeded");
      expect(summary.calls).toBe(1);

      finishFirst?.("aborted");
      await vi.waitFor(() => expect(summary.calls).toBe(2));
    });
  });
});
