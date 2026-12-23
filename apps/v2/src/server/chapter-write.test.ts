// #326: 章の上限・削除・生成の取り止めを実 D1 で見る。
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

import { generateChapterIllustration } from "./api-story-illustration";
import {
  generateChapterComic,
  handleChapterVideoDelete,
  pollChapterVideo,
} from "./api-story-media";
import { handleChapterDelete, handleChapterPut } from "./api-stories";
import { handleChapterJobStop } from "./chapter-stop";

const state = vi.hoisted(() => ({ env: {} as Record<string, unknown> }));
vi.mock("./platform", () => ({ getPlatform: async () => ({ env: state.env }) }));

let local: LocalD1;
let persistRoot: string;
const objects = new Set<string>();
let bucketFails = false;

const put = (body: unknown) =>
  new Request("http://test.invalid/api", { method: "PUT", body: JSON.stringify(body) });

const column = async (name: string, id = "c1") =>
  (await local.d1
    .prepare(`SELECT ${name} AS v FROM v2_chapter WHERE id = ?`)
    .bind(id)
    .first<{ v: string | null }>()) ?? null;

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

// init は before を通してから返す。描いている最中の「止める」をここで起こす
const novita = (options: { before?: () => Promise<unknown>; fail?: boolean } = {}) =>
  (async (url: RequestInfo | URL) => {
    const target = String(url);
    if (target.includes("txt2img")) {
      await options.before?.();
      return options.fail ? new Response("err", { status: 400 }) : Response.json({ task_id: "t1" });
    }
    if (target.includes("task-result"))
      return Response.json({
        task: { task_id: "t1", status: "TASK_STATUS_SUCCEED" },
        images: [{ image_url: "http://img.invalid/x.png", seed: 1 }],
      });
    return new Response(PNG, { headers: { "content-type": "image/png" } });
  }) as typeof fetch;

const runware = (before?: () => Promise<unknown>) =>
  (async (_url: RequestInfo | URL, init?: RequestInit) => {
    if (!init?.body) return new Response(PNG, { headers: { "content-type": "video/mp4" } });
    const [, task] = JSON.parse(String(init.body)) as { taskUUID: string }[];
    await before?.();
    return Response.json({
      data: [
        { taskType: "videoInference", taskUUID: task.taskUUID, videoURL: "http://v.invalid/x.mp4" },
      ],
    });
  }) as typeof fetch;

beforeAll(async () => {
  persistRoot = await mkdtemp(join(tmpdir(), "chapter-write-test-"));
  local = await openLocalD1({ persistRoot });
}, FRESH_LOCAL_D1_TIMEOUT_MS);

afterAll(async () => {
  await local.dispose();
  await rm(persistRoot, { recursive: true, force: true });
});

beforeEach(async () => {
  objects.clear();
  bucketFails = false;
  state.env = {
    DB: local.d1,
    BUCKET: {
      put: async (key: string) => void objects.add(key),
      get: async (key: string) => (objects.has(key) ? {} : null),
      delete: async (key: string) => {
        if (bucketFails) throw new Error("r2");
        objects.delete(key);
      },
    },
    NOVITA_API_KEY: "test-key",
    MOCK_API_BASE: "http://novita.invalid",
    RUNWARE_API_KEY: "test-key",
    RUNWARE_API_BASE: "http://runware.invalid",
  };
  await local.d1.batch(
    [
      "DELETE FROM v2_chapter",
      "DELETE FROM v2_story",
      "DELETE FROM character WHERE id = 'ch326'",
      "INSERT OR IGNORE INTO user (id, email, created_at) VALUES ('local', 'local@example.invalid', 1)",
      "INSERT INTO character (id, user_id, name, system_prompt, greeting, tags, visual_prompt, created_at) VALUES ('ch326', 'local', '案内役', 'sp', 'g', '[]', 'a person with short black hair', 1)",
      "INSERT INTO v2_story (id, user_id, character_id, title, worldview, created_at, updated_at) VALUES ('s1', 'local', 'ch326', '朝の話', '', 1, 1)",
      "INSERT INTO v2_story (id, user_id, character_id, title, worldview, created_at, updated_at) VALUES ('s2', 'someone', 'ch326', '別の人', '', 1, 1)",
      "INSERT INTO v2_chapter (id, story_id, ord, body, image_key, comic_keys, video_key, created_at, updated_at) VALUES ('c1', 's1', 0, '朝の公園を歩く。', 'images/a.png', '[\"images/b.png\",null]', 'videos/c.mp4', 1, 1)",
      "INSERT INTO v2_chapter (id, story_id, ord, image_key, created_at, updated_at) VALUES ('other', 's2', 0, 'images/o.png', 1, 1)",
    ].map((sql) => local.d1.prepare(sql)),
  );
  for (const key of ["images/a.png", "images/b.png", "videos/c.mp4", "images/o.png"])
    objects.add(key);
});

