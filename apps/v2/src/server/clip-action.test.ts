// #328: クリップの中止・削除・閉じる・つくり直しと、止めた後に届いた出来上がりの扱い。
// 上流と R2 は身代わりで、本物の生成は呼ばない。
// @vitest-environment node
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  FRESH_LOCAL_D1_TIMEOUT_MS,
  openLocalD1,
  type LocalD1,
} from "../../../../packages/db/src/test/local-d1";
import { characterTable } from "../../../../src/schema/character";

import { listClipRows } from "./api-clips";
import { cancelClip, deleteClip, dismissClip, retryClip } from "./clip-action";
import { pollClipGeneration } from "./clip-generation";
import { MOTION_HINT } from "./video-generation";

const VIDEO_URL = "https://example.test/x.mp4";

let local: LocalD1;
let persistRoot: string;
let charId: string;

const stored = new Set<string>();
const bucket = {
  put: vi.fn(async (key: string) => void stored.add(key)),
  delete: vi.fn(async (key: string) => void stored.delete(key)),
  get: vi.fn(async () => ({
    arrayBuffer: async () => new ArrayBuffer(8),
    httpMetadata: { contentType: "image/png" },
  })),
};
const env = () => ({
  DB: local.d1,
  BUCKET: bucket as unknown as R2Bucket,
  RUNWARE_API_KEY: "test-key",
});

type Task = { taskType: string; taskUUID?: string };

// 出来上がりを返す上流。onDownload は動画を取り込んでいる最中に割り込む
const upstream = (onDownload?: () => Promise<unknown>) =>
  vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) === VIDEO_URL) {
      await onDownload?.();
      return new Response(new Uint8Array([0, 1, 2]));
    }
    const task = (JSON.parse(String(init?.body)) as Task[])[1];
    const item = { taskType: task.taskType, taskUUID: task.taskUUID };
    if (task.taskType === "mediaStorage") {
      return Response.json({ data: [{ ...item, mediaUUID: "media-1" }] });
    }
    if (task.taskType === "getResponse") {
      return Response.json({
        data: [{ ...item, taskType: "videoInference", videoURL: VIDEO_URL }],
      });
    }
    return Response.json({ data: [] });
  });

const insert = async (
  id: string,
  extra: Partial<{
    userId: string;
    status: string;
    videoKey: string;
    source: string;
    instruction: string | null;
    prompt: string;
  }> = {},
) => {
  await local.d1
    .prepare(
      "INSERT INTO v2_clip (id, user_id, character_id, source_generation_id, task_id, model, " +
        "prompt, instruction, status, video_key, created_at) VALUES (?,?,?,?,?,'m',?,?,?,?,1)",
    )
    .bind(
      id,
      extra.userId ?? "local",
      charId,
      extra.source ?? "act-src",
      `task-${id}`,
      extra.prompt ?? "p",
      extra.instruction === undefined ? "手を振る" : extra.instruction,
      extra.status ?? "processing",
      extra.videoKey ?? null,
    )
    .run();
};

const rowOf = (id: string) =>
  local.d1
    .prepare("SELECT status, video_key, canceled_at, dismissed_at FROM v2_clip WHERE id = ?")
    .bind(id)
    .first<{
      status: string;
      video_key: string | null;
      canceled_at: number | null;
      dismissed_at: number | null;
    }>();

beforeAll(async () => {
  persistRoot = await mkdtemp(join(tmpdir(), "clip-action-test-"));
  local = await openLocalD1({ persistRoot });
  const chars = await local.db.select({ id: characterTable.id }).from(characterTable).limit(1);
  charId = chars[0].id;
  await local.d1
    .prepare(
      "INSERT INTO v2_conversation (id, user_id, character_id, title, thread_id, prompt_version, " +
        "created_at, updated_at) VALUES ('act-conv','local',?,'','act-conv','test',1,1)",
    )
    .bind(charId)
    .run();
  await local.d1
    .prepare(
      "INSERT INTO v2_image_generation (id, conversation_id, character_id, message_id, task_id, " +
        "model, prompt, status, image_key, created_at) " +
        "VALUES ('act-src','act-conv',?,'act-msg','t','m','blue sky','ok','images/a.png',1)",
    )
    .bind(charId)
    .run();
}, FRESH_LOCAL_D1_TIMEOUT_MS);

beforeEach(async () => {
  stored.clear();
  await local.d1.prepare("DELETE FROM v2_clip").run();
});

afterAll(async () => {
  await local.dispose();
  await rm(persistRoot, { recursive: true, force: true });
});

