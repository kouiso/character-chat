// @vitest-environment node
import { FakeListChatModel } from "@langchain/core/utils/testing";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  characterContentSchema,
  characterTable,
  completeMemoryExtraction,
  createCharacterWithVersion,
  deleteAccountCascade,
  listRedactPendingSummaries,
  loadMemoryExtractionSource,
  readLearnedPreference,
  saveLearnedPreference,
  userTable,
  v2CharacterKeepTable,
  v2ConversationTable,
  v2MemoryJobTable,
  v2MemoryTombstoneTable,
  v2MessageTable,
  v2SummaryTable,
  hashMemorySource,
  type ExtractedMemory,
} from "@v2/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { openLocalD1, type LocalD1 } from "../../../../packages/db/src/test/local-d1";

import {
  consumeMemoryJobs,
  publishMemoryJobs,
  resolveMemoryExtractionModels,
  runMemoryExtraction,
  runSummaryRedact,
} from "./memory-queue";

const userId = `memory-queue-test-${crypto.randomUUID()}`;
const characterId = crypto.randomUUID();
const conversationId = crypto.randomUUID();
const jobId = crypto.randomUUID();
const now = Date.now();
const scope = { userId, characterId, conversationId };
const triggerName = "memory_queue_test_fail_queued";

describe("memory queue publisher", () => {
  let local: LocalD1;
  let persistRoot: string | undefined;

  beforeAll(async () => {
    persistRoot = await mkdtemp(join(tmpdir(), "v2-memory-queue-"));
    local = await openLocalD1({ persistRoot });
    await local.db.insert(userTable).values({
      id: userId,
      email: `${userId}@example.invalid`,
      createdAt: now,
    });
    await local.db.insert(characterTable).values({
      id: characterId,
      userId,
      name: "案内役",
      systemPrompt: "テスト用の案内役です。",
      greeting: "こんにちは。",
      tags: [],
      createdAt: now,
    });
    await local.db.batch([
      local.db.insert(v2ConversationTable).values({
        id: conversationId,
        userId,
        characterId,
        threadId: conversationId,
        promptVersion: "test",
        createdAt: now,
        updatedAt: now,
      }),
      local.db.insert(v2MessageTable).values({
        id: jobId,
        conversationId,
        turn: 1,
        role: "user",
        content: "私は紅茶が好きです。",
        createdAt: now,
      }),
      local.db.insert(v2MemoryJobTable).values({
        id: jobId,
        sourceMessageId: jobId,
        sourceTurn: 1,
        conversationId,
        userId,
        characterId,
        createdAt: now,
        updatedAt: now,
      }),
    ]);
  }, 120_000);

  afterAll(async () => {
    if (local) {
      await local.d1.exec(`DROP TRIGGER IF EXISTS ${triggerName}`);
      await local.d1
        .prepare("DELETE FROM v2_memory WHERE conversation_id = ?")
        .bind(conversationId)
        .run();
      await local.d1
        .prepare("DELETE FROM v2_summary WHERE conversation_id = ?")
        .bind(conversationId)
        .run();
      await local.d1
        .prepare("DELETE FROM v2_memory_tombstone WHERE conversation_id = ?")
        .bind(conversationId)
        .run();
      await local.d1
        .prepare("DELETE FROM v2_memory_job WHERE conversation_id = ?")
        .bind(conversationId)
        .run();
      await local.d1
        .prepare("DELETE FROM v2_message WHERE conversation_id = ?")
        .bind(conversationId)
        .run();
      await local.d1.prepare("DELETE FROM v2_conversation WHERE id = ?").bind(conversationId).run();
      await local.d1.prepare("DELETE FROM character WHERE id = ?").bind(characterId).run();
      await local.d1.prepare("DELETE FROM user WHERE id = ?").bind(userId).run();
      await local.dispose();
    }
    if (persistRoot) await rm(persistRoot, { recursive: true, force: true });
  });

  it("keeps a delivery eligible when its accepted send cannot be marked queued", async () => {
    const delivered: { body: unknown }[] = [];
    let sends = 0;
    const queue = {
      sendBatch: vi.fn(async (messages: Iterable<{ body: unknown }>) => {
        sends += 1;
        const batch = [...messages];
        if (sends <= 4) throw new Error("queue offline");
        delivered.push(...batch);
      }),
    } as unknown as Parameters<typeof publishMemoryJobs>[1];
    const beforeSend = vi.fn(async () => undefined);

    for (let attempt = 0; attempt < 4; attempt += 1) {
      await expect(publishMemoryJobs(local.db, queue, scope, beforeSend)).resolves.toBe(true);
    }

    await local.d1.exec(
      `CREATE TRIGGER ${triggerName} BEFORE UPDATE OF state ON v2_memory_job WHEN NEW.state = 'queued' BEGIN SELECT RAISE(ABORT, 'test queued-state failure'); END`,
    );
    let publishError: unknown;
    try {
      await publishMemoryJobs(local.db, queue, scope, beforeSend);
    } catch (error) {
      publishError = error;
    }
    await local.d1.exec(`DROP TRIGGER ${triggerName}`);

    const job = await local.d1
      .prepare("SELECT state, publish_attempts AS publishAttempts FROM v2_memory_job WHERE id = ?")
      .bind(jobId)
      .first<{ state: string; publishAttempts: number }>();
    expect(job).toMatchObject({ state: "pending", publishAttempts: 4 });
    expect(publishError).toBeDefined();
    expect(await loadMemoryExtractionSource(local.db, jobId)).not.toBeNull();

    const delivery = delivered[0];
    if (!delivery) throw new Error("accepted queue delivery missing");
    const ack = vi.fn();
    const retry = vi.fn();
    const batch: MessageBatch<unknown> = {
      queue: "local-memory",
      ackAll: vi.fn(),
      retryAll: vi.fn(),
      metadata: { metrics: { backlogCount: 0, backlogBytes: 0 } },
      messages: [
        {
          id: "accepted-delivery",
          timestamp: new Date(),
          body: delivery.body,
          attempts: 1,
          ack,
          retry,
        },
      ],
    };
    await consumeMemoryJobs(batch, {
      DB: local.d1,
      APP_ENV: "test",
      V2_FAKE_MODEL: "1",
      V2_MODEL: "unused",
      OPENROUTER_API_KEY: "",
      V2_RAG_ENABLED: "0",
    });
    expect(ack).toHaveBeenCalledOnce();
    const completed = await local.d1
      .prepare("SELECT state FROM v2_memory_job WHERE id = ?")
      .bind(jobId)
      .first<{ state: string }>();
    expect(completed?.state).toBe("completed");
  });

  it("キャラの方針が許さん種類の記憶は保存せず、方針は会話が固定した版から読む", async () => {
    const content = characterContentSchema.parse({
      name: "方針役",
      personality: "案内役",
      speechStyle: "丁寧",
      greeting: "こんにちは。",
      memoryInstruction: "好みだけを記憶せよ",
      memoryKinds: ["preference"],
    });
    const created = await createCharacterWithVersion(local.db, userId, content);
    const policyConversationId = crypto.randomUUID();
    const policyJobId = crypto.randomUUID();
    try {
      await local.db.batch([
        local.db.insert(v2ConversationTable).values({
          id: policyConversationId,
          userId,
          characterId: created.id,
          threadId: policyConversationId,
          promptVersion: "test",
          characterVersionId: created.versionId,
          createdAt: now,
          updatedAt: now,
        }),
        local.db.insert(v2MessageTable).values({
          id: policyJobId,
          conversationId: policyConversationId,
          turn: 1,
          role: "user",
          content: "私は紅茶が好きです。",
          createdAt: now,
        }),
        local.db.insert(v2MemoryJobTable).values({
          id: policyJobId,
          sourceMessageId: policyJobId,
          sourceTurn: 1,
          conversationId: policyConversationId,
          userId,
          characterId: created.id,
          createdAt: now,
          updatedAt: now,
        }),
      ]);
      const ack = vi.fn();
      const batch: MessageBatch<unknown> = {
        queue: "local-memory",
        ackAll: vi.fn(),
        retryAll: vi.fn(),
        metadata: { metrics: { backlogCount: 0, backlogBytes: 0 } },
        messages: [
          {
            id: "policy-delivery",
            timestamp: new Date(),
            body: { jobId: policyJobId },
            attempts: 1,
            ack,
            retry: vi.fn(),
          },
        ],
      };
      // 偽モデルは fact を返すが、方針は preference のみ許すので記憶は増えん。
      await consumeMemoryJobs(batch, {
        DB: local.d1,
        APP_ENV: "test",
        V2_FAKE_MODEL: "1",
        V2_MODEL: "unused",
        OPENROUTER_API_KEY: "",
        V2_RAG_ENABLED: "0",
      });
      expect(ack).toHaveBeenCalledOnce();
      const memories = await local.d1
        .prepare("SELECT id FROM v2_memory WHERE conversation_id = ?")
        .bind(policyConversationId)
        .all();
      expect(memories.results).toEqual([]);
      const job = await local.d1
        .prepare("SELECT state FROM v2_memory_job WHERE id = ?")
        .bind(policyJobId)
        .first<{ state: string }>();
      expect(job?.state).toBe("completed");
    } finally {
      await local.d1
        .prepare("DELETE FROM v2_memory_job WHERE conversation_id = ?")
        .bind(policyConversationId)
        .run();
      await local.d1
        .prepare("DELETE FROM v2_message WHERE conversation_id = ?")
        .bind(policyConversationId)
        .run();
      await local.d1
        .prepare("DELETE FROM v2_conversation WHERE id = ?")
        .bind(policyConversationId)
        .run();
      await local.d1
        .prepare("DELETE FROM character_revision WHERE character_id = ?")
        .bind(created.id)
        .run();
      await local.d1
        .prepare("DELETE FROM character_version WHERE character_id = ?")
        .bind(created.id)
        .run();
      await local.d1.prepare("DELETE FROM character WHERE id = ?").bind(created.id).run();
    }
  });

  it("好みの保存が一度だけ失敗しても、その場でやり直しておぼえる", async () => {
    const id = crypto.randomUUID();
    await local.db.batch([
      local.db.insert(v2MessageTable).values({
        id,
        conversationId,
        turn: 91,
        role: "user",
        content: "俺のことはハルって呼んで。",
        createdAt: now,
      }),
      local.db.insert(v2MemoryJobTable).values({
        id,
        sourceMessageId: id,
        sourceTurn: 91,
        conversationId,
        userId,
        characterId,
        createdAt: now,
        updatedAt: now,
      }),
    ]);
    let failures = 1;
    const flaky = new Proxy(local.d1, {
      get: (target, name) => {
        if (name === "prepare") {
          return (sql: string) => {
            if (failures > 0 && sql.includes("INSERT INTO v2_learned_preference")) {
              failures -= 1;
              throw new Error("一時的な失敗");
            }
            return target.prepare(sql);
          };
        }
        const member = Reflect.get(target, name);
        return typeof member === "function" ? member.bind(target) : member;
      },
    });
    await consumeMemoryJobs(
      {
        queue: "local-memory",
        ackAll: vi.fn(),
        retryAll: vi.fn(),
        metadata: { metrics: { backlogCount: 0, backlogBytes: 0 } },
        messages: [
          {
            id: "preference-flaky",
            timestamp: new Date(),
            body: { jobId: id },
            attempts: 1,
            ack: vi.fn(),
            retry: vi.fn(),
          },
        ],
      },
      {
        DB: flaky,
        APP_ENV: "test",
        V2_FAKE_MODEL: "1",
        V2_MODEL: "unused",
        OPENROUTER_API_KEY: "",
        V2_RAG_ENABLED: "0",
      },
    );
    expect(failures).toBe(0);
    // 保存する値には覚え元の発言の id も付くので、画面と同じ読み方で確かめる
    const { callName } = await readLearnedPreference(local.d1, userId);
    expect(callName?.value).toBe("ハル");
  });

  it("好みの保存が失敗しても記憶の配送は ack される", async () => {
    const id = crypto.randomUUID();
    await local.db.batch([
      local.db.insert(v2MessageTable).values({
        id,
        conversationId,
        turn: 90,
        role: "user",
        content: "俺のことはユウって呼んで。",
        createdAt: now,
      }),
      local.db.insert(v2MemoryJobTable).values({
        id,
        sourceMessageId: id,
        sourceTurn: 90,
        conversationId,
        userId,
        characterId,
        createdAt: now,
        updatedAt: now,
      }),
    ]);
    const ack = vi.fn();
    const retry = vi.fn();
    // 好みの表だけを一時的に無くして、覚える側の書き込みを失敗させる
    await local.d1.exec("ALTER TABLE v2_learned_preference RENAME TO v2_learned_preference_off");
    try {
      await consumeMemoryJobs(
        {
          queue: "local-memory",
          ackAll: vi.fn(),
          retryAll: vi.fn(),
          metadata: { metrics: { backlogCount: 0, backlogBytes: 0 } },
          messages: [
            {
              id: "preference-failure",
              timestamp: new Date(),
              body: { jobId: id },
              attempts: 1,
              ack,
              retry,
            },
          ],
        },
        {
          DB: local.d1,
          APP_ENV: "test",
          V2_FAKE_MODEL: "1",
          V2_MODEL: "unused",
          OPENROUTER_API_KEY: "",
          V2_RAG_ENABLED: "0",
        },
      );
    } finally {
      await local.d1.exec("ALTER TABLE v2_learned_preference_off RENAME TO v2_learned_preference");
    }
    expect(ack).toHaveBeenCalledOnce();
    expect(retry).not.toHaveBeenCalled();
  });

  const addTalk = (id: string, turn: number, content: string) =>
    local.db.batch([
      local.db
        .insert(v2MessageTable)
        .values({ id, conversationId, turn, role: "user", content, createdAt: now + turn }),
      local.db.insert(v2MemoryJobTable).values({
        id,
        sourceMessageId: id,
        sourceTurn: turn,
        conversationId,
        userId,
        characterId,
        createdAt: now,
        updatedAt: now,
      }),
    ]);
  const fakeEnv = {
    APP_ENV: "test",
    V2_FAKE_MODEL: "1",
    V2_MODEL: "unused",
    OPENROUTER_API_KEY: "",
    V2_RAG_ENABLED: "0",
  } as const;
  const deliver = async (id: string, attempts: number, DB = local.d1) => {
    const ack = vi.fn();
    const retry = vi.fn();
    await consumeMemoryJobs(
      {
        queue: "local-memory",
        ackAll: vi.fn(),
        retryAll: vi.fn(),
        metadata: { metrics: { backlogCount: 0, backlogBytes: 0 } },
        messages: [
          { id: "delivery", timestamp: new Date(), body: { jobId: id }, attempts, ack, retry },
        ],
      },
      { ...fakeEnv, DB },
    );
    return { ack, retry };
  };

  it("好みの保存が 3 回とも失敗したら、そこでやめて 1 回だけ知らせる", async () => {
    const id = crypto.randomUUID();
    await addTalk(id, 92, "俺のことはアキって呼んで。");
    let tries = 0;
    const broken = new Proxy(local.d1, {
      get: (target, name) => {
        if (name === "prepare") {
          return (sql: string) => {
            if (sql.includes("INSERT INTO v2_learned_preference")) {
              tries += 1;
              throw new Error("続く失敗");
            }
            return target.prepare(sql);
          };
        }
        const member = Reflect.get(target, name);
        return typeof member === "function" ? member.bind(target) : member;
      },
    });
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const { ack, retry } = await deliver(id, 1, broken);
      expect(tries).toBe(3);
      const reports = errorLog.mock.calls.filter(([line]) =>
        String(line).includes("preference_learn_failed"),
      );
      expect(reports).toHaveLength(1);
      expect(String(reports[0][0])).toContain(id);
      expect(ack).toHaveBeenCalledOnce();
      expect(retry).not.toHaveBeenCalled();
    } finally {
      errorLog.mockRestore();
    }
  });

  it("発言を受け取ると、期限の過ぎた「元に戻す」の控えを消す", async () => {
    const id = crypto.randomUUID();
    await addTalk(id, 94, "x");
    await saveLearnedPreference(local.d1, userId, "callName", "見本", 1);
    await saveLearnedPreference(local.d1, userId, "callName", "", 2);
    await deliver(id, 1);
    const { results } = await local.d1
      .prepare("SELECT value FROM v2_learned_preference WHERE user_id = ? AND \"key\" LIKE 'undo%'")
      .bind(userId)
      .all();
    expect(results).toEqual([]);
  });

  it("記憶を保存した後に落ちても、再配送で好みだけを覚える", async () => {
    const id = crypto.randomUUID();
    await addTalk(id, 93, "俺のことはナツって呼んで。");
    const source = await loadMemoryExtractionSource(local.db, id);
    if (!source) throw new Error("抜き出す発言が無い");
    // 記憶の保存まで終えて、好みを覚える前に落ちた所
    await runMemoryExtraction(local.db, { ...fakeEnv, DB: local.d1 }, source);
    const callName = async () => (await readLearnedPreference(local.d1, userId)).callName?.value;
    await expect(callName()).resolves.not.toBe("ナツ");

    const { ack } = await deliver(id, 2);
    expect(ack).toHaveBeenCalledOnce();
    await expect(callName()).resolves.toBe("ナツ");
  });

  it.each([
    { name: "保存の前", savedFirst: false },
    { name: "保存の後", savedFirst: true },
  ])(
    "公式キャラの抽出中（$name）にアカウントが消えても、記憶と好みを書き戻さない",
    async ({ savedFirst }) => {
      const leavingUserId = `leaving-${crypto.randomUUID()}`;
      const officialId = crypto.randomUUID();
      const talkId = crypto.randomUUID();
      const id = crypto.randomUUID();
      await local.db.batch([
        local.db.insert(characterTable).values({
          id: officialId,
          userId,
          name: "公式の子",
          systemPrompt: "テスト用です。",
          greeting: "",
          tags: ["職場"],
          isOfficial: true,
          createdAt: now,
        }),
        local.db.insert(v2ConversationTable).values({
          id: talkId,
          userId: leavingUserId,
          characterId: officialId,
          threadId: talkId,
          promptVersion: "test",
          createdAt: now,
          updatedAt: now,
        }),
        local.db
          .insert(v2CharacterKeepTable)
          .values({ characterId: officialId, userId: leavingUserId, keptAt: now }),
        local.db.insert(v2MessageTable).values({
          id,
          conversationId: talkId,
          turn: 1,
          role: "user",
          content: "俺のことはハルって呼んで。",
          createdAt: now,
        }),
        local.db.insert(v2MemoryJobTable).values({
          id,
          conversationId: talkId,
          userId: leavingUserId,
          characterId: officialId,
          sourceMessageId: id,
          sourceTurn: 1,
          createdAt: now,
          updatedAt: now,
        }),
      ]);
      const countRows = async (sql: string, value: string) =>
        (await local.d1.prepare(sql).bind(value).first<{ n: number }>())?.n;
      const memories = "SELECT COUNT(*) AS n FROM v2_memory WHERE id LIKE ? || ':%'";
      let savedAtDelete: number | undefined;
      const deleteAccount = async () => {
        savedAtDelete = await countRows(memories, id);
        await deleteAccountCascade(local.d1, [leavingUserId]);
      };
      // 抽出の結果は batch 1 回で保存されるので、その前か後ろでアカウントを消す
      const racing = new Proxy(local.d1, {
        get: (target, name) => {
          if (name === "batch" && savedAtDelete === undefined) {
            return async (statements: D1PreparedStatement[]) => {
              if (!savedFirst) await deleteAccount();
              const result = await target.batch(statements);
              if (savedFirst) await deleteAccount();
              return result;
            };
          }
          const member = Reflect.get(target, name);
          return typeof member === "function" ? member.bind(target) : member;
        },
      });
      await consumeMemoryJobs(
        {
          queue: "local-memory",
          ackAll: vi.fn(),
          retryAll: vi.fn(),
          metadata: { metrics: { backlogCount: 0, backlogBytes: 0 } },
          messages: [
            {
              id: "leaving",
              timestamp: new Date(),
              body: { jobId: id },
              attempts: 1,
              ack: vi.fn(),
              retry: vi.fn(),
            },
          ],
        },
        {
          DB: racing,
          APP_ENV: "test",
          V2_FAKE_MODEL: "1",
          V2_MODEL: "unused",
          OPENROUTER_API_KEY: "",
          V2_RAG_ENABLED: "0",
        },
      );
      expect(savedAtDelete).toBe(savedFirst ? 1 : 0);
      expect(await countRows(memories, id)).toBe(0);
      expect(
        await countRows(
          "SELECT COUNT(*) AS n FROM v2_learned_preference WHERE user_id = ?",
          leavingUserId,
        ),
      ).toBe(0);
      await local.d1.prepare("DELETE FROM character WHERE id = ?").bind(officialId).run();
    },
  );

  it("覚える種類が空の版ではモデルを 1 回も呼ばず、記憶 0 件で仕事を完了にする", async () => {
    const content = characterContentSchema.parse({
      name: "無記憶役",
      personality: "案内役",
      speechStyle: "丁寧",
      greeting: "こんにちは。",
      memoryInstruction: "何でも覚えてよい",
      memoryKinds: [],
    });
    const created = await createCharacterWithVersion(local.db, userId, content);
    const emptyConversationId = crypto.randomUUID();
    const emptyJobId = crypto.randomUUID();
    const invoke = vi.spyOn(FakeListChatModel.prototype, "invoke");
    try {
      await local.db.batch([
        local.db.insert(v2ConversationTable).values({
          id: emptyConversationId,
          userId,
          characterId: created.id,
          threadId: emptyConversationId,
          promptVersion: "test",
          characterVersionId: created.versionId,
          createdAt: now,
          updatedAt: now,
        }),
        local.db.insert(v2MessageTable).values({
          id: emptyJobId,
          conversationId: emptyConversationId,
          turn: 1,
          role: "user",
          content: "私は紅茶が好きです。",
          createdAt: now,
        }),
        local.db.insert(v2MemoryJobTable).values({
          id: emptyJobId,
          sourceMessageId: emptyJobId,
          sourceTurn: 1,
          conversationId: emptyConversationId,
          userId,
          characterId: created.id,
          createdAt: now,
          updatedAt: now,
        }),
      ]);
      const ack = vi.fn();
      const batch: MessageBatch<unknown> = {
        queue: "local-memory",
        ackAll: vi.fn(),
        retryAll: vi.fn(),
        metadata: { metrics: { backlogCount: 0, backlogBytes: 0 } },
        messages: [
          {
            id: "empty-kinds-delivery",
            timestamp: new Date(),
            body: { jobId: emptyJobId },
            attempts: 1,
            ack,
            retry: vi.fn(),
          },
        ],
      };
      await consumeMemoryJobs(batch, {
        DB: local.d1,
        APP_ENV: "test",
        V2_FAKE_MODEL: "1",
        V2_MODEL: "unused",
        OPENROUTER_API_KEY: "",
        V2_RAG_ENABLED: "0",
      });
      expect(ack).toHaveBeenCalledOnce();
      // 種類が空なら抜き出しのモデルは 0 回（お金を使わん契約）
      expect(invoke).not.toHaveBeenCalled();
      const memories = await local.d1
        .prepare("SELECT id FROM v2_memory WHERE conversation_id = ?")
        .bind(emptyConversationId)
        .all();
      expect(memories.results).toEqual([]);
      const job = await local.d1
        .prepare("SELECT state FROM v2_memory_job WHERE id = ?")
        .bind(emptyJobId)
        .first<{ state: string }>();
      expect(job?.state).toBe("completed");
    } finally {
      invoke.mockRestore();
      await local.d1
        .prepare("DELETE FROM v2_memory WHERE conversation_id = ?")
        .bind(emptyConversationId)
        .run();
      await local.d1
        .prepare("DELETE FROM v2_memory_job WHERE conversation_id = ?")
        .bind(emptyConversationId)
        .run();
      await local.d1
        .prepare("DELETE FROM v2_message WHERE conversation_id = ?")
        .bind(emptyConversationId)
        .run();
      await local.d1
        .prepare("DELETE FROM v2_conversation WHERE id = ?")
        .bind(emptyConversationId)
        .run();
      await local.d1
        .prepare("DELETE FROM character_revision WHERE character_id = ?")
        .bind(created.id)
        .run();
      await local.d1
        .prepare("DELETE FROM character_version WHERE character_id = ?")
        .bind(created.id)
        .run();
      await local.d1.prepare("DELETE FROM character WHERE id = ?").bind(created.id).run();
    }
  });

  // RIT-74 FR-5: 索引の失敗は retry で戻し、やり直しの配りでは抽出を呼ばずに索引だけやり直す。
  // 5 回目の失敗は index_failed で ack（job は completed のまま、運用の口で戻すまで拾われない）。
  it("索引の失敗は retry、やり直しは索引だけ、5 回目は index_failed で ack", async () => {
    const memory: ExtractedMemory = {
      kind: "preference",
      content: "紅茶が好きです。",
      subject: "",
      category: "long",
      importance: 3,
      validFrom: null,
      validUntil: null,
    };
    const vector = Array.from({ length: 1024 }, (_, index) => (index === 0 ? 1 : 0));
    const convId = crypto.randomUUID();
    const jobA = crypto.randomUUID();
    const jobB = crypto.randomUUID();
    try {
      await local.db.batch([
        local.db.insert(v2ConversationTable).values({
          id: convId,
          userId,
          characterId,
          threadId: convId,
          promptVersion: "test",
          createdAt: now,
          updatedAt: now,
        }),
        ...[jobA, jobB].map((id) =>
          local.db.insert(v2MessageTable).values({
            id,
            conversationId: convId,
            turn: id === jobA ? 1 : 2,
            role: "user",
            content: `私は${memory.content}`,
            createdAt: now,
          }),
        ),
        ...[jobA, jobB].map((id) =>
          local.db.insert(v2MemoryJobTable).values({
            id,
            sourceMessageId: id,
            sourceTurn: id === jobA ? 1 : 2,
            conversationId: convId,
            userId,
            characterId,
            createdAt: now,
            updatedAt: now,
          }),
        ),
      ]);
      // 抜き出し済み（state=completed）の job を作る — 記憶の行は在るが embedding は無い。
      for (const id of [jobA, jobB]) {
        const source = await loadMemoryExtractionSource(local.db, id);
        if (!source) throw new Error("missing source");
        await completeMemoryExtraction(local.db, source, [
          { ...memory, content: `私は${memory.content}` },
        ]);
      }

      const runMock = vi.fn().mockResolvedValue({ data: [vector] });
      const upsertMock = vi.fn().mockResolvedValue({ ids: [], count: 0 });
      const workerEnv = {
        DB: local.d1,
        APP_ENV: "test",
        V2_FAKE_MODEL: "1",
        V2_MODEL: "unused",
        OPENROUTER_API_KEY: "",
        V2_RAG_ENABLED: "1",
        AI: { run: runMock as unknown as Ai["run"] },
        MEMORY_INDEX: {
          upsert: upsertMock as unknown as VectorizeIndex["upsert"],
          query: vi.fn() as unknown as VectorizeIndex["query"],
        },
      };
      const delivery = (
        jobId: string,
        attempts: number,
        ack: () => void,
        retry: () => void,
      ): MessageBatch<unknown> => ({
        queue: "local-memory",
        ackAll: vi.fn(),
        retryAll: vi.fn(),
        metadata: { metrics: { backlogCount: 0, backlogBytes: 0 } },
        messages: [
          {
            id: `d-${jobId}-${attempts}`,
            timestamp: new Date(),
            body: { jobId },
            attempts,
            ack,
            retry,
          },
        ],
      });
      const invoke = vi.spyOn(FakeListChatModel.prototype, "invoke");
      try {
        // 1 回目の失敗: retry({delaySeconds:30})・ack 無し・index_attempts=1
        upsertMock.mockRejectedValueOnce(new Error("vectorize offline"));
        const ack1 = vi.fn();
        const retry1 = vi.fn();
        await consumeMemoryJobs(delivery(jobA, 1, ack1, retry1), workerEnv);
        expect(retry1).toHaveBeenCalledWith({ delaySeconds: 30 });
        expect(ack1).not.toHaveBeenCalled();
        // 2 回目の配りは成功 → 索引だけがやり直される（抽出のモデルは 1 回も呼ばれない）
        const ack2 = vi.fn();
        const retry2 = vi.fn();
        await consumeMemoryJobs(delivery(jobA, 2, ack2, retry2), workerEnv);
        expect(ack2).toHaveBeenCalledOnce();
        expect(invoke).not.toHaveBeenCalled();
        const memoryRow = await local.d1
          .prepare("SELECT length(embedding) AS bytes FROM v2_memory WHERE id = ?")
          .bind(`${jobA}:0`)
          .first<{ bytes: number | null }>();
        expect(memoryRow?.bytes).toBe(4096);
        const jobRow = await local.d1
          .prepare("SELECT index_attempts AS n FROM v2_memory_job WHERE id = ?")
          .bind(jobA)
          .first<{ n: number }>();
        expect(jobRow?.n).toBe(1);

        // 配り 1〜4 回目で upsert が投げる → retry({delaySeconds:30})・ack 無し
        for (const attempts of [1, 2, 3, 4]) {
          upsertMock.mockRejectedValueOnce(new Error("vectorize offline"));
          const ack3 = vi.fn();
          const retry3 = vi.fn();
          await consumeMemoryJobs(delivery(jobB, attempts, ack3, retry3), workerEnv);
          expect(retry3).toHaveBeenCalledWith({ delaySeconds: 30 });
          expect(ack3).not.toHaveBeenCalled();
        }
        // 5 回目の失敗は index_failed で ack。retry は呼ばれない。
        upsertMock.mockRejectedValueOnce(new Error("vectorize offline"));
        const ack5 = vi.fn();
        const retry5 = vi.fn();
        await consumeMemoryJobs(delivery(jobB, 5, ack5, retry5), workerEnv);
        expect(ack5).toHaveBeenCalledOnce();
        expect(retry5).not.toHaveBeenCalled();
        const terminal = await local.d1
          .prepare(
            "SELECT state, error_code AS errorCode, index_attempts AS n FROM v2_memory_job WHERE id = ?",
          )
          .bind(jobB)
          .first<{ state: string; errorCode: string | null; n: number }>();
        expect(terminal).toMatchObject({
          state: "completed",
          errorCode: "index_failed",
          n: 5,
        });
      } finally {
        invoke.mockRestore();
      }
    } finally {
      await local.d1.prepare("DELETE FROM v2_memory WHERE conversation_id = ?").bind(convId).run();
      await local.d1
        .prepare("DELETE FROM v2_memory_job WHERE conversation_id = ?")
        .bind(convId)
        .run();
      await local.d1.prepare("DELETE FROM v2_message WHERE conversation_id = ?").bind(convId).run();
      await local.d1.prepare("DELETE FROM v2_conversation WHERE id = ?").bind(convId).run();
    }
  });

  it("summary_redact の配送は待ちの要約を墓標の本文で伏せ直して ack する（RIT-94）", async () => {
    // 消した記憶が残った体の要約を植える
    const summaryId = `sum-${crypto.randomUUID()}`;
    await local.db.insert(v2SummaryTable).values({
      id: summaryId,
      conversationId,
      level: 1,
      coveredTo: 1,
      text: "相手は紅茶が好き。他の出来事。",
      redactPending: 1,
      createdAt: Date.now(),
    });
    await local.db.insert(v2MemoryTombstoneTable).values({
      conversationId,
      contentHash: await hashMemorySource("紅茶が好き"),
      content: "紅茶が好き",
      createdAt: Date.now(),
    });

    const ack = vi.fn();
    const batch: MessageBatch<unknown> = {
      queue: "local-memory",
      ackAll: vi.fn(),
      retryAll: vi.fn(),
      metadata: { metrics: { backlogCount: 0, backlogBytes: 0 } },
      messages: [
        {
          id: "redact-delivery",
          timestamp: new Date(),
          // 体は type と conversationId だけ — 本文は D1 の墓標から読む（NFR-2）
          body: { type: "summary_redact", conversationId },
          attempts: 1,
          ack,
          retry: vi.fn(),
        },
      ],
    };
    await consumeMemoryJobs(batch, {
      DB: local.d1,
      APP_ENV: "test",
      V2_FAKE_MODEL: "1",
      V2_MODEL: "unused",
      OPENROUTER_API_KEY: "",
      V2_RAG_ENABLED: "0",
    });
    expect(ack).toHaveBeenCalledOnce();
    const summary = await local.d1
      .prepare("SELECT text, redact_pending AS pending FROM v2_summary WHERE id = ?")
      .bind(summaryId)
      .first<{ text: string; pending: number }>();
    expect(summary?.pending).toBe(0);
    expect(summary?.text).not.toContain("紅茶が好き");
    expect(await listRedactPendingSummaries(local.db, conversationId)).toEqual([]);
  });

  it("伏せ直しが失敗したら retry、4 回目の失敗で要約の行を消して ack（FR-4）", async () => {
    const keepId = `keep-${crypto.randomUUID()}`;
    const doomedId = `doomed-${crypto.randomUUID()}`;
    await local.db.insert(v2SummaryTable).values({
      id: keepId,
      conversationId,
      level: 1,
      coveredTo: 2,
      text: "残る要約",
      redactPending: 1,
      createdAt: Date.now(),
    });
    await local.db.insert(v2SummaryTable).values({
      id: doomedId,
      conversationId,
      level: 1,
      coveredTo: 3,
      text: "消える要約",
      redactPending: 1,
      createdAt: Date.now(),
    });

    // 失敗するモデル → retry（要約は待ちのまま）
    const retry = vi.fn();
    const ackEarly = vi.fn();
    const throwing = new FakeListChatModel({ responses: [] });
    await runSummaryRedact(
      local.db,
      {},
      throwing,
      { attempts: 2, ack: ackEarly, retry },
      conversationId,
    );
    expect(retry).toHaveBeenCalledOnce();
    expect(ackEarly).not.toHaveBeenCalled();
    expect(await listRedactPendingSummaries(local.db, conversationId)).toHaveLength(2);

    // 4 回目の失敗: 待ちの行を 1 行ずつ消して ack（要約は次の summarize で作り直される）
    const ackLate = vi.fn();
    const retryLate = vi.fn();
    await runSummaryRedact(
      local.db,
      {},
      new FakeListChatModel({ responses: [] }),
      { attempts: 4, ack: ackLate, retry: retryLate },
      conversationId,
    );
    expect(ackLate).toHaveBeenCalledOnce();
    expect(retryLate).not.toHaveBeenCalled();
    const remaining = await local.d1
      .prepare("SELECT id FROM v2_summary WHERE id IN (?, ?)")
      .bind(keepId, doomedId)
      .all();
    expect(remaining.results).toEqual([]);
    expect(await listRedactPendingSummaries(local.db, conversationId)).toEqual([]);
  });

  // 1 件の予約を会話・発言・job の 3 行で仕込む。
  const seedJob = async (text: string) => {
    const seedConversationId = crypto.randomUUID();
    const seedJobId = crypto.randomUUID();
    await local.db.batch([
      local.db.insert(v2ConversationTable).values({
        id: seedConversationId,
        userId,
        characterId,
        threadId: seedConversationId,
        promptVersion: "test",
        createdAt: now,
        updatedAt: now,
      }),
      local.db.insert(v2MessageTable).values({
        id: seedJobId,
        conversationId: seedConversationId,
        turn: 1,
        role: "user",
        content: text,
        createdAt: now,
      }),
      local.db.insert(v2MemoryJobTable).values({
        id: seedJobId,
        sourceMessageId: seedJobId,
        sourceTurn: 1,
        conversationId: seedConversationId,
        userId,
        characterId,
        createdAt: now,
        updatedAt: now,
      }),
    ]);
    const source = await loadMemoryExtractionSource(local.db, seedJobId);
    if (!source) throw new Error("source missing");
    return { source, seedJobId, seedConversationId };
  };

  const cleanupSeed = async (seedConversationId: string) => {
    await local.d1
      .prepare("DELETE FROM v2_memory WHERE conversation_id = ?")
      .bind(seedConversationId)
      .run();
    await local.d1
      .prepare("DELETE FROM v2_memory_job WHERE conversation_id = ?")
      .bind(seedConversationId)
      .run();
    await local.d1
      .prepare("DELETE FROM v2_message WHERE conversation_id = ?")
      .bind(seedConversationId)
      .run();
    await local.d1
      .prepare("DELETE FROM v2_conversation WHERE id = ?")
      .bind(seedConversationId)
      .run();
  };

  it("1 本目のモデルが投げると 2 本目で保存する（FR-8）", async () => {
    const { source, seedJobId, seedConversationId } = await seedJob("私は紅茶が好きです。");
    try {
      const throwing = new FakeListChatModel({ responses: [] });
      const good = new FakeListChatModel({
        responses: [
          JSON.stringify({
            memories: [
              {
                kind: "preference",
                content: "紅茶が好き",
                subject: "好きな飲み物",
                category: "long",
                importance: 3,
                validFrom: null,
                validUntil: null,
              },
            ],
          }),
        ],
      });
      await runMemoryExtraction(local.db, { DB: local.d1 }, source, [throwing, good]);
      const memories = await local.d1
        .prepare("SELECT content, subject, category FROM v2_memory WHERE conversation_id = ?")
        .bind(seedConversationId)
        .all<{ content: string; subject: string; category: string }>();
      expect(memories.results).toEqual([
        { content: "紅茶が好き", subject: "好きな飲み物", category: "long" },
      ]);
      const job = await local.d1
        .prepare("SELECT state FROM v2_memory_job WHERE id = ?")
        .bind(seedJobId)
        .first<{ state: string }>();
      expect(job?.state).toBe("completed");
    } finally {
      await cleanupSeed(seedConversationId);
    }
  });

  it("セーフモードが入の利用者は V2_SAFE_MODEL_CHAIN、切は V2_MODEL_CHAIN を使う（FR-8）", async () => {
    const env = {
      DB: local.d1,
      APP_ENV: "staging",
      OPENROUTER_API_KEY: "test-key",
      V2_SAFE_MODEL_CHAIN: '[{"model":"safe-a"},{"model":"safe-b"}]',
      V2_MODEL_CHAIN: '[{"model":"normal-a"}]',
    };
    const source = {
      id: crypto.randomUUID(),
      conversationId,
      userId,
      characterId,
      sourceMessageId: crypto.randomUUID(),
      sourceTurn: 1,
      content: "私は紅茶が好きです。",
      createdAt: now,
    };
    try {
      // 未設定 = 切 → 通常の鎖
      expect((await resolveMemoryExtractionModels(env, source)).map((c) => c.name)).toEqual([
        "normal-a",
      ]);
      await local.d1
        .prepare("INSERT INTO v2_user_settings (user_id, safe_mode, updated_at) VALUES (?, 1, ?)")
        .bind(userId, Date.now())
        .run();
      // 入 = セーフ側の鎖の値をそのまま使う
      expect((await resolveMemoryExtractionModels(env, source)).map((c) => c.name)).toEqual([
        "safe-a",
        "safe-b",
      ]);
    } finally {
      await local.d1.prepare("DELETE FROM v2_user_settings WHERE user_id = ?").bind(userId).run();
    }
  });

  it("memory-extract-fail は staging・test で投げ、production では投げない（6-b）", async () => {
    const first = await seedJob("私は紅茶が好きです。");
    const second = await seedJob("私は紅茶が好きです。");
    const good = new FakeListChatModel({
      responses: [
        JSON.stringify({
          memories: [
            {
              kind: "fact",
              content: "紅茶が好き",
              subject: "",
              category: "long",
              importance: 3,
              validFrom: null,
              validUntil: null,
            },
          ],
        }),
      ],
    });
    try {
      // staging・test ではモデルを呼ぶ前に投げる（注入したモデルがあっても呼ばれん）
      await expect(
        runMemoryExtraction(
          local.db,
          {
            DB: local.d1,
            APP_ENV: "staging",
            V2_TEST_FAULT: "memory-extract-fail",
          },
          first.source,
          [good],
        ),
      ).rejects.toThrow();
      // production では値が残っていても無視して普通に抜き出す
      await runMemoryExtraction(
        local.db,
        {
          DB: local.d1,
          APP_ENV: "production",
          V2_TEST_FAULT: "memory-extract-fail",
        },
        second.source,
        [good],
      );
      const memories = await local.d1
        .prepare("SELECT id FROM v2_memory WHERE conversation_id = ?")
        .bind(second.seedConversationId)
        .all();
      expect(memories.results).toHaveLength(1);
    } finally {
      await cleanupSeed(first.seedConversationId);
      await cleanupSeed(second.seedConversationId);
    }
  });

  it("抜き出しの 5 回目の失敗で予約を failed・extraction_failed にして ack する（FR-9）", async () => {
    const { seedJobId, seedConversationId } = await seedJob("私は紅茶が好きです。");
    try {
      const ack = vi.fn();
      const retry = vi.fn();
      const batch: MessageBatch<unknown> = {
        queue: "local-memory",
        ackAll: vi.fn(),
        retryAll: vi.fn(),
        metadata: { metrics: { backlogCount: 0, backlogBytes: 0 } },
        messages: [
          {
            id: "fifth-delivery",
            timestamp: new Date(),
            body: { jobId: seedJobId },
            attempts: 5,
            ack,
            retry,
          },
        ],
      };
      await consumeMemoryJobs(batch, {
        DB: local.d1,
        APP_ENV: "test",
        V2_FAKE_MODEL: "1",
        V2_TEST_FAULT: "memory-extract-fail",
        OPENROUTER_API_KEY: "",
        V2_RAG_ENABLED: "0",
      });
      expect(ack).toHaveBeenCalledOnce();
      expect(retry).not.toHaveBeenCalled();
      const job = await local.d1
        .prepare("SELECT state, error_code AS errorCode FROM v2_memory_job WHERE id = ?")
        .bind(seedJobId)
        .first<{ state: string; errorCode: string | null }>();
      expect(job).toMatchObject({
        state: "failed",
        errorCode: "extraction_failed",
      });
    } finally {
      await cleanupSeed(seedConversationId);
    }
  });
});