describe("章の上限", () => {
  it.each([
    ["title", 100],
    ["body", 10_000],
    ["narration", 500],
  ])("%s は %i 文字まで", async (field, max) => {
    const ok = await handleChapterPut("s1", "c1", put({ [field]: "あ".repeat(max) }));
    const over = await handleChapterPut("s1", "c1", put({ [field]: "あ".repeat(max + 1) }));
    expect([ok.status, over.status]).toEqual([200, 400]);
  });
});

describe("章の削除", () => {
  it("挿絵・4コマ・クリップの実体も消す", async () => {
    expect((await handleChapterDelete("s1", "c1")).status).toBe(200);
    expect([...objects]).toEqual(["images/o.png"]);
  });

  it("実体を消せない時は章を残して失敗を返す", async () => {
    bucketFails = true;
    expect((await handleChapterDelete("s1", "c1")).status).toBe(500);
    expect(await column("image_key")).toEqual({ v: "images/a.png" });
  });

  it("他の人の章は消さない", async () => {
    expect((await handleChapterDelete("s2", "other")).status).toBe(404);
    expect(objects.has("images/o.png")).toBe(true);
  });
});

const target = (job: string, fetchImpl: typeof fetch) => ({
  env: state.env as Parameters<typeof generateChapterIllustration>[0]["env"] &
    Parameters<typeof generateChapterComic>[0]["env"],
  storyId: "s1",
  chapterId: "c1",
  job,
  fetchImpl,
});
const draw = (job: string, fetchImpl: typeof fetch) =>
  generateChapterIllustration(target(job, fetchImpl));
const drawComic = (job: string, fetchImpl: typeof fetch) =>
  generateChapterComic(target(job, fetchImpl));

const JOB = "00000000-0000-4000-8000-000000000001";
const stop = () => handleChapterJobStop("s1", "c1", JOB);

describe("描くのを止める", () => {
  it("挿絵は、止めたあとに描き上がっても前の絵を残し、新しい実体を捨てる", async () => {
    const result = await draw(JOB, novita({ before: stop }));
    expect(result.ok).toBe(false);
    expect(await column("image_key")).toEqual({ v: "images/a.png" });
    expect([...objects].sort()).toEqual([
      "images/a.png",
      "images/b.png",
      "images/o.png",
      "videos/c.mp4",
    ]);
  });

  it("4コマも、止めたあとは前のコマを残す", async () => {
    const result = await drawComic(JOB, novita({ before: stop }));
    expect(result.ok).toBe(false);
    expect(await column("comic_keys")).toEqual({ v: '["images/b.png",null]' });
    expect(objects.size).toBe(4);
  });

  it("他の人の章は止められない", async () => {
    expect((await handleChapterJobStop("s2", "other", JOB)).status).toBe(404);
  });

  it("4コマが 1 つも描けない時は、前のコマを残して失敗を返す", async () => {
    const result = await drawComic(JOB, novita({ fail: true }));
    expect(result).toMatchObject({ ok: false, status: 502 });
    expect(await column("comic_keys")).toEqual({ v: '["images/b.png",null]' });
  });
});

describe("クリップ", () => {
  const task = () =>
    local.d1.prepare("UPDATE v2_chapter SET video_task_id = 'task-1' WHERE id = 'c1'").run();
  const poll = (fetchImpl: typeof fetch) =>
    pollChapterVideo({
      env: state.env as Parameters<typeof pollChapterVideo>[0]["env"],
      storyId: "s1",
      chapterId: "c1",
      fetchImpl,
    });

  it("つくり直している間は、前のクリップを完成扱いにせず新しい物を受け取る", async () => {
    await task();
    expect(await poll(runware())).toMatchObject({ ok: true, status: "ok" });
    expect((await column("video_key"))?.v).not.toBe("videos/c.mp4");
    expect(await column("video_task_id")).toEqual({ v: null });
  });

  it("止めると task を外し、返りが後から来ても前のクリップのまま", async () => {
    await task();
    await poll(runware(() => handleChapterVideoDelete("s1", "c1")));
    expect(await column("video_task_id")).toEqual({ v: null });
    expect(await column("video_key")).toEqual({ v: "videos/c.mp4" });
    expect(objects.size).toBe(4);
  });
});
