// @vitest-environment node
// #189: 会話削除中に部屋へ遅れて届いた受付が蘇らないこと、受付と出来事が
// 削除後に残らないことを固定する。SQLite storage は本物の node:sqlite で回す。
import { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const engine = vi.hoisted(() => ({
  loadConversationTurnState: vi.fn(async () => ({ exists: true, turn: 1 })),
  loadHistory: vi.fn(async () => ({ conversationId: "conv-delete", turn: 1, history: [] })),
}));
const queue = vi.hoisted(() => ({
  publishMemoryJobs: vi.fn(async () => false),
}));
const summary = vi.hoisted(() => ({
  summarizeConversation: vi.fn(async () => "idle"),
}));

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    constructor(ctx: unknown, env: unknown) {
      Object.assign(this, { ctx, env });
    }
  },
  waitUntil: (job: Promise<unknown>) => void job.catch(() => undefined),
}));
vi.mock("./engine", () => ({
  loadConversationTurnState: engine.loadConversationTurnState,
  loadHistory: engine.loadHistory,
  loadStoredTurn: vi.fn(),
  startTurn: vi.fn(),
}));
vi.mock("./log", () => ({ reportFailure: vi.fn() }));
vi.mock("./memory-queue", () => ({
  publishMemoryJobs: queue.publishMemoryJobs,
  MEMORY_RETRY_DELAY_MS: 30_000,
}));
vi.mock("./summary-runner", () => ({ summarizeConversation: summary.summarizeConversation }));

const { ChatRoom } = await import("./chat-room");

type SqlValue = string | number | null;

const createState = () => {
  const sqlite = new DatabaseSync(":memory:");
  let alarm: number | null = null;
  return {
    sqlite,
    ctx: {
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
          alarm = at;
        },
        getAlarm: async () => alarm,
        deleteAlarm: async () => {
          alarm = null;
        },
      },
      waitUntil: (promise: Promise<unknown>) => void promise.catch(() => undefined),
    },
  };
};

describe("ChatRoom の会話削除", () => {
  let state: ReturnType<typeof createState>;
  let room: InstanceType<typeof ChatRoom>;

  beforeEach(() => {
    queue.publishMemoryJobs.mockClear();
    summary.summarizeConversation.mockClear();
    state = createState();
    room = new ChatRoom(state.ctx as unknown as DurableObjectState, {} as Cloudflare.Env);
  });

  afterEach(() => state.sqlite.close());

  it("作成中は拒否し、終わった後は受付と出来事を消して遅れた送信を止める", async () => {
    const first = await room.submit({
      requestId: "req-delete",
      characterId: "char-delete",
      conversationId: "conv-delete",
      text: "こんにちは",
    });
    expect(first.status).toBe("accepted");
    expect(await room.beginDelete("char-delete", "local")).toBe("busy");

    state.sqlite
      .prepare("UPDATE jobs SET status = 'succeeded', finished_at = 1 WHERE id = 'req-delete'")
      .run();
    state.sqlite
      .prepare("INSERT INTO events (job_id,event) VALUES ('req-delete',?)")
      .run(JSON.stringify({ type: "done", turn: 1, terminal: true }));

    expect(await room.beginDelete("char-delete", "local")).toBe("ready");
    expect(room.deletionState()).toEqual({
      state: "deleting",
      characterId: "char-delete",
      userId: "local",
    });
    expect(await room.finishDelete()).toBe("deleted");
    expect(state.sqlite.prepare("SELECT COUNT(*) AS n FROM jobs").get()?.n).toBe(0);
    expect(state.sqlite.prepare("SELECT COUNT(*) AS n FROM events").get()?.n).toBe(0);
    expect(state.sqlite.prepare("SELECT COUNT(*) AS n FROM withdrawn").get()?.n).toBe(0);
    expect(room.deletionState().state).toBe("deleting");

    const late = await room.submit({
      requestId: "req-late",
      characterId: "char-delete",
      conversationId: "conv-delete",
      text: "遅れた送信",
    });
    expect(late.status).toBe("deleted");
    expect(state.sqlite.prepare("SELECT COUNT(*) AS n FROM jobs").get()?.n).toBe(0);
  });

  it("alarm の後片付け中は削除を始めず、墓標のある部屋では alarm が記憶配送へ進まない", async () => {
    const internals = room as unknown as { running: boolean };
    internals.running = true;
    expect(await room.beginDelete("char-delete", "local")).toBe("busy");
    expect(room.deletionState().state).toBe("idle");
    internals.running = false;

    const queuedRoom = new ChatRoom(
      state.ctx as unknown as DurableObjectState,
      {
        MEMORY_QUEUE: {},
      } as unknown as Cloudflare.Env,
    );
    const receipt = await queuedRoom.submit({
      requestId: "req-before-delete",
      characterId: "char-delete",
      conversationId: "conv-delete",
      text: "先の発言",
    });
    expect(receipt.status).toBe("accepted");
    state.sqlite
      .prepare(
        "UPDATE jobs SET status = 'succeeded', finished_at = 1 WHERE id = 'req-before-delete'",
      )
      .run();
    expect(await queuedRoom.beginDelete("char-delete", "local")).toBe("ready");
    queue.publishMemoryJobs.mockClear();

    await queuedRoom.alarm();

    expect(queue.publishMemoryJobs).not.toHaveBeenCalled();
    expect(summary.summarizeConversation).not.toHaveBeenCalled();

    await queuedRoom.cancelDelete();
    expect(await state.ctx.storage.getAlarm()).not.toBeNull();
  });

  it("削除の取り消し後は受付へ戻れる", async () => {
    expect(await room.beginDelete("char-delete", "local")).toBe("ready");
    await room.cancelDelete();
    expect(room.deletionState().state).toBe("idle");

    const receipt = await room.submit({
      requestId: "req-after-cancel",
      characterId: "char-delete",
      conversationId: "conv-delete",
      text: "もう一度",
    });
    expect(receipt.status).toBe("accepted");
  });
});
