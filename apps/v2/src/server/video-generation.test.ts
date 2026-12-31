// RIT-190: 画像→動画変換の確かめ — Runware 模擬 fetch＋模擬 R2＋実 D1 で、
// 依頼登録→ポーリング完了→R2 mp4・動画メッセージ・生成記録が揃うこと、
// 起動失敗・ポーリング失敗で理由つき行が残ることを見る。
// @vitest-environment node
import {
  createDb,
  restoreFromTurn,
  truncateFromTurn,
  v2ConversationTable,
  v2MessageTable,
} from "@v2/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { openLocalD1, type LocalD1 } from "../../../../packages/db/src/test/local-d1";
import {
  createCharacterWithVersion,
  deleteCharacterWithVersions,
} from "../../../../packages/db/src/character-version-store";
import { characterContentSchema } from "../../../../packages/db/src/character-version";
import { ensureLocalUser } from "../../../../packages/db/src/local-user";

import { pollVideoGeneration, startVideoGeneration } from "./video-generation";

const NOW = 1794290000000;
const PNG_HEAD = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const MP4_HEAD = new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);

type RunwareMode = "succeed" | "init-error" | "poll-error" | "slow";

type RunwareTask = { taskType: string; taskUUID?: string };

const videoInferenceResponse = (mode: RunwareMode, task: RunwareTask): Response => {
  if (mode === "init-error") {
    return Response.json({ errors: [{ taskUUID: task.taskUUID, message: "model rejected" }] });
  }
  // 受入条件: NSFW 判定はリクエストで明示する（checkContent=false が送られること）。
  expect((task as { safety?: { checkContent?: boolean } }).safety?.checkContent).toBe(false);
  return Response.json({ data: [] });
};

const getResponseResult = (mode: RunwareMode, task: RunwareTask): Response => {
  if (mode === "poll-error") {
    return Response.json({ errors: [{ taskUUID: task.taskUUID, message: "upstream died" }] });
  }
  if (mode === "slow") return Response.json({ data: [] });
  return Response.json({
    data: [
      {
        taskType: "videoInference",
        taskUUID: task.taskUUID,
        videoURL: "https://vm.runware.ai/video/x.mp4",
        cost: 0.512,
      },
    ],
  });
};

// Runware REST は認証＋タスクの配列 POST。taskType ごとに返答を切り替える。
const runwareFetch = (mode: RunwareMode): typeof fetch => {
  const respond = (task: RunwareTask): Response => {
    if (task.taskType === "mediaStorage") {
      return Response.json({
        data: [{ taskType: "mediaStorage", taskUUID: task.taskUUID, mediaUUID: "media-uuid-1" }],
      });
    }
    if (task.taskType === "videoInference") return videoInferenceResponse(mode, task);
    return getResponseResult(mode, task);
  };
  const impl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url === "https://vm.runware.ai/video/x.mp4") {
      return new Response(MP4_HEAD, { headers: { "content-type": "video/mp4" } });
    }
    const tasks = JSON.parse(String(init?.body)) as RunwareTask[];
    expect(tasks[0].taskType).toBe("authentication");
    const task = tasks.find((row) => row.taskType !== "authentication");
    if (!task) return new Response("unexpected", { status: 500 });
    return respond(task);
  });
  return impl as unknown as typeof fetch;
};

const bucketOf = () => {
  const stored = new Map<string, Uint8Array>([["images/rit190-src.png", PNG_HEAD]]);
  const deleted: string[] = [];
  const puts: string[] = [];
  return {
    stored,
    deleted,
    puts,
    put: vi.fn(async (key: string, value: ArrayBuffer | Uint8Array) => {
      puts.push(key);
      stored.set(key, new Uint8Array(value instanceof ArrayBuffer ? value : value));
      return { key } as unknown as R2Object;
    }),
    delete: vi.fn(async (key: string) => {
      deleted.push(key);
      stored.delete(key);
    }),
    get: vi.fn(async (key: string) => {
      const bytes = stored.get(key);
      if (!bytes) return null;
      return {
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(bytes);
            controller.close();
          },
        }),
        arrayBuffer: async () => bytes.buffer.slice(0),
        httpMetadata: { contentType: key.endsWith(".mp4") ? "video/mp4" : "image/png" },
      } as unknown as R2Object;
    }),
  } as { stored: Map<string, Uint8Array>; deleted: string[]; puts: string[] } & Pick<
    R2Bucket,
    "put" | "delete" | "get"
  >;
};

