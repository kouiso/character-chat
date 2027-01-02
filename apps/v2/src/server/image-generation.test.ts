// RIT-182: 会話起点の画像生成の確かめ — Novita 模擬 fetch＋模擬 R2＋実 D1 で、
// 成功時に画像が R2 へ入り image_key 付きメッセージと生成記録が残ること、
// 失敗時に理由つき記録だけが残ることを見る。
// @vitest-environment node
import {
  createDb,
  deleteConversationImage,
  restoreFromTurn,
  truncateFromTurn,
  v2ConversationTable,
  v2MessageTable,
} from "@v2/db";
import { PROMPT_VERSION } from "@v2/prompt";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { openLocalD1, type LocalD1 } from "../../../../packages/db/src/test/local-d1";
import { characterTable } from "../../../../src/schema/character";

import {
  buildImagePrompt,
  COMIC_PANEL_FRAMING,
  generateConversationComic,
  generateConversationImage,
} from "./image-generation";
import { assertAdultOnly, MinorContentError } from "./minor-guard";

const NOW = 1794290000000;
const PNG_HEAD = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

const novitaFetch = (taskStatus: string, includeImages = true): typeof fetch => {
  const impl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.endsWith("/txt2img") || url.endsWith("/img2img")) {
      expect(init?.method).toBe("POST");
      return Response.json({ task_id: "rit182-task" });
    }
    if (url.includes("/task-result")) {
      return Response.json({
        task: { task_id: "rit182-task", status: taskStatus, progress_percent: 100 },
        ...(includeImages
          ? { images: [{ image_url: "https://example.com/rit182.png", seed: 12345 }] }
          : {}),
      });
    }
    if (url === "https://example.com/rit182.png") {
      return new Response(PNG_HEAD, { headers: { "content-type": "image/png" } });
    }
    return new Response("unexpected", { status: 500 });
  });
  return impl as unknown as typeof fetch;
};

