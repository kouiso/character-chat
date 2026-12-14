// @vitest-environment node
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  characterTable,
  completeMemoryExtraction,
  hashMemorySource,
  listPendingMemoryJobs,
  loadMemoryExtractionSource,
  setMemoryPinned,
  userTable,
  v2ConversationTable,
  v2MemoryJobTable,
  v2MessageTable,
  type ExtractedMemory,
} from "@v2/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { openLocalD1, type LocalD1 } from "../../../../packages/db/src/test/local-d1";

import { consumeMemoryJobs } from "./memory-queue";
import { indexMemoryJob, retrieveMemories, retrieveVectorMemories } from "./memory-rag";
import { memoryNamespace, memoryVectorId } from "./memory-vector";

import { buildMemoryQuery, MEMORY_QUERY_MAX_CHARS } from "@v2/engine";

const owner = `rag-${crypto.randomUUID()}`;
const characterIds = [crypto.randomUUID(), crypto.randomUUID()] as const;
const conversationIds: string[] = [];
const now = Date.now();
const preference: ExtractedMemory = {
  kind: "preference",
  content: "紅茶が好き",
  subject: "",
  category: "long",
  importance: 3,
  validFrom: null,
  validUntil: null,
};
const vector = Array.from({ length: 1024 }, (_, index) => (index === 0 ? 1 : 0));

const bindings = () => {
  const stored = new Map<string, VectorizeVector>();
  const runMock = vi.fn().mockResolvedValue({ data: [vector] });
  const run = runMock as unknown as Ai["run"];
  const upsertMock = vi.fn().mockImplementation(async (vectors: VectorizeVector[]) => {
    for (const item of vectors) stored.set(item.id, item);
    return { ids: vectors.map((item) => item.id), count: vectors.length };
  });
  const upsert = upsertMock as unknown as VectorizeIndex["upsert"];
  // index側が境界を誤って返してもD1で拒否するため、ここではfilterを適用しない。
  const queryMock = vi.fn().mockImplementation(async () => ({
    count: stored.size,
    matches: [...stored.values()].map(({ id, metadata, namespace }) => ({
      id,
      metadata,
      namespace,
      score: 0.9,
    })),
  }));
  const query = queryMock as unknown as VectorizeIndex["query"];
  const deleteByIdsMock = vi.fn().mockImplementation(async (ids: string[]) => {
    for (const id of ids) stored.delete(id);
  });
  const deleteByIds = deleteByIdsMock as unknown as NonNullable<VectorizeIndex["deleteByIds"]>;
  return {
    V2_RAG_ENABLED: "1",
    AI: { run },
    MEMORY_INDEX: { upsert, query, deleteByIds },
    runMock,
    upsertMock,
    queryMock,
    deleteByIdsMock,
    stored,
  };
};