describe("クリップの中止", () => {
  it("止めた行は一覧に出ず、後で問い合わせても上流を呼ばず何も増えない", async () => {
    await insert("c1");
    expect(await cancelClip(local.d1, "local", "c1")).toEqual({ status: "canceled" });
    const fetchImpl = upstream();
    const polled = await pollClipGeneration({
      env: env(),
      userId: "local",
      clipId: "c1",
      fetchImpl,
    });
    expect(polled.status).toBe("canceled");
    // 読み直しても戻らないのは、行に中止の時刻が残るから
    expect((await rowOf("c1"))?.canceled_at).toEqual(expect.any(Number));
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(stored.size).toBe(0);
    expect(await listClipRows(local.d1, "local")).toEqual([]);
  });

  it("出来上がりを取り込んでいる最中に止めたら、動画を残さない", async () => {
    await insert("c2");
    const polled = await pollClipGeneration({
      env: env(),
      userId: "local",
      clipId: "c2",
      fetchImpl: upstream(() => cancelClip(local.d1, "local", "c2")),
    });
    expect(polled.status).toBe("canceled");
    expect(bucket.put).toHaveBeenCalled();
    expect(stored.size).toBe(0);
    expect(await rowOf("c2")).toMatchObject({ status: "processing", video_key: null });
  });

  it("2 つの画面が同時に取り込んでも、動画は 1 本だけ残る", async () => {
    await insert("c3");
    const poll = () =>
      pollClipGeneration({ env: env(), userId: "local", clipId: "c3", fetchImpl: upstream() });
    const results = await Promise.all([poll(), poll()]);
    expect(results.map((item) => item.status)).toEqual(["ok", "ok"]);
    expect([...stored]).toEqual([(await rowOf("c3"))?.video_key]);
  });

  it("先に出来上がっていた行は止まらず、ok を返す", async () => {
    await insert("c4", { status: "ok", videoKey: "videos/c4.mp4" });
    expect(await cancelClip(local.d1, "local", "c4")).toEqual({ status: "ok" });
    expect((await rowOf("c4"))?.canceled_at).toBeNull();
  });
});

describe("クリップの削除と知らせ", () => {
  it("削除は行と動画を消し、元の画像は残す", async () => {
    stored.add("videos/d1.mp4");
    await insert("d1", { status: "ok", videoKey: "videos/d1.mp4" });
    await deleteClip(env(), "local", "d1");
    expect(await rowOf("d1")).toBeNull();
    expect(stored.size).toBe(0);
    expect(bucket.delete).not.toHaveBeenCalledWith("images/a.png");
  });

  it("他人のクリップは止める・消す・閉じる・つくり直すのどれもできない", async () => {
    await insert("o1", { userId: "someone", status: "failed" });
    await insert("o2", { userId: "someone" });
    await expect(cancelClip(local.d1, "local", "o2")).rejects.toMatchObject({ status: 404 });
    await expect(deleteClip(env(), "local", "o1")).rejects.toMatchObject({ status: 404 });
    await expect(dismissClip(local.d1, "local", "o1")).rejects.toMatchObject({ status: 404 });
    await expect(
      retryClip({ env: env(), userId: "local", clipId: "o1", fetchImpl: upstream() }),
    ).rejects.toMatchObject({ status: 404 });
    expect((await rowOf("o2"))?.canceled_at).toBeNull();
    expect((await rowOf("o1"))?.dismissed_at).toBeNull();
  });

  it("閉じた失敗は一覧から消える。つくっている行は閉じられない", async () => {
    await insert("f1", { status: "failed" });
    await insert("f2");
    await dismissClip(local.d1, "local", "f1");
    expect((await listClipRows(local.d1, "local")).map((item) => item.id)).toEqual(["f2"]);
    await expect(dismissClip(local.d1, "local", "f2")).rejects.toMatchObject({ status: 404 });
  });
});

describe("クリップのつくり直し", () => {
  it("同じ画像と指定でつくり直し、二度目は 409", async () => {
    await insert("r1", { status: "failed" });
    const retry = () =>
      retryClip({ env: env(), userId: "local", clipId: "r1", fetchImpl: upstream() });
    const started = await retry();
    await expect(retry()).rejects.toMatchObject({ status: 409 });
    const rows = await listClipRows(local.d1, "local");
    expect(rows).toMatchObject([
      { id: started.clipId, status: "processing", instruction: "手を振る" },
    ]);
  });

  it("元の画像が消えていたら 404 で、知らせは残る", async () => {
    await insert("r2", { status: "failed", source: "gone" });
    await expect(
      retryClip({ env: env(), userId: "local", clipId: "r2", fetchImpl: upstream() }),
    ).rejects.toMatchObject({ status: 404 });
    expect((await rowOf("r2"))?.dismissed_at).toBeNull();
  });

  it("指定の列が無い頃の行は、足した英語の語を画面へ出さない", async () => {
    await insert("p1", { instruction: null, prompt: `blue sky, ${MOTION_HINT}` });
    await insert("p2", { instruction: null, prompt: `手を振る, ${MOTION_HINT}` });
    const rows = await listClipRows(local.d1, "local");
    expect(Object.fromEntries(rows.map((item) => [item.id, item.instruction]))).toEqual({
      p1: "",
      p2: "手を振る",
    });
    expect(rows[0].posterUrl).toBe("/api/media/act-msg");
  });
});

describe("出来上がりの取り込み", () => {
  it("workerd の fetch と同じく this を持たせずに呼ぶ", async () => {
    await insert("w1");
    const inner = upstream();
    // workerd は、別の物の this を持って呼ばれた fetch を Illegal invocation で落とす
    function strictFetch(this: unknown, input: RequestInfo | URL, init?: RequestInit) {
      if (this !== undefined && this !== globalThis) throw new TypeError("Illegal invocation");
      return inner(input, init);
    }
    const polled = await pollClipGeneration({
      env: env(),
      userId: "local",
      clipId: "w1",
      fetchImpl: strictFetch,
    });
    expect(polled.status).toBe("ok");
  });
});