const bucketOf = (objects?: Map<string, Uint8Array>) => {
  const stored = new Map<string, Uint8Array>();
  const deleted: string[] = [];
  const puts: string[] = [];
  const source = objects ?? new Map<string, Uint8Array>();
  return {
    stored,
    deleted,
    puts,
    put: (async (key: string, value: ArrayBuffer | Uint8Array) => {
      puts.push(key);
      stored.set(key, value instanceof Uint8Array ? value : new Uint8Array(value));
      return { key };
    }) as unknown as R2Bucket["put"],
    delete: (async (key: string) => {
      deleted.push(key);
      stored.delete(key);
      source.delete(key);
    }) as unknown as R2Bucket["delete"],
    get: (async (key: string) => {
      const value = source.get(key);
      return value ? { arrayBuffer: async () => value.buffer } : null;
    }) as unknown as R2Bucket["get"],
  } as {
    stored: Map<string, Uint8Array>;
    deleted: string[];
    puts: string[];
    put: R2Bucket["put"];
    delete: R2Bucket["delete"];
    get: R2Bucket["get"];
  } & Pick<R2Bucket, "put" | "delete" | "get">;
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

describe("generateConversationImage", () => {
  let local: LocalD1;
  let charId: string;

  const env = (bucket: Pick<R2Bucket, "put">) => ({
    DB: local.d1,
    BUCKET: bucket as R2Bucket,
    NOVITA_API_KEY: "test-key",
  });

  const imageMessages = async () =>
    local.d1
      .prepare("SELECT id, turn, image_key FROM v2_message WHERE image_key IS NOT NULL")
      .all<{ id: string; turn: number; image_key: string }>();

  const generationRows = async () =>
    local.d1
      .prepare(
        "SELECT status, failure_reason, task_id, seed, image_key, message_id, width, height, steps, guidance_scale, strength, prompt, negative_prompt FROM v2_image_generation WHERE conversation_id = ?",
      )
      .bind("rit182-conv")
      .all<{
        status: string;
        failure_reason: string | null;
        task_id: string | null;
        seed: number | null;
        image_key: string | null;
        message_id: string | null;
        width: number | null;
        height: number | null;
        steps: number | null;
        guidance_scale: number | null;
        strength: number | null;
        prompt: string;
        negative_prompt: string | null;
      }>();

  beforeAll(async () => {
    local = await openLocalD1();
    const chars = await local.db
      .select({ id: characterTable.id, imageMeta: characterTable.imageMeta })
      .from(characterTable)
      .limit(1);
    charId = chars[0].id;
    if (!chars[0].imageMeta) {
      // seed キャラに外見が無い時だけ補う。確かめの都合で prompt 組立対象が必要なため。
      await local.d1
        .prepare("UPDATE character SET image_meta = ? WHERE id = ?")
        .bind(
          JSON.stringify({
            appearance: "long silver hair, blue eyes",
            artStyle: "anime style",
            outfit: "white dress",
            negativePrompt: "extra fingers",
          }),
          charId,
        )
        .run();
    }
    await local.db.insert(v2ConversationTable).values({
      id: "rit182-conv",
      userId: "local",
      characterId: charId,
      title: "",
      threadId: "rit182-conv",
      promptVersion: "test",
      createdAt: NOW,
      updatedAt: NOW,
    });
    await local.db.insert(v2MessageTable).values({
      id: "rit182-msg-1",
      conversationId: "rit182-conv",
      turn: 1,
      role: "assistant",
      content: "海辺を歩きながら微笑んだ。潮風が髪を揺らす。",
      createdAt: NOW,
    });
  });

  // 共有ローカル D1 は前回 run の行が残る。対象会話の生成・画像行を毎回掃除して
  // 「最後の行」を今回のテスト生成に確定させる。
  beforeEach(async () => {
    await local.d1
      .prepare("DELETE FROM v2_image_generation WHERE conversation_id = ?")
      .bind("rit182-conv")
      .run();
    await local.d1
      .prepare("DELETE FROM v2_message WHERE conversation_id = ? AND image_key IS NOT NULL")
      .bind("rit182-conv")
      .run();
  });

  afterAll(async () => {
    await local.d1.batch([
      local.d1
        .prepare("DELETE FROM v2_image_generation WHERE conversation_id = ?")
        .bind("rit182-conv"),
      local.d1.prepare("DELETE FROM v2_message WHERE conversation_id = ?").bind("rit182-conv"),
      local.d1.prepare("DELETE FROM v2_conversation WHERE id = ?").bind("rit182-conv"),
    ]);
    await local.dispose();
  });

  it("成功: R2 へ画像を置き、image_key 付きメッセージと生成記録が残る", async () => {
    const bucket = bucketOf();
    const result = await generateConversationImage({
      env: env(bucket),
      characterId: charId,
      conversationId: "rit182-conv",
      fetchImpl: novitaFetch("TASK_STATUS_SUCCEED"),
    });
    expect(result.ok).toBe(true);
    await expectNoCurrencyTables(local.d1);
    const messages = (await imageMessages()).results;
    expect(messages).toHaveLength(1);
    expect(messages[0].image_key).toMatch(/^images\/[\da-f-]+\.png$/);
    expect(bucket.stored.get(messages[0].image_key)).toEqual(PNG_HEAD);
    const rows = (await generationRows()).results;
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe("ok");
    expect(rows[0].task_id).toBe("rit182-task");
    expect(rows[0].seed).toBe(12345);
    expect(rows[0].message_id).toBe(messages[0].id);
    // 画像はターンを1つ消費する（次の会話ターンが重ならんよう）。
    expect(messages[0].turn).toBe(2);
    const reservation = await local.d1
      .prepare("SELECT COUNT(*) n FROM v2_r2_object_reservation WHERE object_key = ?")
      .bind(messages[0].image_key)
      .first<{ n: number }>();
    expect(Number(reservation?.n ?? 0)).toBe(0);
  });

  it("戻して画像を作り、さらに手前へ戻して続けると、元の返事と画像の両方が出る", async () => {
    const db = createDb(local.d1);
    for (const turn of [2, 3]) {
      await local.db.insert(v2MessageTable).values({
        id: `rit182-turn-${turn}`,
        conversationId: "rit182-conv",
        turn,
        role: "assistant",
        content: `返事${turn}`,
        createdAt: NOW + turn,
      });
    }
    try {
      await truncateFromTurn(db, "rit182-conv", 3);
      const result = await generateConversationImage({
        env: env(bucketOf()),
        characterId: charId,
        conversationId: "rit182-conv",
        fetchImpl: novitaFetch("TASK_STATUS_SUCCEED"),
      });
      expect(result.ok).toBe(true);
      await truncateFromTurn(db, "rit182-conv", 2);
      await restoreFromTurn(db, "rit182-conv", 2);
      const shown = await local.d1
        .prepare(
          "SELECT turn, content FROM v2_message WHERE conversation_id = 'rit182-conv' AND active = 1 ORDER BY turn",
        )
        .all<{ turn: number; content: string }>();
      expect(shown.results.map((row) => [row.turn, row.content])).toEqual([
        [1, expect.any(String)],
        [2, "返事2"],
        [3, "返事3"],
        [4, "（画像を生成した）"],
      ]);
    } finally {
      await local.d1
        .prepare("DELETE FROM v2_message WHERE id IN ('rit182-turn-2', 'rit182-turn-3')")
        .run();
    }
  });

  it("削除と並走した時は DB 保存に失敗した画像を R2 へ残さない", async () => {
    await local.d1
      .prepare("INSERT OR IGNORE INTO v2_conversation_tombstone (id, created_at) VALUES (?, ?)")
      .bind("rit182-conv", NOW)
      .run();
    try {
      const bucket = bucketOf();
      const result = await generateConversationImage({
        env: env(bucket),
        characterId: charId,
        conversationId: "rit182-conv",
        fetchImpl: novitaFetch("TASK_STATUS_SUCCEED"),
      });
      expect(result.ok).toBe(false);
      expect(bucket.puts).toHaveLength(0);
      expect(bucket.stored.size).toBe(0);
      expect((await imageMessages()).results).toHaveLength(0);
    } finally {
      await local.d1
        .prepare("DELETE FROM v2_conversation_tombstone WHERE id = ?")
        .bind("rit182-conv")
        .run();
    }
  });

  it("失敗: 理由つき記録だけ残り、メッセージは出さん", async () => {
    const bucket = bucketOf();
    const result = await generateConversationImage({
      env: env(bucket),
      characterId: charId,
      conversationId: "rit182-conv",
      fetchImpl: novitaFetch("TASK_STATUS_FAILED"),
    });
    expect(result.ok).toBe(false);
    const messages = (await imageMessages()).results;
    expect(messages).toHaveLength(0); // 失敗時は画像メッセージを増やさん
    const rows = (await generationRows()).results;
    const failed = rows.filter((row) => row.status === "failed");
    expect(failed).toHaveLength(1);
    expect(failed[0].failure_reason).toContain("TASK_STATUS_FAILED");
    expect(failed[0].task_id).toBe("rit182-task");
    expect(bucket.stored.size).toBe(0);
  });

  // 向き先の指定がある時は、予備経路も含めて本物の宛先へ 1 度も届かない（鍵と本文が外へ出る）。
  it("向き先の指定があると、Runware への引き継ぎも指定先へ送る", async () => {
    const urls: string[] = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      urls.push(url);
      if (url.startsWith("http://novita.invalid/")) {
        return Response.json({ reason: "NOT_ENOUGH_BALANCE" }, { status: 403 });
      }
      if (url === "http://runware.invalid/v1") {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>[];
        const task = body.find((entry) => entry.taskType !== "authentication") ?? {};
        return Response.json({
          data: [
            {
              taskType: "imageInference",
              taskUUID: task.taskUUID,
              imageURL: "http://runware.invalid/rit182.png",
              seed: 321,
            },
          ],
        });
      }
      return new Response(PNG_HEAD, { headers: { "content-type": "image/png" } });
    }) as unknown as typeof fetch;

    const result = await generateConversationImage({
      env: {
        ...env(bucketOf()),
        RUNWARE_API_KEY: "runware-test-key",
        MOCK_API_BASE: "http://novita.invalid",
        RUNWARE_API_BASE: "http://runware.invalid",
      },
      characterId: charId,
      conversationId: "rit182-conv",
      fetchImpl,
    });

    expect(result.ok).toBe(true);
    expect(urls).toContain("http://runware.invalid/v1");
    expect(urls.filter((url) => !/^http:\/\/(novita|runware)\.invalid\//u.test(url))).toEqual([]);
  });

  // Novita が残高不足等で init に落ちても、同じ固定モデルを Runware で引き継ぐ。
  it("フォールバック: Novita init 失敗時に Runware で成功する", async () => {
    const bucket = bucketOf();
    const captured: { runwareBody?: unknown[] } = {};
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("api.novita.ai")) {
        return Response.json(
          { code: 403, reason: "NOT_ENOUGH_BALANCE", message: "insufficient balance" },
          { status: 403 },
        );
      }
      if (url.includes("api.runware.ai")) {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>[];
        const inference = body.find((task) => task.taskType === "imageInference");
        if (inference) captured.runwareBody = body;
        const taskUUID = String(
          (body.find((task) => task.taskType !== "authentication") ?? {}).taskUUID ?? "",
        );
        return Response.json({
          data: [
            {
              taskType: "imageInference",
              taskUUID,
              imageURL: "https://example.com/rit182.png",
              seed: 321,
            },
          ],
        });
      }
      if (url === "https://example.com/rit182.png") {
        return new Response(PNG_HEAD, { headers: { "content-type": "image/png" } });
      }
      return new Response("unexpected", { status: 500 });
    }) as unknown as typeof fetch;

    const result = await generateConversationImage({
      env: { ...env(bucket), RUNWARE_API_KEY: "runware-test-key" },
      characterId: charId,
      conversationId: "rit182-conv",
      fetchImpl,
    });
    expect(result.ok).toBe(true);
    if (!captured.runwareBody) throw new Error("runware body not captured");
    const tasks = captured.runwareBody as Record<string, unknown>[];
    expect(tasks[0]).toEqual({ taskType: "authentication", apiKey: "runware-test-key" });
    const inference = tasks[1];
    expect(inference.taskType).toBe("imageInference");
    expect(inference.model).toBe("aiadultapp:waiillustrious@9");
    const rows = (await generationRows()).results;
    const last = rows.at(-1);
    expect(last?.status).toBe("ok");
    expect(last?.task_id).toMatch(/^runware-/);
    expect(last?.seed).toBe(321);
  });

  it("セーフモードではアダルトな場面を生成 prompt へ乗せない", async () => {
    const { setSafeMode } = await import("./user-settings");
    await local.db.insert(v2MessageTable).values({
      id: "rit182-msg-explicit",
      conversationId: "rit182-conv",
      turn: 2,
      role: "assistant",
      content: "nude",
      createdAt: NOW + 1,
    });
    try {
      await setSafeMode(local.d1, "local", true, Date.now());
      const result = await generateConversationImage({
        env: env(bucketOf()),
        characterId: charId,
        conversationId: "rit182-conv",
        fetchImpl: novitaFetch("TASK_STATUS_SUCCEED"),
      });
      expect(result.ok).toBe(true);
      const rows = (await generationRows()).results;
      const last = rows.at(-1);
      expect(last?.prompt).toContain("fully clothed");
      expect(last?.prompt).not.toContain("nude");
    } finally {
      await setSafeMode(local.d1, "local", false, Date.now());
      await local.d1
        .prepare("DELETE FROM v2_message WHERE id = ?")
        .bind("rit182-msg-explicit")
        .run();
    }
  });

  it("他人の会話は弾く", async () => {
    await local.db.insert(v2ConversationTable).values({
      id: "rit182-foreign",
      userId: "someone-else",
      characterId: charId,
      title: "",
      threadId: "rit182-foreign",
      promptVersion: "test",
      createdAt: NOW,
      updatedAt: NOW,
    });
    await expect(
      generateConversationImage({
        env: env(bucketOf()),
        characterId: charId,
        conversationId: "rit182-foreign",
        fetchImpl: novitaFetch("TASK_STATUS_SUCCEED"),
      }),
    ).rejects.toThrow();
    await local.d1.prepare("DELETE FROM v2_conversation WHERE id = ?").bind("rit182-foreign").run();
  });

  // RIT-183: 指定パラメータが Novita の request body と生成記録の両方へ届くこと。
  it("指定パラメータが上流 body と記録へ残る", async () => {
    const bucket = bucketOf();
    const captured: { initBody?: { request: Record<string, unknown> } } = {};
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith("/txt2img")) {
        captured.initBody = JSON.parse(String(init?.body));
        return Response.json({ task_id: "rit183-task" });
      }
      if (url.includes("/task-result")) {
        return Response.json({
          task: { task_id: "rit183-task", status: "TASK_STATUS_SUCCEED" },
          images: [{ image_url: "https://example.com/rit183.png", seed: 777 }],
        });
      }
      if (url === "https://example.com/rit183.png") {
        return new Response(PNG_HEAD, { headers: { "content-type": "image/png" } });
      }
      return new Response("unexpected", { status: 500 });
    }) as unknown as typeof fetch;

    const result = await generateConversationImage({
      env: env(bucket),
      characterId: charId,
      conversationId: "rit182-conv",
      params: {
        cfg: 9,
        seed: 42,
        negativePrompt: "lowres, monochrome",
        width: 1024,
        height: 768,
        strength: 0.4,
      },
      fetchImpl,
    });
    expect(result.ok).toBe(true);
    if (!captured.initBody) throw new Error("init body not captured");
    const request = captured.initBody.request;
    expect(request.width).toBe(1024);
    expect(request.height).toBe(768);
    expect(request.guidance_scale).toBe(9);
    expect(request.seed).toBe(42);
    // txt2img では strength を上流へ送らん（img2img 専用。記録には残る）。
    expect(request.strength).toBeUndefined();
    // ユーザー negative が先頭、品質基線は重複なしで残る。
    expect(String(request.negative_prompt)).toMatch(/^child, underage, lowres, monochrome/);
    expect(String(request.negative_prompt)).toContain("extra limbs");
    expect(String(request.negative_prompt).split("lowres")).toHaveLength(2);

    const rows = (await generationRows()).results;
    const last = rows.at(-1);
    expect(last?.width).toBe(1024);
    expect(last?.height).toBe(768);
    expect(last?.steps).toBe(30);
    expect(last?.guidance_scale).toBe(9);
    expect(last?.strength).toBe(0.4);
    // 上流が返した実績 seed を残す。
    expect(last?.seed).toBe(777);
  });

  it("未指定はレシピ既定値へ倒れ、既定値も記録へ残る", async () => {
    const result = await generateConversationImage({
      env: env(bucketOf()),
      characterId: charId,
      conversationId: "rit182-conv",
      fetchImpl: novitaFetch("TASK_STATUS_SUCCEED"),
    });
    expect(result.ok).toBe(true);
    const last = (await generationRows()).results.at(-1);
    expect(last?.width).toBe(832);
    expect(last?.height).toBe(1216);
    expect(last?.steps).toBe(30);
    expect(last?.guidance_scale).toBe(5);
    expect(last?.strength).toBeNull();
    expect(last?.seed).toBe(12345);
  });

  it("失敗行にも確定パラメータと指定 seed が残る", async () => {
    const result = await generateConversationImage({
      env: env(bucketOf()),
      characterId: charId,
      conversationId: "rit182-conv",
      params: { cfg: 12, seed: 99, width: 640, height: 896 },
      fetchImpl: novitaFetch("TASK_STATUS_FAILED"),
    });
    expect(result.ok).toBe(false);
    const last = (await generationRows()).results.at(-1);
    expect(last?.status).toBe("failed");
    expect(last?.width).toBe(640);
    expect(last?.height).toBe(896);
    expect(last?.guidance_scale).toBe(12);
    expect(last?.seed).toBe(99);
  });

  // RIT-184: 履歴画像を参照元に img2img で表情変更。base64・strength・依頼文・派生関係を見る。
  it("i2i: 参照元メッセージの R2 画像を base64 で渡し、strength と派生元を記録する", async () => {
    // 先に txt2img で参照元画像を1枚作る。
    const bucket = bucketOf();
    const first = await generateConversationImage({
      env: env(bucket),
      characterId: charId,
      conversationId: "rit182-conv",
      fetchImpl: novitaFetch("TASK_STATUS_SUCCEED"),
    });
    expect(first.ok).toBe(true);
    const sourceMessage = (await imageMessages()).results.at(-1);
    if (!sourceMessage || first.ok !== true) throw new Error("source image missing");
    const sourceGeneration = (await generationRows()).results.at(-1);

    // 参照元画像の R2 内容を既知のバイトで埋め、img2img init body を捕まえる。
    const r2 = new Map([[sourceMessage.image_key, PNG_HEAD]]);
    const bucket2 = bucketOf(r2);
    const captured: { body?: { request: Record<string, unknown> } } = {};
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith("/img2img")) {
        captured.body = JSON.parse(String(init?.body));
        return Response.json({ task_id: "rit184-task" });
      }
      if (url.includes("/task-result")) {
        return Response.json({
          task: { task_id: "rit184-task", status: "TASK_STATUS_SUCCEED" },
          images: [{ image_url: "https://example.com/rit184.png", seed: 55 }],
        });
      }
      if (url === "https://example.com/rit184.png") {
        return new Response(PNG_HEAD, { headers: { "content-type": "image/png" } });
      }
      return new Response("unexpected", { status: 500 });
    }) as unknown as typeof fetch;

    const result = await generateConversationImage({
      env: env(bucket2),
      characterId: charId,
      conversationId: "rit182-conv",
      params: { strength: 0.3 },
      sourceMessageId: sourceMessage.id,
      instruction: "怒った顔",
      fetchImpl,
    });
    expect(result.ok).toBe(true);
    if (!captured.body) throw new Error("img2img init body not captured");
    const request = captured.body.request;
    expect(request.strength).toBe(0.3);
    expect(request.image_base64).toBe(btoa(String.fromCharCode(...PNG_HEAD)));
    expect(String(request.prompt)).toMatch(/^怒った顔,/);

    const last = (await generationRows()).results.at(-1);
    expect(last?.status).toBe("ok");
    expect(last?.strength).toBe(0.3);
    expect(sourceGeneration).toBeTruthy();
    // generation id 列は select 句に入ってないので直接読む。
    const lineage = await local.d1
      .prepare("SELECT source_generation_id FROM v2_image_generation WHERE id = ?")
      .bind((result as { generationId: string }).generationId)
      .first<{ source_generation_id: string | null }>();
    const sourceGen = await local.d1
      .prepare("SELECT id FROM v2_image_generation WHERE message_id = ?")
      .bind(sourceMessage.id)
      .first<{ id: string }>();
    expect(lineage?.source_generation_id).toBe(sourceGen?.id);
  });

  it("i2i: 上げた参照画像を base64 で渡し、派生元なしで記録する", async () => {
    const captured: { body?: { request: Record<string, unknown> } } = {};
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith("/img2img")) {
        captured.body = JSON.parse(String(init?.body));
        return Response.json({ task_id: "ref-task" });
      }
      if (url.includes("/task-result")) {
        return Response.json({
          task: { task_id: "ref-task", status: "TASK_STATUS_SUCCEED" },
          images: [{ image_url: "https://example.com/ref.png", seed: 7 }],
        });
      }
      if (url === "https://example.com/ref.png") {
        return new Response(PNG_HEAD, { headers: { "content-type": "image/png" } });
      }
      return new Response("unexpected", { status: 500 });
    }) as unknown as typeof fetch;
    const uploaded = btoa(String.fromCharCode(...PNG_HEAD));

    const result = await generateConversationImage({
      env: env(bucketOf()),
      characterId: charId,
      conversationId: "rit182-conv",
      instruction: "夕方の窓辺",
      referenceImageBase64: uploaded,
      fetchImpl,
    });

    expect(result.ok).toBe(true);
    const request = captured.body?.request;
    expect(request?.image_base64).toBe(uploaded);
    expect(String(request?.prompt)).toMatch(/^夕方の窓辺,/);
    expect(request?.strength).toBe(0.45);
    if (result.ok !== true) throw new Error("generation failed");
    const lineage = await local.d1
      .prepare("SELECT source_generation_id, strength FROM v2_image_generation WHERE id = ?")
      .bind(result.generationId)
      .first<{ source_generation_id: string | null; strength: number | null }>();
    expect(lineage?.source_generation_id).toBeNull();
    expect(lineage?.strength).toBe(0.45);
  });

  describe("参照画像・表情変更の依頼文は段階ごとの禁止タグを通る（IMG-1）", () => {
    const setPhase = (phase: string) =>
      local.d1
        .prepare(
          "INSERT OR REPLACE INTO v2_ledger (conversation_id, turn, ledger_json, created_at) VALUES (?, ?, ?, ?)",
        )
        .bind(
          "rit182-conv",
          1,
          JSON.stringify({
            phase,
            location: "寝室",
            time: "深夜",
            present: ["さくら"],
            clothing: {},
            position: null,
            lastEvents: [],
            items: {},
          }),
          NOW,
        )
        .run();

    const upstreamFor = async (
      instruction: string,
      negativeOverride?: string,
    ): Promise<{ prompt: string; negativePrompt: string }> => {
      const captured: { prompt?: string; negativePrompt?: string } = {};
      const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (url.endsWith("/img2img")) {
          const request = JSON.parse(String(init?.body)).request;
          captured.prompt = request.prompt;
          captured.negativePrompt = request.negative_prompt;
          return Response.json({ task_id: "img1-task" });
        }
        if (url.includes("/task-result")) {
          return Response.json({
            task: { task_id: "img1-task", status: "TASK_STATUS_SUCCEED" },
            images: [{ image_url: "https://example.com/img1.png", seed: 1 }],
          });
        }
        if (url === "https://example.com/img1.png") {
          return new Response(PNG_HEAD, { headers: { "content-type": "image/png" } });
        }
        return new Response("unexpected", { status: 500 });
      }) as unknown as typeof fetch;
      const result = await generateConversationImage({
        env: env(bucketOf()),
        characterId: charId,
        conversationId: "rit182-conv",
        instruction,
        params: negativeOverride ? { negativePrompt: negativeOverride } : undefined,
        referenceImageBase64: btoa(String.fromCharCode(...PNG_HEAD)),
        fetchImpl,
      });
      expect(result.ok).toBe(true);
      return { prompt: captured.prompt ?? "", negativePrompt: captured.negativePrompt ?? "" };
    };

    afterAll(async () => {
      await local.d1
        .prepare("DELETE FROM v2_ledger WHERE conversation_id = ?")
        .bind("rit182-conv")
        .run();
    });

    it("違反する依頼文は img2img を呼ばない", async () => {
      await expect(upstreamFor("17歳")).rejects.toThrow(MinorContentError);
    });

    it("セーフモードではアダルトな依頼文を生成 prompt へ乗せない", async () => {
      const { setSafeMode } = await import("./user-settings");
      await setPhase("climax");
      await setSafeMode(local.d1, "local", true, Date.now());
      try {
        const { prompt, negativePrompt } = await upstreamFor("sexual pose, cum, window light");
        expect(prompt).toContain("fully clothed");
        expect(prompt).toContain("window light");
        expect(prompt).not.toMatch(/(?:^|, )cum(?:,|$)/);
        expect(prompt).not.toContain("sexual pose");
        expect(negativePrompt).toMatch(/(?:^|, )cum(?:,|$)/);
      } finally {
        await setSafeMode(local.d1, "local", false, Date.now());
      }
    });

    it("セーフモードでは頬を膨らませる無害な依頼を残す", async () => {
      const { setSafeMode } = await import("./user-settings");
      await setPhase("conversation");
      await setSafeMode(local.d1, "local", true, Date.now());
      try {
        const { prompt } = await upstreamFor("頬をぱんぱんに膨らませて");
        expect(prompt).toContain("頬をぱんぱんに膨らませて");
      } finally {
        await setSafeMode(local.d1, "local", false, Date.now());
      }
    });

    it("セーフモードでは腹部を膨らませる依頼を残さない", async () => {
      const { setSafeMode } = await import("./user-settings");
      await setPhase("conversation");
      await setSafeMode(local.d1, "local", true, Date.now());
      try {
        const { prompt } = await upstreamFor("お腹をぱんぱんに膨らませて");
        expect(prompt).not.toContain("お腹をぱんぱんに膨らませて");
      } finally {
        await setSafeMode(local.d1, "local", false, Date.now());
      }
    });

    it("セーフモードでは修飾語のある腹部の膨張指示を残さない", async () => {
      const { setSafeMode } = await import("./user-settings");
      await setPhase("conversation");
      await setSafeMode(local.d1, "local", true, Date.now());
      try {
        const { prompt } = await upstreamFor("お腹を風船みたいにぱんぱんに膨らませて");
        expect(prompt).not.toContain("お腹を風船みたいにぱんぱんに膨らませて");
      } finally {
        await setSafeMode(local.d1, "local", false, Date.now());
      }
    });

    it("セーフモードでは露出タグを依頼文から外す", async () => {
      const { setSafeMode } = await import("./user-settings");
      await setPhase("conversation");
      await setSafeMode(local.d1, "local", true, Date.now());
      try {
        const { prompt, negativePrompt } = await upstreamFor("nudity, window light");
        expect(prompt).toContain("window light");
        expect(prompt).not.toContain("nudity");
        expect(negativePrompt).toContain("nudity");
      } finally {
        await setSafeMode(local.d1, "local", false, Date.now());
      }
    });

    it("afterglow の依頼文から体液付着タグを除き、ほかの語は残す", async () => {
      await setPhase("afterglow");
      const { prompt, negativePrompt } = await upstreamFor("cum, window light");
      expect(prompt).toContain("window light");
      expect(prompt).not.toMatch(/(?:^|, )cum(?:,|$)/);
      expect(negativePrompt).toMatch(/(?:^|, )cum(?:,|$)/);
      expect(negativePrompt.startsWith("child, underage, cum,")).toBe(true);
      expect(negativePrompt).not.toContain("window light");
    });

    it("重み付きの複合グループに混ざった体液付着タグも negative へ移す", async () => {
      await setPhase("afterglow");
      const { prompt, negativePrompt } = await upstreamFor(
        "(cum, window light:1.2), (hair_with_cum, covered_in_cum:1.3)",
      );
      expect(prompt).toContain("(window light:1.2)");
      expect(prompt).not.toMatch(/(?:^|, |\()cum(?:,|\)|$)/);
      expect(prompt).not.toContain("hair_with_cum");
      expect(prompt).not.toContain("covered_in_cum");
      expect(negativePrompt).toMatch(/(?:^|, )cum(?:,|$)/);
      expect(negativePrompt).toContain("hair_with_cum");
      expect(negativePrompt).toContain("covered_in_cum");
    });

    it("重みのない括弧に混ざった体液付着タグも negative へ移す", async () => {
      await setPhase("afterglow");
      const { prompt, negativePrompt } = await upstreamFor("(cum, window light)");
      expect(prompt).toContain("window light");
      expect(prompt).not.toMatch(/(?:^|, |\()cum(?:,|\)|$)/);
      expect(negativePrompt).toMatch(/(?:^|, )cum(?:,|$)/);
      expect(negativePrompt).not.toContain("window light");
    });

    it("利用者が重みを付けた negative を、除去タグの重みなし表記で潰さない", async () => {
      await setPhase("conversation");
      const { negativePrompt } = await upstreamFor("nude, window light", "(nude:1.6)");
      expect(negativePrompt).toContain("(nude:1.6)");
      expect(negativePrompt).not.toMatch(/(?:^|, )nude(?:,|$)/);
    });

    it("重みなし括弧の内側にある negative の重み付き設定も潰さない", async () => {
      await setPhase("afterglow");
      const { negativePrompt } = await upstreamFor(
        "(cum, window light)",
        "(soft focus, (cum:1.6))",
      );
      expect(negativePrompt).toContain("(soft focus, (cum:1.6))");
      const beforeOverride = negativePrompt.split("(soft focus, (cum:1.6))")[0];
      expect(beforeOverride).not.toMatch(/(?:^|, )cum(?:,|$)/);
    });

    it("同じタグでは重み付きを残し、重みなしの重複を入れ子でも外す", async () => {
      await setPhase("conversation");
      const { negativePrompt } = await upstreamFor(
        "window light",
        "nude, (soft focus, (nude:1.6))",
      );
      expect(negativePrompt).toContain("(soft focus, (nude:1.6))");
      expect(negativePrompt).not.toMatch(/(?:^|, )nude(?:,|$)/);
    });

    it("小数点だけ・末尾小数点の重みの入れ子でも体液付着タグだけ negative へ移す", async () => {
      await setPhase("afterglow");
      const { prompt, negativePrompt } = await upstreamFor(
        "((cum, window light):.6), ((hair_with_cum, soft focus):1.)",
      );
      expect(prompt).toContain("((window light):.6)");
      expect(prompt).toContain("((soft focus):1.)");
      expect(prompt).not.toMatch(/(?:^|, |\()cum(?:,|\)|$)/);
      expect(prompt).not.toContain("hair_with_cum");
      expect(negativePrompt).toMatch(/(?:^|, )cum(?:,|$)/);
      expect(negativePrompt).toContain("hair_with_cum");
    });

    it("既定 negative にある重みなしの禁止タグは先頭へ移して切り捨てを防ぐ", async () => {
      await setPhase("afterglow");
      const { negativePrompt } = await upstreamFor("facial, window light");
      expect(negativePrompt.startsWith("child, underage, facial,")).toBe(true);
      expect(negativePrompt.split("facial")).toHaveLength(2);
    });

    it("hair_with_cum と covered_in_cum も、通常の表記と重み付きの表記の両方で除く", async () => {
      await setPhase("climax");
      const { prompt, negativePrompt } = await upstreamFor(
        "hair_with_cum, (covered_in_cum:1.2), window light",
      );
      expect(prompt).toContain("window light");
      expect(prompt).not.toContain("hair_with_cum");
      expect(prompt).not.toContain("covered_in_cum");
      expect(negativePrompt).toContain("hair_with_cum");
      expect(negativePrompt).toContain("covered_in_cum");
      expect(negativePrompt.split("hair_with_cum")).toHaveLength(2);
      expect(negativePrompt.split("covered_in_cum")).toHaveLength(2);
    });

    it("conversation の依頼文から会話に似合わない明示タグを除く", async () => {
      await setPhase("conversation");
      const { prompt } = await upstreamFor("nude, window light");
      expect(prompt).toContain("window light");
      expect(prompt).not.toMatch(/(?:^|, )nude(?:,|$)/);
    });
  });

  it("i2i: strength 未指定は v1 既定 0.45 へ倒す", async () => {
    const bucket = bucketOf();
    await generateConversationImage({
      env: env(bucket),
      characterId: charId,
      conversationId: "rit182-conv",
      fetchImpl: novitaFetch("TASK_STATUS_SUCCEED"),
    });
    const sourceMessage = (await imageMessages()).results.at(-1);
    if (!sourceMessage) throw new Error("source image missing");
    const r2 = new Map([[sourceMessage.image_key, PNG_HEAD]]);
    const bucket2 = bucketOf(r2);
    const fetchImpl = novitaFetch("TASK_STATUS_SUCCEED");
    const result = await generateConversationImage({
      env: env(bucket2),
      characterId: charId,
      conversationId: "rit182-conv",
      sourceMessageId: sourceMessage.id,
      fetchImpl,
    });
    expect(result.ok).toBe(true);
    const last = (await generationRows()).results.at(-1);
    expect(last?.strength).toBe(0.45);
  });

  it("i2i: 参照元が無い・画像でないメッセージは 404", async () => {
    await expect(
      generateConversationImage({
        env: env(bucketOf()),
        characterId: charId,
        conversationId: "rit182-conv",
        sourceMessageId: "rit182-msg-1", // テキストのみのメッセージ
        fetchImpl: novitaFetch("TASK_STATUS_SUCCEED"),
      }),
    ).rejects.toThrow("参照元の画像が見つかりません");
    await expect(
      generateConversationImage({
        env: env(bucketOf()),
        characterId: charId,
        conversationId: "rit182-conv",
        sourceMessageId: "no-such-message",
        fetchImpl: novitaFetch("TASK_STATUS_SUCCEED"),
      }),
    ).rejects.toThrow("参照元の画像が見つかりません");
  });
});