describe("memory RAG with local D1", () => {
  let local: LocalD1;
  let persistRoot: string | undefined;
  const templateCharacterId = crypto.randomUUID();

  const seed = async (
    memories = [preference],
    userId = owner,
    characterId: string = characterIds[0],
  ) => {
    const conversationId = crypto.randomUUID();
    const jobId = crypto.randomUUID();
    conversationIds.push(conversationId);
    const content = memories
      .map((memory) =>
        [memory.content, memory.validFrom, memory.validUntil].filter(Boolean).join(" "),
      )
      .join("。 ");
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
        turn: 3,
        role: "user",
        content,
        createdAt: now,
      }),
      local.db.insert(v2MemoryJobTable).values({
        id: jobId,
        sourceMessageId: jobId,
        sourceTurn: 3,
        conversationId,
        userId,
        characterId,
        createdAt: now,
        updatedAt: now,
      }),
    ]);
    const source = await loadMemoryExtractionSource(local.db, jobId);
    if (!source) throw new Error("Missing fixture source");
    await completeMemoryExtraction(local.db, source, memories);
    return { scope: { conversationId, userId, characterId }, jobId, memoryId: `${jobId}:0` };
  };

  beforeAll(async () => {
    persistRoot = await mkdtemp(join(tmpdir(), "v2-memory-rag-"));
    local = await openLocalD1({ persistRoot });
    await local.db.insert(userTable).values({
      id: owner,
      email: `${owner}@example.invalid`,
      createdAt: now,
    });
    const template = {
      id: templateCharacterId,
      userId: owner,
      name: "案内役",
      systemPrompt: "テスト用の案内役です。",
      greeting: "こんにちは。",
      tags: [],
      createdAt: now,
    };
    await local.db.insert(characterTable).values(template);
    await local.db
      .insert(characterTable)
      .values(characterIds.map((id) => ({ ...template, id, name: "案内役" })));
  }, 120_000);

  afterAll(async () => {
    if (!local) return;
    if (conversationIds.length) {
      const placeholders = conversationIds.map(() => "?").join(", ");
      await local.d1
        .prepare(`DELETE FROM v2_memory WHERE conversation_id IN (${placeholders})`)
        .bind(...conversationIds)
        .run();
      await local.d1
        .prepare(`DELETE FROM v2_message WHERE conversation_id IN (${placeholders})`)
        .bind(...conversationIds)
        .run();
      await local.d1
        .prepare(`DELETE FROM v2_conversation WHERE id IN (${placeholders})`)
        .bind(...conversationIds)
        .run();
    }
    await local.d1
      .prepare("DELETE FROM character WHERE id IN (?, ?)")
      .bind(...characterIds)
      .run();
    await local.d1.prepare("DELETE FROM character WHERE id = ?").bind(templateCharacterId).run();
    await local.d1.prepare("DELETE FROM user WHERE id = ?").bind(owner).run();
    await local.dispose();
    if (persistRoot) await rm(persistRoot, { recursive: true, force: true });
  });

  it("保存からindexへつなぎ、再配送で重ねて埋め込まず、D1の本文を取得する", async () => {
    const fixture = await seed();
    const env = bindings();
    expect(await listPendingMemoryJobs(local.db, fixture.scope, true)).toHaveLength(1);
    await indexMemoryJob(local.db, env, fixture.jobId);
    await indexMemoryJob(local.db, env, fixture.jobId);
    expect(env.runMock).toHaveBeenCalledTimes(1);
    expect(env.upsertMock).toHaveBeenCalledTimes(1);
    expect(await listPendingMemoryJobs(local.db, fixture.scope, true)).toEqual([]);
    const hash = await hashMemorySource(preference.content);
    expect([...env.stored.values()][0]).toMatchObject({
      id: await memoryVectorId(fixture.memoryId, hash),
      namespace: await memoryNamespace(fixture.scope),
      metadata: {
        memory_id: fixture.memoryId,
        content_hash: hash,
        kind: "preference",
        conversation_id: fixture.scope.conversationId,
      },
    });
    expect(await retrieveMemories(local.db, env, fixture.scope, "好きな飲み物は？", now)).toEqual({
      status: "ok",
      entries: [{ id: fixture.memoryId, content: preference.content, via: "search" }],
    });
    expect(env.queryMock).toHaveBeenCalledWith(
      vector,
      expect.objectContaining({
        namespace: await memoryNamespace(fixture.scope),
        filter: {
          conversation_id: fixture.scope.conversationId,
          kind: { $in: ["fact", "preference"] },
        },
      }),
    );
  });

  it("同名の別キャラ・同じ話題の別会話・別利用者・未来ターンを混ぜない", async () => {
    const own = await seed();
    const env = bindings();
    for (const fixture of [
      own,
      await seed(),
      await seed([preference], "other-owner"),
      await seed([preference], owner, characterIds[1]),
    ]) {
      await indexMemoryJob(local.db, env, fixture.jobId);
    }
    const ownResult = await retrieveMemories(local.db, env, own.scope, "飲み物", now);
    expect(ownResult.entries.map((entry) => entry.id)).toEqual([own.memoryId]);
    expect(
      await retrieveMemories(local.db, env, { ...own.scope, userId: "unknown" }, "飲み物", now),
    ).toMatchObject({ status: "ok", entries: [] });
    expect(
      await retrieveMemories(local.db, env, { ...own.scope, beforeTurn: 3 }, "飲み物", now),
    ).toMatchObject({ status: "ok", entries: [] });
    expect(
      await retrieveMemories(local.db, env, { ...own.scope, beforeTurn: 4 }, "飲み物", now),
    ).toMatchObject({ status: "ok" });
    expect(
      (await retrieveMemories(local.db, env, { ...own.scope, beforeTurn: 4 }, "飲み物", now))
        .entries,
    ).toHaveLength(1);
  });

  it("古いindexが残っても、削除・編集・元発言の変更済み記憶を返さない", async () => {
    for (const mode of ["delete", "edit", "source"] as const) {
      const fixture = await seed();
      const env = bindings();
      await indexMemoryJob(local.db, env, fixture.jobId);
      if (mode === "delete")
        await local.d1.prepare("DELETE FROM v2_memory WHERE id = ?").bind(fixture.memoryId).run();
      if (mode === "edit")
        await local.d1
          .prepare("UPDATE v2_memory SET content = ?, embedding = NULL WHERE id = ?")
          .bind("珈琲が好き", fixture.memoryId)
          .run();
      if (mode === "source")
        await local.d1
          .prepare("UPDATE v2_message SET content = ? WHERE id = ?")
          .bind("飲み物の話はしていません。", fixture.jobId)
          .run();
      expect(env.stored.size).toBe(1);
      expect(
        await retrieveMemories(local.db, env, fixture.scope, "好きな飲み物", now),
      ).toMatchObject({ status: "ok", entries: [] });
    }
  });

  it("出どころの発言が眠った枝にある記憶は、index が返しても指示文に入らない（RIT-89 FR-2）", async () => {
    const fixture = await seed();
    const env = bindings();
    await indexMemoryJob(local.db, env, fixture.jobId);
    // 検索箱がそのまま返しても、D1 の区切りが眠った出どころの記憶を外す
    await local.d1
      .prepare("UPDATE v2_message SET active = 0 WHERE id = ?")
      .bind(fixture.jobId)
      .run();
    expect(env.stored.size).toBe(1);
    expect(await retrieveMemories(local.db, env, fixture.scope, "飲み物", now)).toEqual({
      status: "ok",
      entries: [],
    });
    // 「ここから続ける」で枝が起きるとまた出る
    await local.d1
      .prepare("UPDATE v2_message SET active = 1 WHERE id = ?")
      .bind(fixture.jobId)
      .run();
    expect(await retrieveMemories(local.db, env, fixture.scope, "飲み物", now)).toEqual({
      status: "ok",
      entries: [{ id: fixture.memoryId, content: preference.content, via: "search" }],
    });
  });

  it("有効期間で除外し、重要度と新しさを近さに掛けて並べる", async () => {
    const fixture = await seed([
      { ...preference, importance: 1 },
      { ...preference, content: "緑茶も好き", importance: 5 },
      { ...preference, content: "来年は麦茶", validFrom: "2099-01-01" },
      { ...preference, content: "昔は珈琲", validUntil: "2000-01-01" },
    ]);
    const env = bindings();
    await indexMemoryJob(local.db, env, fixture.jobId);
    const greenId = `${fixture.jobId}:1`;
    expect(
      (await retrieveMemories(local.db, env, fixture.scope, "好み", now)).entries.map(
        (item) => item.id,
      ),
    ).toEqual([greenId, fixture.memoryId]);
    await local.d1
      .prepare("UPDATE v2_memory SET created_at = ? WHERE id = ?")
      .bind(now - 120 * 86_400_000, greenId)
      .run();
    expect(
      (await retrieveMemories(local.db, env, fixture.scope, "好み", now)).entries.map(
        (item) => item.id,
      ),
    ).toEqual([fixture.memoryId, greenId]);
  });

  it("有効期限は JST の日付で切れる（UTC で 9 時間遅れない）", async () => {
    const fixture = await seed([{ ...preference, validUntil: "2026-11-10" }]);
    const env = bindings();
    await indexMemoryJob(local.db, env, fixture.jobId);
    const ids = async (at: number) =>
      (await retrieveMemories(local.db, env, fixture.scope, "好み", at)).entries.map(
        (item) => item.id,
      );
    // JST 11/10 23:59 はまだ有効、JST 11/11 0:00（UTC 11/10 15:00）で切れる。
    expect(await ids(Date.UTC(2026, 10, 10, 14, 59))).toEqual([fixture.memoryId]);
    expect(await ids(Date.UTC(2026, 10, 10, 15, 0))).toEqual([]);
  });

  it("ranking中の例外は空の結果として扱う", async () => {
    const fixture = await seed();
    const env = bindings();
    await indexMemoryJob(local.db, env, fixture.jobId);
    await expect(
      retrieveMemories(local.db, env, fixture.scope, "好み", Number.NaN),
    ).resolves.toEqual({ status: "pinned_only", entries: [] });
  });

  it("固定した記憶は類似度もindexも要らず、先頭に必ず載る（RIT-92）", async () => {
    const fixture = await seed();
    const env = bindings();
    await indexMemoryJob(local.db, env, fixture.jobId);
    await setMemoryPinned(local.db, fixture.scope, fixture.memoryId, true);

    // vector が無効でも空クエリでも固定分は返る（印は disabled、RIT-84）
    expect(
      await retrieveMemories(local.db, { V2_RAG_ENABLED: "0" }, fixture.scope, "", now),
    ).toEqual({
      status: "disabled",
      entries: [{ id: fixture.memoryId, content: preference.content, via: "pinned" }],
    });

    // vector 側にも載る時は重複せず先頭になる
    const another = await seed([{ ...preference, content: "緑茶も好き", importance: 5 }]);
    await indexMemoryJob(local.db, env, another.jobId);
    const merged = await retrieveMemories(
      local.db,
      env,
      { ...fixture.scope, conversationId: fixture.scope.conversationId },
      "好み",
      now,
    );
    expect(merged.status).toBe("ok");
    expect(merged.entries[0]).toEqual({
      id: fixture.memoryId,
      content: preference.content,
      via: "pinned",
    });
    expect(merged.entries.filter((entry) => entry.id === fixture.memoryId)).toHaveLength(1);

    // 解除すれば vector 経路だけに戻る
    await setMemoryPinned(local.db, fixture.scope, fixture.memoryId, false);
    expect(
      await retrieveMemories(local.db, { V2_RAG_ENABLED: "0" }, fixture.scope, "", now),
    ).toEqual({ status: "disabled", entries: [] });
  });

  it("retrieveVectorMemories は固定の道を通らず、vector 側の結果は retrieveMemories と同じ（FR-12）", async () => {
    const fixture = await seed();
    const env = bindings();
    await indexMemoryJob(local.db, env, fixture.jobId);
    // 同じ会話に固定済み・未索引（検索箱に点が無い）の記憶を足す。
    await local.d1
      .prepare(
        "INSERT INTO v2_memory (id, conversation_id, kind, content, pinned, source_turn, created_at) VALUES (?,?,?,?,?,?,?)",
      )
      .bind(
        `${fixture.memoryId}-pinned`,
        fixture.scope.conversationId,
        "fact",
        "固定だけの記憶",
        1,
        3,
        now,
      )
      .run();
    // 検索箱を通る道だけでは固定だけの記憶は出ない（verify-memory の retrievable を誤魔化さない）。
    const vectorOnly = await retrieveVectorMemories(local.db, env, fixture.scope, "好み", now);
    expect(vectorOnly.map((entry) => entry.id)).toEqual([fixture.memoryId]);
    // retrieveMemories は従来どおり固定分が先頭・重複無しで、vector 側と同じ並びを引き継ぐ。
    const merged = await retrieveMemories(local.db, env, fixture.scope, "好み", now);
    expect(merged.entries.map((entry) => entry.id)).toEqual([
      `${fixture.memoryId}-pinned`,
      fixture.memoryId,
    ]);
    expect(merged.entries[0]).toMatchObject({ via: "pinned" });
    expect(merged.entries[1]).toMatchObject({ via: "search" });
  });

  it("indexの失敗はQueueで再試行し、抽出を再実行せずに完了する", async () => {
    const fixture = await seed();
    const env = bindings();
    env.upsertMock.mockRejectedValueOnce(new Error("offline"));
    const ack = vi.fn();
    const retry = vi.fn();
    const batch: MessageBatch<unknown> = {
      queue: "local-memory",
      ackAll: vi.fn(),
      retryAll: vi.fn(),
      metadata: { metrics: { backlogCount: 0, backlogBytes: 0 } },
      messages: [
        {
          id: "delivery",
          timestamp: new Date(),
          body: { jobId: fixture.jobId },
          attempts: 1,
          ack,
          retry,
        },
      ],
    };
    const workerEnv = {
      ...env,
      DB: local.d1,
      APP_ENV: "test",
      V2_FAKE_MODEL: "0",
      V2_MODEL: "unused",
      OPENROUTER_API_KEY: "",
    };
    await consumeMemoryJobs(batch, workerEnv);
    expect(retry).toHaveBeenCalledWith({ delaySeconds: 30 });
    expect(ack).not.toHaveBeenCalled();
    await consumeMemoryJobs(batch, workerEnv);
    expect(ack).toHaveBeenCalledOnce();
    expect(await listPendingMemoryJobs(local.db, fixture.scope, true)).toEqual([]);

    // 配り 1〜5 回目で全部 upsert が投げる → 5 回目は index_failed で ack（spec 例: index_attempts=5）。
    const terminal = await seed();
    for (const attempts of [1, 2, 3, 4, 5]) {
      env.upsertMock.mockRejectedValueOnce(new Error("offline"));
      const terminalAck = vi.fn();
      const terminalRetry = vi.fn();
      await consumeMemoryJobs(
        {
          ...batch,
          messages: [
            {
              ...batch.messages[0],
              body: { jobId: terminal.jobId },
              attempts,
              ack: terminalAck,
              retry: terminalRetry,
            },
          ],
        },
        workerEnv,
      );
      if (attempts < 5) {
        expect(terminalRetry).toHaveBeenCalledWith({ delaySeconds: 30 });
        expect(terminalAck).not.toHaveBeenCalled();
      } else {
        expect(terminalAck).toHaveBeenCalledOnce();
        expect(terminalRetry).not.toHaveBeenCalled();
      }
    }
    // 5 回目の失敗: job は completed のまま error_code='index_failed'・index_attempts=5（RIT-74）。
    // state='failed' にすると二度と拾われんので completed に残す。
    const job = await local.d1
      .prepare(
        "SELECT state, error_code AS errorCode, index_attempts AS indexAttempts FROM v2_memory_job WHERE id = ?",
      )
      .bind(terminal.jobId)
      .first<{ state: string; errorCode: string | null; indexAttempts: number }>();
    expect(job).toMatchObject({
      state: "completed",
      errorCode: "index_failed",
      indexAttempts: 5,
    });
    // index_failed は送られない（運用の口で戻すまで拾われない）
    expect(await listPendingMemoryJobs(local.db, terminal.scope, true)).toEqual([]);
  });

  it("upsertが3回投げてから成功すると索引に入り、index_attemptsは3のまま", async () => {
    const fixture = await seed();
    const env = bindings();
    const workerEnv = {
      ...env,
      DB: local.d1,
      APP_ENV: "test",
      V2_FAKE_MODEL: "0",
      V2_MODEL: "unused",
      OPENROUTER_API_KEY: "",
    };
    const batch = (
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
          id: `delivery-${attempts}`,
          timestamp: new Date(),
          body: { jobId: fixture.jobId },
          attempts,
          ack,
          retry,
        },
      ],
    });
    const jobRow = async () =>
      local.d1
        .prepare(
          "SELECT index_attempts AS indexAttempts, error_code AS errorCode FROM v2_memory_job WHERE id = ?",
        )
        .bind(fixture.jobId)
        .first<{ indexAttempts: number; errorCode: string | null }>();

    // 1〜3 回目の配りは全部 upsert が投げる → retry され index_attempts が積み上がる
    for (const attempts of [1, 2, 3]) {
      env.upsertMock.mockRejectedValueOnce(new Error("offline"));
      const ack = vi.fn();
      const retry = vi.fn();
      await consumeMemoryJobs(batch(attempts, ack, retry), workerEnv);
      expect(retry).toHaveBeenCalledWith({ delaySeconds: 30 });
      expect(ack).not.toHaveBeenCalled();
    }
    expect(await jobRow()).toMatchObject({ indexAttempts: 3, errorCode: null });

    // 4 回目の配りで成功 → 記憶は索引に入る。index_attempts は戻さない（実測の失敗回数のまま）。
    const ack = vi.fn();
    const retry = vi.fn();
    await consumeMemoryJobs(batch(4, ack, retry), workerEnv);
    expect(ack).toHaveBeenCalledOnce();
    expect(retry).not.toHaveBeenCalled();
    const memory = await local.d1
      .prepare("SELECT length(embedding) AS bytes FROM v2_memory WHERE id = ?")
      .bind(fixture.memoryId)
      .first<{ bytes: number | null }>();
    expect(memory?.bytes).toBe(4096);
    expect(await jobRow()).toMatchObject({ indexAttempts: 3, errorCode: null });
    expect(await listPendingMemoryJobs(local.db, fixture.scope, true)).toEqual([]);
  });

  it("1024次元以外をindexへ送らず、書込み中の編集も完了扱いにしない", async () => {
    const fixture = await seed();
    const env = bindings();
    env.runMock.mockResolvedValueOnce({ data: [vector.slice(1)] });
    await expect(indexMemoryJob(local.db, env, fixture.jobId)).rejects.toThrow();
    expect(env.upsertMock).not.toHaveBeenCalled();
    env.upsertMock.mockImplementationOnce(async (vectors: VectorizeVector[]) => {
      for (const item of vectors) env.stored.set(item.id, item);
      await local.d1
        .prepare("UPDATE v2_memory SET content = ?, embedding = NULL WHERE id = ?")
        .bind("珈琲が好き", fixture.memoryId)
        .run();
      return { ids: vectors.map((item) => item.id), count: vectors.length };
    });
    await indexMemoryJob(local.db, env, fixture.jobId);
    const memory = await local.d1
      .prepare("SELECT embedding FROM v2_memory WHERE id = ?")
      .bind(fixture.memoryId)
      .first<{ embedding: unknown | null }>();
    expect(memory).toMatchObject({ embedding: null });
    expect(await retrieveMemories(local.db, env, fixture.scope, "好きな飲み物", now)).toMatchObject(
      { status: "ok", entries: [] },
    );
  });

  it("削除と並走した index は、書き戻した vector を自分で消す", async () => {
    const fixture = await seed();
    const env = bindings();
    env.upsertMock.mockImplementationOnce(async (vectors: VectorizeVector[]) => {
      for (const item of vectors) env.stored.set(item.id, item);
      await local.d1
        .prepare("INSERT INTO v2_conversation_tombstone (id, created_at) VALUES (?, ?)")
        .bind(fixture.scope.conversationId, now)
        .run();
      await local.d1.prepare("DELETE FROM v2_memory WHERE id = ?").bind(fixture.memoryId).run();
      return { ids: vectors.map((item) => item.id), count: vectors.length };
    });

    await indexMemoryJob(local.db, env, fixture.jobId);

    const vectorId = await memoryVectorId(
      fixture.memoryId,
      await hashMemorySource(preference.content),
    );
    expect(env.deleteByIdsMock).toHaveBeenCalledWith([vectorId]);
    expect(env.stored.has(vectorId)).toBe(false);
  });

  it("削除失敗で墓標が戻る時は、並走した index を未索引へ戻して再送できる", async () => {
    const fixture = await seed();
    const env = bindings();
    // embedding 保存の直後へ墓標を挟み、save 前の orphan 確認には間に合わず
    // save 後の確認では見える境界を作る。
    await local.d1
      .prepare(
        `CREATE TRIGGER memory_embedding_delete_race AFTER UPDATE OF embedding ON v2_memory
         WHEN NEW.id = '${fixture.memoryId}'
         BEGIN
           INSERT OR IGNORE INTO v2_conversation_tombstone (id, created_at)
           VALUES ('${fixture.scope.conversationId}', ${now});
         END`,
      )
      .run();

    await indexMemoryJob(local.db, env, fixture.jobId);
    await local.d1.prepare("DROP TRIGGER memory_embedding_delete_race").run();

    const memoryAfterRace = await local.d1
      .prepare("SELECT embedding FROM v2_memory WHERE id = ?")
      .bind(fixture.memoryId)
      .first<{ embedding: unknown | null }>();
    expect(memoryAfterRace).toMatchObject({ embedding: null });

    await local.d1
      .prepare("DELETE FROM v2_conversation_tombstone WHERE id = ?")
      .bind(fixture.scope.conversationId)
      .run();
    await indexMemoryJob(local.db, env, fixture.jobId);

    const memory = await local.d1
      .prepare("SELECT length(embedding) AS bytes FROM v2_memory WHERE id = ?")
      .bind(fixture.memoryId)
      .first<{ bytes: number | null }>();
    expect(memory?.bytes).toBe(4096);
    const vectorId = await memoryVectorId(
      fixture.memoryId,
      await hashMemorySource(preference.content),
    );
    expect(env.stored.has(vectorId)).toBe(true);
  });

  it("検索の失敗でも固定だけで返事を作れる（印 pinned_only、RIT-84 FR-8）", async () => {
    const fixture = await seed();
    const env = bindings();
    await indexMemoryJob(local.db, env, fixture.jobId);
    await setMemoryPinned(local.db, fixture.scope, fixture.memoryId, true);
    env.queryMock.mockRejectedValueOnce(new Error("vectorize down"));
    await expect(retrieveMemories(local.db, env, fixture.scope, "好み", now)).resolves.toEqual({
      status: "pinned_only",
      entries: [{ id: fixture.memoryId, content: preference.content, via: "pinned" }],
    });
    // 埋め込み（AI.run）の失敗も同じ振る舞い
    env.runMock.mockRejectedValueOnce(new Error("workers ai down"));
    await expect(
      retrieveMemories(local.db, env, fixture.scope, "好み", now),
    ).resolves.toMatchObject({ status: "pinned_only" });
  });

  it("topK に 60 を渡しても検索箱へ頼むのは 50 まで（NFR-2）", async () => {
    const fixture = await seed();
    const env = bindings();
    await indexMemoryJob(local.db, env, fixture.jobId);
    await retrieveMemories(local.db, env, { ...fixture.scope, topK: 60 }, "好み", now);
    expect(env.queryMock).toHaveBeenCalledWith(vector, expect.objectContaining({ topK: 50 }));
    // 未指定なら従来どおり 20
    await retrieveMemories(local.db, env, fixture.scope, "好み", now);
    expect(env.queryMock).toHaveBeenLastCalledWith(vector, expect.objectContaining({ topK: 20 }));
  });

  it("D1 の確かめ直しは検索箱から取った分だけ（上限 50）を読む", async () => {
    // 検索箱が 50 件の点を返しても D1 で 20 に切られんことを確かめる。
    const fixture = await seed();
    const env = bindings();
    await indexMemoryJob(local.db, env, fixture.jobId);
    env.queryMock.mockImplementationOnce(async () => ({
      count: 60,
      matches: Array.from({ length: 60 }, (_, index) => ({
        id: `ghost-${index}`,
        metadata: { memory_id: `ghost-${index}`, content_hash: "x" },
        score: 0.9 - index * 0.001,
      })),
    }));
    const result = await retrieveMemories(
      local.db,
      env,
      { ...fixture.scope, topK: 60 },
      "好み",
      now,
    );
    // ghost は D1 に無いので全て弾かれるが、読みは 50 件分を試す（上限で切らせん）。
    expect(result.status).toBe("ok");
    expect(result.entries).toEqual([]);
  });

  it("覚える種類が片方だけなら、検索箱の絞り込みと D1 の確かめ直しにその種類だけ渡す（FR-10）", async () => {
    const fixture = await seed();
    const env = bindings();
    await indexMemoryJob(local.db, env, fixture.jobId);
    const result = await retrieveVectorMemories(
      local.db,
      env,
      { ...fixture.scope, kinds: ["fact"] },
      "好み",
      now,
    );
    expect(env.queryMock).toHaveBeenCalledWith(
      vector,
      expect.objectContaining({
        filter: {
          conversation_id: fixture.scope.conversationId,
          kind: { $in: ["fact"] },
        },
      }),
    );
    // seeded 記憶は preference なので kind=fact の確かめ直しで弾かれる
    expect(result).toEqual([]);
  });

  it("生きてない枝の出処から取った記憶は混ぜない（RIT-89・FR-3）", async () => {
    const fixture = await seed();
    const env = bindings();
    await indexMemoryJob(local.db, env, fixture.jobId);
    // 出処メッセージを眠らせる（枝分かれで active=0 になった状態と同じ）。
    await local.d1
      .prepare("UPDATE v2_message SET active = 0 WHERE id = ?")
      .bind(fixture.jobId)
      .run();
    await expect(
      retrieveMemories(local.db, env, fixture.scope, "好み", now),
    ).resolves.toMatchObject({ status: "ok", entries: [] });
    await local.d1
      .prepare("UPDATE v2_message SET active = 1 WHERE id = ?")
      .bind(fixture.jobId)
      .run();
  });

  it("V2_TEST_FAULT=memory-search-fail は staging/test でだけ固定だけに倒す", async () => {
    const fixture = await seed();
    await indexMemoryJob(local.db, bindings(), fixture.jobId);
    await setMemoryPinned(local.db, fixture.scope, fixture.memoryId, true);
    const faultEnv = {
      ...bindings(),
      APP_ENV: "staging",
      V2_TEST_FAULT: "memory-search-fail",
    };
    await expect(
      retrieveMemories(local.db, faultEnv, fixture.scope, "好み", now),
    ).resolves.toMatchObject({ status: "pinned_only" });
    // production では故障値は無視して普通に検索する
    const prodEnv = {
      ...faultEnv,
      APP_ENV: "production",
    };
    await expect(
      retrieveMemories(local.db, prodEnv, fixture.scope, "好み", now),
    ).resolves.toMatchObject({ status: "ok" });
  });
});