// 課金は外したので通貨の表は無い。生成が通貨の表へ SQL を出せば、この実 D1 では表なしで落ちる。
// その意図を、表が無いことの確認として成功経路に固定する。
// 表だけを見るのは、退けた表（bak_20261213_）の索引が元の名前のまま残るため。
const expectNoCurrencyTables = async (d1: D1Database): Promise<void> => {
  const { results } = await d1
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'v2_currency%'")
    .all();
  expect(results).toEqual([]);
};

describe("画像→動画変換", () => {
  let local: LocalD1;
  let charId: string;

  const env = (bucket: Pick<R2Bucket, "put" | "get">) => ({
    DB: local.d1,
    BUCKET: bucket as R2Bucket,
    RUNWARE_API_KEY: "test-key",
  });

  const videoRows = async () =>
    local.d1
      .prepare(
        "SELECT status, failure_reason, task_id, message_id, video_key, cost_usd, prompt, " +
          "source_message_id, duration_seconds, resolution FROM v2_video_generation " +
          "WHERE conversation_id = ?",
      )
      .bind("rit190-conv")
      .all<{
        status: string;
        failure_reason: string | null;
        task_id: string | null;
        message_id: string | null;
        video_key: string | null;
        cost_usd: number | null;
        prompt: string;
        source_message_id: string | null;
        duration_seconds: number;
        resolution: string;
      }>();

  const videoMessages = async () =>
    local.d1
      .prepare(
        "SELECT id, turn, image_key, content FROM v2_message WHERE image_key LIKE 'videos/%'",
      )
      .all<{ id: string; turn: number; image_key: string; content: string }>();

  beforeAll(async () => {
    local = await openLocalD1();
    await ensureLocalUser(local.db);
    // 既存の seed キャラは移行元名義なので、空の store では ownerIds に入らない。
    // 実行順や seed の有無へ寄らず、このテストだけの local 所有キャラを作る。
    const character = await createCharacterWithVersion(
      local.db,
      "local",
      characterContentSchema.parse({
        name: "動画変換テストキャラ",
        personality: "穏やか。",
        speechStyle: "簡潔な日本語。",
        greeting: "こんにちは。",
        privateNotes: "メモ。",
      }),
    );
    charId = character.id;
    await local.db.insert(v2ConversationTable).values({
      id: "rit190-conv",
      userId: "local",
      characterId: charId,
      title: "",
      threadId: "rit190-conv",
      promptVersion: "test",
      createdAt: NOW,
      updatedAt: NOW,
    });
    // 元画像メッセージ＋その生成記録（動画プロンプトはここから引く）。
    await local.db.insert(v2MessageTable).values({
      id: "rit190-src",
      conversationId: "rit190-conv",
      turn: 2,
      role: "assistant",
      content: "（画像を生成した）",
      imageKey: "images/rit190-src.png",
      createdAt: NOW,
    });
    await local.d1
      .prepare(
        "INSERT INTO v2_image_generation (id, conversation_id, character_id, message_id, task_id, " +
          "model, prompt, status, image_key, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
      )
      .bind(
        "rit190-gen-src",
        "rit190-conv",
        charId,
        "rit190-src",
        "task-src",
        "test-model",
        "silver hair, blue eyes, white dress",
        "ok",
        "images/rit190-src.png",
        NOW,
      )
      .run();
  });

  beforeEach(async () => {
    await local.d1
      .prepare("DELETE FROM v2_video_generation WHERE conversation_id = ?")
      .bind("rit190-conv")
      .run();
    await local.d1.prepare("DELETE FROM v2_message WHERE image_key LIKE 'videos/%'").run();
  });

  afterAll(async () => {
    await local.d1.batch([
      local.d1
        .prepare("DELETE FROM v2_video_generation WHERE conversation_id = ?")
        .bind("rit190-conv"),
      local.d1
        .prepare("DELETE FROM v2_image_generation WHERE conversation_id = ?")
        .bind("rit190-conv"),
      local.d1.prepare("DELETE FROM v2_message WHERE conversation_id = ?").bind("rit190-conv"),
      local.d1.prepare("DELETE FROM v2_conversation WHERE id = ?").bind("rit190-conv"),
    ]);
    expect(await deleteCharacterWithVersions(local.db, { id: charId, userId: "local" })).toBe(
      "deleted",
    );
    await local.dispose();
  });

  it("登録→ポーリング完了: mp4 が R2 へ入り、動画メッセージと ok 記録が残る", async () => {
    const bucket = bucketOf();
    const started = await startVideoGeneration({
      env: env(bucket),
      characterId: charId,
      conversationId: "rit190-conv",
      sourceMessageId: "rit190-src",
      fetchImpl: runwareFetch("succeed"),
    });
    expect(started.status).toBe("processing");
    await expectNoCurrencyTables(local.d1);
    const queued = (await videoRows()).results;
    expect(queued).toHaveLength(1);
    expect(queued[0].status).toBe("processing");
    expect(queued[0].task_id).toBeTruthy();
    expect(queued[0].source_message_id).toBe("rit190-src");
    expect(queued[0].prompt).toContain("silver hair");
    expect(queued[0].duration_seconds).toBe(5);
    expect(queued[0].resolution).toBe("720p");

    const finished = await pollVideoGeneration({
      env: env(bucket),
      characterId: charId,
      generationId: started.generationId,
      fetchImpl: runwareFetch("succeed"),
    });
    expect(finished.status).toBe("ok");
    expect(finished.messageId).toBeTruthy();
    expect(finished.videoUrl).toBe(`/api/media/${finished.messageId}`);

    const rows = (await videoRows()).results;
    expect(rows[0].status).toBe("ok");
    expect(rows[0].video_key).toMatch(/^videos\/[\da-f-]+\.mp4$/);
    expect(rows[0].cost_usd).toBeCloseTo(0.512);
    const messages = (await videoMessages()).results;
    expect(messages).toHaveLength(1);
    expect(messages[0].content).toBe("（動画を生成した）");
    expect(bucket.stored.has(rows[0].video_key as string)).toBe(true);
    const reservation = await local.d1
      .prepare("SELECT COUNT(*) n FROM v2_r2_object_reservation WHERE object_key = ?")
      .bind(rows[0].video_key)
      .first<{ n: number }>();
    expect(Number(reservation?.n ?? 0)).toBe(0);
  });

  it("戻して動画を作り、さらに手前へ戻して続けると、元の返事と動画の両方が出る", async () => {
    const db = createDb(local.d1);
    await local.db.insert(v2MessageTable).values({
      id: "rit190-turn-3",
      conversationId: "rit190-conv",
      turn: 3,
      role: "assistant",
      content: "返事3",
      createdAt: NOW + 3,
    });
    try {
      await truncateFromTurn(db, "rit190-conv", 3);
      const bucket = bucketOf();
      const started = await startVideoGeneration({
        env: env(bucket),
        characterId: charId,
        conversationId: "rit190-conv",
        sourceMessageId: "rit190-src",
        fetchImpl: runwareFetch("succeed"),
      });
      const finished = await pollVideoGeneration({
        env: env(bucket),
        characterId: charId,
        generationId: started.generationId,
        fetchImpl: runwareFetch("succeed"),
      });
      expect(finished.status).toBe("ok");
      await truncateFromTurn(db, "rit190-conv", 2);
      await restoreFromTurn(db, "rit190-conv", 2);
      const shown = await local.d1
        .prepare(
          "SELECT turn, content FROM v2_message WHERE conversation_id = 'rit190-conv' AND active = 1 ORDER BY turn",
        )
        .all<{ turn: number; content: string }>();
      expect(shown.results.map((row) => [row.turn, row.content])).toEqual([
        [2, "（画像を生成した）"],
        [3, "返事3"],
        [4, "（動画を生成した）"],
      ]);
    } finally {
      await local.d1.prepare("DELETE FROM v2_message WHERE id = 'rit190-turn-3'").run();
    }
  });

  it("削除と並走した時は完了した mp4 を R2 へ残さない", async () => {
    const bucket = bucketOf();
    const started = await startVideoGeneration({
      env: env(bucket),
      characterId: charId,
      conversationId: "rit190-conv",
      sourceMessageId: "rit190-src",
      fetchImpl: runwareFetch("succeed"),
    });
    await local.d1
      .prepare("INSERT OR IGNORE INTO v2_conversation_tombstone (id, created_at) VALUES (?, ?)")
      .bind("rit190-conv", NOW)
      .run();
    try {
      const finished = await pollVideoGeneration({
        env: env(bucket),
        characterId: charId,
        generationId: started.generationId,
        fetchImpl: runwareFetch("succeed"),
      });
      expect(finished.status).toBe("failed");
      expect(bucket.puts).toHaveLength(0);
      expect([...bucket.stored.keys()].filter((key) => key.startsWith("videos/"))).toEqual([]);
      expect((await videoMessages()).results).toHaveLength(0);
    } finally {
      await local.d1
        .prepare("DELETE FROM v2_conversation_tombstone WHERE id = ?")
        .bind("rit190-conv")
        .run();
    }
  });

  it("生成中のポーリングは processing を返し、行もそのまま", async () => {
    const bucket = bucketOf();
    const started = await startVideoGeneration({
      env: env(bucket),
      characterId: charId,
      conversationId: "rit190-conv",
      sourceMessageId: "rit190-src",
      fetchImpl: runwareFetch("slow"),
    });
    const polled = await pollVideoGeneration({
      env: env(bucket),
      characterId: charId,
      generationId: started.generationId,
      fetchImpl: runwareFetch("slow"),
    });
    expect(polled.status).toBe("processing");
    expect((await videoRows()).results[0].status).toBe("processing");
  });

  it("上流の失敗は理由つき failed 行になる", async () => {
    const bucket = bucketOf();
    const started = await startVideoGeneration({
      env: env(bucket),
      characterId: charId,
      conversationId: "rit190-conv",
      sourceMessageId: "rit190-src",
      fetchImpl: runwareFetch("poll-error"),
    });
    const polled = await pollVideoGeneration({
      env: env(bucket),
      characterId: charId,
      generationId: started.generationId,
      fetchImpl: runwareFetch("poll-error"),
    });
    expect(polled.status).toBe("failed");
    expect(polled.failureReason).toBe("upstream died");
    expect((await videoRows()).results[0].status).toBe("failed");
    // 失敗では動画メッセージを増やさん。
    expect((await videoMessages()).results).toHaveLength(0);
  });

  it("videoInference の起動失敗も failed 行を残す", async () => {
    await expect(
      startVideoGeneration({
        env: env(bucketOf()),
        characterId: charId,
        conversationId: "rit190-conv",
        sourceMessageId: "rit190-src",
        fetchImpl: runwareFetch("init-error"),
      }),
    ).rejects.toMatchObject({ status: 502 });
    const rows = (await videoRows()).results;
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe("failed");
    expect(rows[0].failure_reason).toBe("model rejected");
  });

  it("元画像の無いメッセージ・画像なしメッセージは 404", async () => {
    await expect(
      startVideoGeneration({
        env: env(bucketOf()),
        characterId: charId,
        conversationId: "rit190-conv",
        sourceMessageId: "not-exists",
        fetchImpl: runwareFetch("succeed"),
      }),
    ).rejects.toMatchObject({ status: 404 });
    // 失敗行も残さん（対象が無いので記録も要らん）。
    expect((await videoRows()).results).toHaveLength(0);
  });

  it("Runware キー未設定なら 503", async () => {
    const envNoKey = { DB: local.d1, BUCKET: bucketOf() as unknown as R2Bucket };
    await expect(
      startVideoGeneration({
        env: envNoKey,
        characterId: charId,
        conversationId: "rit190-conv",
        sourceMessageId: "rit190-src",
        fetchImpl: runwareFetch("succeed"),
      }),
    ).rejects.toMatchObject({ status: 503 });
  });

  it("違反する指示は上流へ何も送らない", async () => {
    const fetchImpl = runwareFetch("succeed");
    await expect(
      startVideoGeneration({
        env: env(bucketOf()),
        characterId: charId,
        conversationId: "rit190-conv",
        sourceMessageId: "rit190-src",
        instruction: "17歳",
        fetchImpl,
      }),
    ).rejects.toMatchObject({ name: "MinorContentError" });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect((await videoRows()).results).toHaveLength(0);
  });

  it("元画像の指示文が違反なら、動きの指定が無害でも上流へ何も送らない", async () => {
    await local.d1
      .prepare(
        "INSERT INTO v2_image_generation (id, conversation_id, character_id, message_id, task_id, " +
          "model, prompt, negative_prompt, width, height, image_key, status, created_at) " +
          "VALUES ('minor-src-gen','rit190-conv',?,'rit190-src','t','m','17歳','',1,1,'images/rit190-src.png','ok',?)",
      )
      // 同じ発言の指示文は新しい方が使われる
      .bind(charId, NOW + 1)
      .run();
    const fetchImpl = runwareFetch("succeed");
    await expect(
      startVideoGeneration({
        env: env(bucketOf()),
        characterId: charId,
        conversationId: "rit190-conv",
        sourceMessageId: "rit190-src",
        instruction: "wind in hair",
        fetchImpl,
      }),
    ).rejects.toMatchObject({ name: "MinorContentError" });
    expect(fetchImpl).not.toHaveBeenCalled();
    await local.d1.prepare("DELETE FROM v2_image_generation WHERE id = 'minor-src-gen'").run();
  });
});