describe("generateConversationComic", () => {
  // RIT-189: 4コマ漫画。同じ会話シードを使い、group_id・panel_index・
  // コマごとの構図違い・部分失敗・コマ単位の再生成を見る。
  let local: LocalD1;
  let charId: string;

  const env = (bucket: Pick<R2Bucket, "put">) => ({
    DB: local.d1,
    BUCKET: bucket as R2Bucket,
    NOVITA_API_KEY: "test-key",
  });

  const imageMessages = async () =>
    local.d1
      .prepare(
        "SELECT id, turn, content FROM v2_message WHERE conversation_id = ? AND image_key IS NOT NULL ORDER BY turn",
      )
      .bind("rit189-conv")
      .all<{ id: string; turn: number; content: string }>();

  const generationRows = async () =>
    local.d1
      .prepare(
        "SELECT status, failure_reason, group_id, panel_index, prompt FROM v2_image_generation WHERE conversation_id = ? ORDER BY panel_index, created_at",
      )
      .bind("rit189-conv")
      .all<{
        status: string;
        failure_reason: string | null;
        group_id: string | null;
        panel_index: number | null;
        prompt: string;
      }>();

  // コマ番号で成否を分ける模擬 fetch。init の N 回目だけ失敗させる。
  // 4コマは並列に投げるので、上流へ届く順番は D1 の待ちしだいで入れ替わる。何番目の起動を
  // 落とすかで決めると落ちるコマが走るたびに変わる（CI で再生成の試験が 409 になった）。
  // プロンプトに入る構図指示からコマを特定し、指定したコマだけを落とす。
  const panelOfPrompt = (prompt: string): number | undefined =>
    COMIC_PANEL_FRAMING.map((framing, index) => ({ framing, index }))
      .filter(({ framing }) => prompt.includes(framing))
      .sort((left, right) => right.framing.length - left.framing.length)[0]?.index;

  const urlOf = (input: RequestInfo | URL): string =>
    typeof input === "string" ? input : input instanceof URL ? input.href : input.url;

  const taskResult = (taskId: string, failed: boolean): Response =>
    Response.json({
      task: {
        task_id: taskId,
        status: failed ? "TASK_STATUS_FAILED" : "TASK_STATUS_SUCCEED",
        progress_percent: 100,
      },
      ...(failed ? {} : { images: [{ image_url: "https://example.com/rit189.png", seed: 7 }] }),
    });

  const novitaFetchFailPanel = (failPanelIndex: number): typeof fetch => {
    let initCount = 0;
    const failedTasks = new Set<string>();
    const impl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = urlOf(input);
      if (url.endsWith("/txt2img") || url.endsWith("/img2img")) {
        initCount += 1;
        const taskId = `rit189-task-${initCount}`;
        const body = JSON.parse(String(init?.body)) as { request: { prompt: string } };
        if (panelOfPrompt(body.request.prompt) === failPanelIndex) failedTasks.add(taskId);
        return Response.json({ task_id: taskId });
      }
      if (url.includes("/task-result")) {
        const taskId = new URL(url).searchParams.get("task_id") ?? "";
        return taskResult(taskId, failedTasks.has(taskId));
      }
      if (url === "https://example.com/rit189.png") {
        return new Response(PNG_HEAD, { headers: { "content-type": "image/png" } });
      }
      return new Response("unexpected", { status: 500 });
    });
    return impl as unknown as typeof fetch;
  };

  beforeAll(async () => {
    local = await openLocalD1();
    const chars = await local.db
      .select({ id: characterTable.id, imageMeta: characterTable.imageMeta })
      .from(characterTable)
      .limit(1);
    charId = chars[0].id;
    if (!chars[0].imageMeta) {
      await local.d1
        .prepare("UPDATE character SET image_meta = ? WHERE id = ?")
        .bind(
          JSON.stringify({
            appearance: "long silver hair, blue eyes",
            artStyle: "anime style",
            outfit: "white dress",
          }),
          charId,
        )
        .run();
    }
    await local.db.insert(v2ConversationTable).values({
      id: "rit189-conv",
      userId: "local",
      characterId: charId,
      title: "",
      threadId: "rit189-conv",
      promptVersion: "test",
      createdAt: NOW,
      updatedAt: NOW,
    });
    // 4文あるシーン。コマ分けが文単位で効くかを見るため複文にする。
    await local.db.insert(v2MessageTable).values({
      id: "rit189-msg-1",
      conversationId: "rit189-conv",
      turn: 1,
      role: "assistant",
      content: "浜辺を歩く。貝を拾った。波が寄せる。夕日が沈む。",
      createdAt: NOW,
    });
  });

  beforeEach(async () => {
    await local.d1
      .prepare("DELETE FROM v2_image_generation WHERE conversation_id = ?")
      .bind("rit189-conv")
      .run();
    await local.d1
      .prepare("DELETE FROM v2_message WHERE conversation_id = ? AND image_key IS NOT NULL")
      .bind("rit189-conv")
      .run();
  });

  afterAll(async () => {
    await local.d1.batch([
      local.d1
        .prepare("DELETE FROM v2_image_generation WHERE conversation_id = ?")
        .bind("rit189-conv"),
      local.d1.prepare("DELETE FROM v2_message WHERE conversation_id = ?").bind("rit189-conv"),
      local.d1.prepare("DELETE FROM v2_conversation WHERE id = ?").bind("rit189-conv"),
    ]);
    await local.dispose();
  });

  it("セーフモードでは4コマへアダルトな場面を乗せない", async () => {
    const { setSafeMode } = await import("./user-settings");
    await local.db.insert(v2MessageTable).values({
      id: "rit189-msg-explicit",
      conversationId: "rit189-conv",
      turn: 2,
      role: "assistant",
      content: "nude",
      createdAt: NOW + 1,
    });
    try {
      await setSafeMode(local.d1, "local", true, Date.now());
      const result = await generateConversationComic({
        env: env(bucketOf()),
        characterId: charId,
        conversationId: "rit189-conv",
        fetchImpl: novitaFetch("TASK_STATUS_SUCCEED"),
      });
      expect(result.ok).toBe(true);
      const rows = (await generationRows()).results;
      expect(rows).toHaveLength(4);
      expect(rows[0].prompt).toContain("wide shot");
      expect(rows[1].prompt).toContain("close-up");
      expect(rows[2].prompt).toContain("medium shot");
      expect(rows[3].prompt).toContain("emotional expression");
      for (const row of rows) {
        expect(row.prompt).toContain("fully clothed");
        expect(row.prompt).not.toContain("nude");
      }
    } finally {
      await setSafeMode(local.d1, "local", false, Date.now());
      await local.d1
        .prepare("DELETE FROM v2_message WHERE id = ?")
        .bind("rit189-msg-explicit")
        .run();
    }
  });

  it("4コマの場面に声の調子のしるしを積まん（RIT-212）", async () => {
    await local.db.insert(v2MessageTable).values({
      id: "rit189-msg-tone",
      conversationId: "rit189-conv",
      turn: 2,
      role: "assistant",
      content: "<tone>whisper</tone><dialogue>あ</dialogue>",
      createdAt: NOW + 1,
    });
    try {
      const result = await generateConversationComic({
        env: env(bucketOf()),
        characterId: charId,
        conversationId: "rit189-conv",
        fetchImpl: novitaFetch("TASK_STATUS_SUCCEED"),
      });
      expect(result.ok).toBe(true);
      const rows = (await generationRows()).results;
      expect(rows).toHaveLength(4);
      for (const row of rows) {
        expect(row.prompt).not.toContain("tone");
        expect(row.prompt).not.toContain("whisper");
      }
    } finally {
      await local.d1.prepare("DELETE FROM v2_message WHERE id = ?").bind("rit189-msg-tone").run();
    }
  });

  it("成功: 4コマが同じ group_id・panel_index 0-3・別構図で記録され、メッセージも4行", async () => {
    const bucket = bucketOf();
    const result = await generateConversationComic({
      env: env(bucket),
      characterId: charId,
      conversationId: "rit189-conv",
      fetchImpl: novitaFetch("TASK_STATUS_SUCCEED"),
    });
    expect(result.ok).toBe(true);
    expect(result.panels).toHaveLength(4);
    expect(result.panels.every((panel) => panel.ok)).toBe(true);

    const rows = (await generationRows()).results;
    expect(rows).toHaveLength(4);
    expect(new Set(rows.map((row) => row.group_id))).toEqual(new Set([result.groupId]));
    expect(rows.map((row) => row.panel_index)).toEqual([0, 1, 2, 3]);
    expect(rows[0].prompt).toContain("wide shot");
    expect(rows[1].prompt).toContain("close-up");
    expect(rows[2].prompt).toContain("medium shot");
    expect(rows[3].prompt).toContain("emotional expression");
    // 身元 anchor はコマ間で同じ（身元一致が漫画の前提）。
    expect(rows.every((row) => row.prompt.includes("silver hair"))).toBe(true);

    const messages = (await imageMessages()).results;
    expect(messages).toHaveLength(4);
    expect(messages[0].content).toBe("（4コマ 1/4）");
    // コマごとにターンをずらすので画像メッセージのユニーク制約に当たらん。
    expect(new Set(messages.map((row) => row.turn)).size).toBe(4);
  });

  it("部分失敗: 落ちたコマだけ failed 行になり、他コマは残る", async () => {
    const result = await generateConversationComic({
      env: env(bucketOf()),
      characterId: charId,
      conversationId: "rit189-conv",
      fetchImpl: novitaFetchFailPanel(1),
    });
    expect(result.ok).toBe(true);
    expect(result.panels.filter((panel) => panel.ok)).toHaveLength(3);
    const rows = (await generationRows()).results;
    expect(rows).toHaveLength(4);
    const failed = rows.filter((row) => row.status === "failed");
    expect(failed).toHaveLength(1);
    expect(failed[0].panel_index).toBe(1);
    expect(failed[0].failure_reason).toBeTruthy();
    // 失敗コマにメッセージは出さん（成功 3 行だけ）。
    expect((await imageMessages()).results).toHaveLength(3);
  });

  it("コマ単位の再生成: 同じ groupId・panelIndex で1コマだけ足せる", async () => {
    const first = await generateConversationComic({
      env: env(bucketOf()),
      characterId: charId,
      conversationId: "rit189-conv",
      fetchImpl: novitaFetchFailPanel(1),
    });
    const retry = await generateConversationComic({
      env: env(bucketOf()),
      characterId: charId,
      conversationId: "rit189-conv",
      groupId: first.groupId,
      panelIndex: 1,
      fetchImpl: novitaFetch("TASK_STATUS_SUCCEED"),
    });
    expect(retry.ok).toBe(true);
    expect(retry.panels).toHaveLength(1);
    const rows = (await generationRows()).results;
    expect(rows).toHaveLength(5);
    const retried = rows.filter((row) => row.panel_index === 1);
    expect(retried.map((row) => row.status)).toEqual(["failed", "ok"]);
    expect(retried.every((row) => row.group_id === first.groupId)).toBe(true);
    expect((await imageMessages()).results).toHaveLength(4);
  });

  it("再生成の束は会話内に限る: 無い groupId は 404", async () => {
    await expect(
      generateConversationComic({
        env: env(bucketOf()),
        characterId: charId,
        conversationId: "rit189-conv",
        groupId: "not-exists",
        panelIndex: 0,
        fetchImpl: novitaFetch("TASK_STATUS_SUCCEED"),
      }),
    ).rejects.toMatchObject({ status: 404 });
  });

  it("生成済みのコマへは再生成しない: 画像ある panelIndex は 409", async () => {
    const first = await generateConversationComic({
      env: env(bucketOf()),
      characterId: charId,
      conversationId: "rit189-conv",
      fetchImpl: novitaFetch("TASK_STATUS_SUCCEED"),
    });
    await expect(
      generateConversationComic({
        env: env(bucketOf()),
        characterId: charId,
        conversationId: "rit189-conv",
        groupId: first.groupId,
        panelIndex: 0,
        fetchImpl: novitaFetch("TASK_STATUS_SUCCEED"),
      }),
    ).rejects.toMatchObject({ status: 409 });
    // 409 で何も足されん（4行のまま）。
    expect((await generationRows()).results).toHaveLength(4);
  });

  it("消したコマは再生成できる: 消された行の message_id に引っ張られん", async () => {
    const first = await generateConversationComic({
      env: env(bucketOf()),
      characterId: charId,
      conversationId: "rit189-conv",
      fetchImpl: novitaFetch("TASK_STATUS_SUCCEED"),
    });
    const deletedMessageId = first.panels[0].ok ? first.panels[0].messageId : "";
    await deleteConversationImage(
      createDb(env(bucketOf()).DB),
      { userId: "local", characterId: charId, promptVersion: PROMPT_VERSION },
      "rit189-conv",
      deletedMessageId,
    );
    const retry = await generateConversationComic({
      env: env(bucketOf()),
      characterId: charId,
      conversationId: "rit189-conv",
      groupId: first.groupId,
      panelIndex: 0,
      fetchImpl: novitaFetch("TASK_STATUS_SUCCEED"),
    });
    expect(retry.ok).toBe(true);
    expect(retry.panels[0].ok).toBe(true);
  });
});