describe("buildMemoryQuery（RIT-84 FR-2）", () => {
  it("今回の発言と 1 つ前の利用者発言を改行でつなぐ", () => {
    const query = buildMemoryQuery("それでさ、あの時なに食べたっけ", [
      { role: "user", content: "この前の休み、海に行ったんだ" },
      { role: "assistant", content: "いいなあ、海か" },
    ]);
    expect(query).toBe("それでさ、あの時なに食べたっけ\nこの前の休み、海に行ったんだ");
  });

  it("前の利用者発言が無ければ今回の発言だけ", () => {
    expect(buildMemoryQuery("はじめまして", [])).toBe("はじめまして");
    expect(buildMemoryQuery("はじめまして", [{ role: "assistant", content: "よろしく" }])).toBe(
      "はじめまして",
    );
  });

  it("合わせて 500 字を超える時は前の発言を先頭から削る", () => {
    const current = "今".repeat(100);
    const previous = "前".repeat(500);
    const query = buildMemoryQuery(current, [{ role: "user", content: previous }]);
    expect(query.length).toBe(MEMORY_QUERY_MAX_CHARS);
    expect(query.startsWith(`${current}\n`)).toBe(true);
    // 前の発言の末尾 399 字だけが残る（先頭 101 字が削られる）
    expect(query.endsWith("前".repeat(399))).toBe(true);
  });
});