describe("buildImagePrompt", () => {
  it("外見 anchor・衣装・シーンを1本の prompt に組み、negative を合わせる", () => {
    const { prompt, negativePrompt } = buildImagePrompt(
      {
        visualPrompt: "soft lighting",
        imageMeta: {
          appearance: "silver hair",
          artStyle: "anime",
          outfit: "white dress",
          negativePrompt: "extra limbs",
        },
        loraModel: null,
        loraWeight: null,
        loraTriggerPrompt: null,
      },
      [{ role: "assistant", content: "浜辺で微笑む" }],
      "conversation",
      1,
    );
    expect(prompt).toContain("anime");
    expect(prompt).toContain("silver hair");
    expect(prompt).toContain("white dress");
    expect(prompt).toContain("soft lighting");
    expect(prompt).toContain("浜辺で微笑む");
    expect(negativePrompt).toContain("extra limbs");
    expect(negativePrompt).toContain("lowres");
  });

  it("直前の返事の声の調子のしるしをシーンに積まん（RIT-212）", () => {
    const { prompt } = buildImagePrompt(
      {
        visualPrompt: "soft lighting",
        imageMeta: { appearance: "silver hair", artStyle: "anime", outfit: "white dress" },
        loraModel: null,
        loraWeight: null,
        loraTriggerPrompt: null,
      },
      [{ role: "assistant", content: "<tone>whisper</tone><dialogue>あ</dialogue>" }],
      "conversation",
      1,
    );
    expect(prompt).not.toContain("tone");
    expect(prompt).not.toContain("whisper");
  });

  it("ユーザー negative を先頭へ置き、品質基線は重複を間引いて残す", () => {
    const { negativePrompt } = buildImagePrompt(
      {
        visualPrompt: null,
        imageMeta: { appearance: "x", artStyle: "y", negativePrompt: "bad anatomy" },
        loraModel: null,
        loraWeight: null,
        loraTriggerPrompt: null,
      },
      [],
      "conversation",
      1,
      "monochrome, lowres",
    );
    expect(negativePrompt).toMatch(/^child, underage, monochrome, lowres/);
    // キャラ設定の bad anatomy と基線の品質語は残り、lowres は重複しない。
    expect(negativePrompt).toContain("bad anatomy");
    expect(negativePrompt).toContain("watermark");
    expect(negativePrompt.split("lowres")).toHaveLength(2);
  });

  // RIT-186: 台帳フェーズでガードが切り替わる（v1 組み立ての移植）。
  const visual = {
    visualPrompt: "long hair",
    imageMeta: { appearance: "silver hair, blue eyes", artStyle: "anime" },
    loraModel: null,
    loraWeight: null,
    loraTriggerPrompt: null,
  };

  it("conversation フェーズは着衣ヒントと性的 negative で締める", () => {
    const { prompt, negativePrompt } = buildImagePrompt(visual, [], "conversation", 1);
    expect(prompt).toContain("fully clothed");
    expect(prompt).toContain("1girl, solo");
    expect(prompt).toContain("(silver hair:1.5)"); // conversation は anchor 弱め
    expect(negativePrompt).toContain("nsfw");
    expect(negativePrompt).toContain("nipples");
    expect(negativePrompt).toContain("male, man"); // solo フェーズは男タグを殺す
  });

  it("erotic/climax フェーズは裸体肯定とクライマックス系ガードへ切り替わる", () => {
    const erotic = buildImagePrompt(visual, [], "erotic", 2);
    expect(erotic.prompt).toContain("completely_nude");
    expect(erotic.prompt).toContain("1girl, 1boy, hetero, couple");
    expect(erotic.prompt).toContain("(silver hair:1.6)");
    expect(erotic.negativePrompt).toContain("cumshot");
    expect(erotic.negativePrompt).not.toContain("male, man");

    const climax = buildImagePrompt(visual, [], "climax", 1);
    expect(climax.prompt).toContain("creampie");
    // 顔・髪まみれホラー対策: 浮遊cumはpositiveから剥がれ、negative側で殺す。
    expect(climax.prompt).not.toMatch(/(?:^|, )cum(?:,|$)/);
    expect(climax.negativePrompt).toContain("cum_on_face");
    expect(climax.negativePrompt).toContain("bukkake");
  });

  it("キャラ設定由来の付着タグも positive から negative へ移す", () => {
    const withCumTags = {
      visualPrompt: null,
      imageMeta: {
        appearance: "silver hair, hair_with_cum",
        artStyle: "anime",
        outfit: "covered_in_cum",
      },
      loraModel: null,
      loraWeight: null,
      loraTriggerPrompt: null,
    };
    const { prompt, negativePrompt } = buildImagePrompt(withCumTags, [], "climax", 1);
    expect(prompt).not.toContain("hair_with_cum");
    expect(prompt).not.toContain("covered_in_cum");
    expect(negativePrompt).toContain("hair_with_cum");
    expect(negativePrompt).toContain("covered_in_cum");
  });

  it("シーン文の明示キーワードを対応タグへ翻し、conversation では露出系タグを剥がす", () => {
    const history = [{ role: "assistant", content: "中出しをねだる声が震えた" }];
    const erotic = buildImagePrompt(visual, history, "erotic", 1);
    expect(erotic.prompt).toContain("creampie");
    // conversation でも明示検知タグは残る（フェーズ誤判定への保護）が、
    // 露出系の語（nude/pussy 等）は剥がれる。
    const conversation = buildImagePrompt(
      visual,
      [{ role: "assistant", content: "中出しをねだって nude になった" }],
      "conversation",
      1,
    );
    expect(conversation.prompt).toContain("creampie");
    expect(conversation.prompt).not.toContain("cum_in_pussy");
    expect(conversation.prompt).not.toContain("nude");
  });

  it("セーフモードではアダルトな場面とフェーズを外し、着衣の会話絵へ倒す", () => {
    const { prompt, negativePrompt } = buildImagePrompt(
      visual,
      [{ role: "assistant", content: "nude" }],
      "climax",
      1,
      undefined,
      { safeMode: true },
    );
    expect(prompt).toContain("fully clothed");
    expect(prompt).not.toContain("nude");
    expect(prompt).not.toContain("completely_nude");
    expect(negativePrompt).toContain("nsfw");
  });

  it("セーフモードではキャラ外見・衣装へ混ざった露出タグも載せない", () => {
    const adultVisual = {
      visualPrompt: "soft lighting, nipples",
      imageMeta: {
        appearance: "silver hair, nude",
        artStyle: "anime",
        outfit: "covered_in_cum, white dress",
      },
      loraModel: null,
      loraWeight: null,
      loraTriggerPrompt: null,
    };
    const { prompt } = buildImagePrompt(adultVisual, [], "climax", 1, undefined, {
      safeMode: true,
    });
    expect(prompt).toContain("white dress");
    expect(prompt).not.toContain("nude");
    expect(prompt).not.toContain("nipples");
    expect(prompt).not.toContain("covered_in_cum");
  });

  it("既知の失敗タグは常に negative 側へ入る", () => {
    const { negativePrompt } = buildImagePrompt(visual, [], "erotic", 1);
    expect(negativePrompt).toContain("impregnation");
    expect(negativePrompt).toContain("mosaic_censoring");
    expect(negativePrompt).toContain("camera");
  });

  it("LoRA 持ちキャラは trigger が anchor を置換し、negative はピン留め短文になる", () => {
    const loraVisual = {
      ...visual,
      loraModel: "aiadultapp:testlora@1",
      loraWeight: 0.85,
      loraTriggerPrompt: "testlora, 1girl",
    };
    const { prompt, negativePrompt, loraActive } = buildImagePrompt(loraVisual, [], "climax", 1);
    expect(loraActive).toBe(true);
    expect(prompt).toMatch(/^testlora, 1girl/);
    expect(prompt).not.toContain("silver hair:1.6");
    expect(negativePrompt).toContain("huge breasts");
    expect(negativePrompt).not.toContain("cum_on_face");
  });

  it("セーフモードのLoRA経路も negative に nsfw 抑制を残す", () => {
    const loraVisual = {
      visualPrompt: null,
      imageMeta: null,
      loraModel: "aiadultapp:testlora@1",
      loraWeight: 0.85,
      loraTriggerPrompt: "testlora, 1girl",
    };
    const { negativePrompt, loraActive } = buildImagePrompt(
      loraVisual,
      [],
      "climax",
      1,
      undefined,
      { safeMode: true },
    );
    expect(loraActive).toBe(true);
    expect(negativePrompt).toContain("nsfw");
  });

  it("loraWeight 0 は無効扱いで通常経路へ倒す", () => {
    const disabled = buildImagePrompt(
      { ...visual, loraModel: "x@1", loraWeight: 0, loraTriggerPrompt: "t" },
      [],
      "erotic",
      1,
    );
    expect(disabled.loraActive).toBe(false);
    expect(disabled.prompt).toContain("(silver hair:1.6)");
  });

  it("身元ソースが全経路空なら prompt 空で 422 ゲートへ渡す", () => {
    const { prompt } = buildImagePrompt(
      {
        visualPrompt: null,
        imageMeta: null,
        loraModel: null,
        loraWeight: null,
        loraTriggerPrompt: null,
      },
      [],
      "conversation",
      1,
    );
    expect(prompt).toBe("");
  });
});

describe("buildImagePrompt の 18 歳未満の確認", () => {
  const visual = {
    visualPrompt: null,
    imageMeta: { appearance: "adult woman, 25 years old, silver hair", artStyle: "anime" },
    loraModel: null,
    loraWeight: null,
    loraTriggerPrompt: null,
  };

  it("成人のキャラは通り、除外語は負の語の先頭にだけ入る", () => {
    const built = buildImagePrompt(visual, [], "conversation", 1);
    expect(built.negativePrompt).toMatch(/^child, underage/);
    expect(built.prompt).not.toContain("underage");
    expect(() => assertAdultOnly([built.prompt])).not.toThrow();
    // 除外語そのものは判定に掛かる。だから負の欄は見ない
    expect(() => assertAdultOnly([built.negativePrompt])).toThrow();
  });

  it("LoRA の経路でも除外語が先頭に入る", () => {
    const built = buildImagePrompt(
      { ...visual, loraModel: "model", loraWeight: 0.8, loraTriggerPrompt: "trigger" },
      [],
      "climax",
      1,
    );
    expect(built.negativePrompt).toMatch(/^child, underage/);
  });

  it("キャラの絵の設定か場面が違反なら組み立てない", () => {
    expect(() =>
      buildImagePrompt(
        { ...visual, imageMeta: { appearance: "15 years old", artStyle: "anime" } },
        [],
        "conversation",
        1,
      ),
    ).toThrow(MinorContentError);
    expect(() =>
      buildImagePrompt(visual, [{ role: "assistant", content: "17歳の子" }], "conversation", 1),
    ).toThrow(MinorContentError);
  });

  it("指示文に出ない絵の設定の欄でも違反なら組み立てない", () => {
    expect(() =>
      buildImagePrompt({ ...visual, loraTriggerPrompt: "17歳" }, [], "conversation", 1),
    ).toThrow(MinorContentError);
  });

  it("成人向けの全ての段階と場面の語で誤って止まらない", () => {
    for (const phase of ["conversation", "intimate", "erotic", "climax", "afterglow"] as const) {
      for (let turn = 0; turn < 12; turn += 1) {
        expect(() =>
          buildImagePrompt(
            visual,
            [{ role: "assistant", content: "nude, kiss, window light" }],
            phase,
            turn,
          ),
        ).not.toThrow();
      }
    }
  });
});
