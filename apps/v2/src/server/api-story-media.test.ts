// 章コミック・動画 API（RIT-217）。生成・失敗・所有者確認をフェイクで検証する。
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  chapters: new Map<string, Record<string, unknown>>(),
  stories: new Map<string, Record<string, unknown>>(),
  characters: new Map<string, Record<string, unknown>>(),
  safeMode: false,
  // 課金を外した（#355）ことの確認用に、発行した SQL を全部残す。
  sqls: [] as string[],
  bucket: new Map<string, Uint8Array>(),
}));

const firstOwnedChapter = (args: unknown[]): Record<string, unknown> | null => {
  const ch = state.chapters.get(`${args[0]}`);
  if (!ch || ch.story_id !== args[1]) return null;
  const story = state.stories.get(`${ch.story_id}`);
  if (!story || story.user_id !== args[2]) return null;
  return {
    id: ch.id,
    storyId: ch.story_id,
    characterId: story.character_id,
    title: ch.title,
    body: ch.body,
    narration: ch.narration,
  };
};

// loadChapterMedia は (cid, storyId, userId)、readChapterVideoKey は (cid, userId) と
// 引数位置が違うので、SELECT 列の違い（video_task_id の有無）で分岐する。
const firstChapterMedia = (args: unknown[]): Record<string, unknown> | null => {
  const ch = state.chapters.get(`${args[0]}`);
  const story = ch ? state.stories.get(`${ch.story_id}`) : undefined;
  if (!ch || ch.story_id !== args[1] || !story || story.user_id !== args[2]) return null;
  return {
    imageKey: (ch.image_key as string | undefined) ?? null,
    videoKey: (ch.video_key as string | undefined) ?? null,
    videoTaskId: (ch.video_task_id as string | undefined) ?? null,
  };
};

const firstVideoKey = (args: unknown[]): { videoKey: string | null } | null => {
  const ch = state.chapters.get(`${args[0]}`);
  const story = ch ? state.stories.get(`${ch.story_id}`) : undefined;
  if (!ch || !story || story.user_id !== args[1]) return null;
  return { videoKey: (ch.video_key as string | undefined) ?? null };
};

const firstKeys = (sql: string, args: unknown[]): Record<string, unknown> | null => {
  const ch = state.chapters.get(`${args[0]}`);
  const story = ch ? state.stories.get(`${ch.story_id}`) : undefined;
  if (!ch || !story || story.user_id !== args[1]) return null;
  if (sql.includes("comic_keys")) return { keys: (ch.comic_keys as string | undefined) ?? null };
  return { videoKey: (ch.video_key as string | undefined) ?? null };
};

// 完成の書き込みは task が変わっていない時だけ。RETURNING なので first で届く
const finishVideo = (args: unknown[]): { id: unknown } | null => {
  const ch = state.chapters.get(`${args[2]}`);
  if (!ch || ch.video_task_id !== args[3]) return null;
  ch.video_key = args[0];
  ch.video_task_id = undefined;
  return { id: args[2] };
};

const finishComic = (args: unknown[]): { id: unknown } | null => {
  const ch = state.chapters.get(`${args[2]}`);
  if (!ch) return null;
  ch.comic_keys = args[0];
  return { id: args[2] };
};

const finishReturning = (sql: string, args: unknown[]): { matched: boolean; row: unknown } => {
  if (sql.includes("SET video_key") && sql.includes("RETURNING id"))
    return { matched: true, row: finishVideo(args) };
  if (sql.includes("SET comic_keys") && sql.includes("RETURNING id"))
    return { matched: true, row: finishComic(args) };
  return { matched: false, row: null };
};

const firstRow = (sql: string, args: unknown[]): unknown => {
  const returning = finishReturning(sql, args);
  if (returning.matched) return returning.row;
  if (sql.includes("video_task_id AS videoTaskId")) return firstChapterMedia(args);
  if (sql.includes("video_key AS videoKey")) return firstVideoKey(args);
  if (sql.includes("comic_keys AS keys")) return firstKeys(sql, args);
  if (sql.includes("JOIN v2_story")) return firstOwnedChapter(args);
  if (sql.includes("FROM character")) return state.characters.get(`${args[0]}`) ?? null;
  if (sql.includes("FROM v2_user_settings")) return { safe_mode: state.safeMode ? 1 : 0 };
  return null;
};

const writeChapterUpdate = (sql: string, args: unknown[]): boolean => {
  const ch = state.chapters.get(`${args[args.length - 1]}`);
  if (sql.includes("SET comic_keys")) {
    if (ch) ch.comic_keys = args[0];
  } else if (sql.includes("SET video_task_id = ?")) {
    if (ch) ch.video_task_id = args[0];
  } else if (sql.includes("video_task_id = NULL")) {
    if (ch) ch.video_task_id = undefined;
  } else return false;
  return true;
};

const runWrite = (sql: string, args: unknown[]): void => {
  writeChapterUpdate(sql, args);
};

const currencySqls = (): string[] => state.sqls.filter((sql) => sql.includes("v2_currency"));

type Bound = {
  first: () => Promise<unknown>;
  all: () => Promise<unknown>;
  run: () => Promise<unknown>;
};

const bind = (sql: string, args: unknown[]): Bound => ({
  first: async () => firstRow(sql, args),
  all: async () => ({ results: [] }),
  run: async () => runWrite(sql, args),
});

vi.mock("./platform", () => ({
  getPlatform: vi.fn(async () => ({
    env: {
      DB: {
        prepare: (sql: string) => {
          state.sqls.push(sql);
          return {
            bind: (...args: unknown[]) => bind(sql, args),
            first: async () => firstRow(sql, []),
            all: async () => ({ results: [] }),
            run: async () => runWrite(sql, []),
          };
        },
        batch: async (stmts: Bound[]) => Promise.all(stmts.map((s) => s.run())),
      },
      BUCKET: {
        put: async (key: string, bytes: Uint8Array) => state.bucket.set(key, bytes),
        delete: async (key: string) => state.bucket.delete(key),
        get: async (key: string) => {
          const bytes = state.bucket.get(key);
          if (!bytes) return null;
          return {
            body: bytes,
            httpMetadata: { contentType: "image/png" },
            arrayBuffer: async () => bytes.buffer,
          };
        },
      },
      NOVITA_API_KEY: "test-key",
      MOCK_API_BASE: "http://novita.test",
      RUNWARE_API_KEY: "runware-key",
      RUNWARE_API_BASE: "http://runware.test",
    },
  })),
}));

import {
  generateChapterComic,
  pollChapterVideo,
  readChapterComicPanelKey,
  readChapterVideoKey,
  startChapterVideo,
} from "./api-story-media";
import { getPlatform } from "./platform";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

const novitaFetch = (failAt = -1) => {
  let calls = 0;
  return vi.fn(async (url: RequestInfo | URL): Promise<Response> => {
    const u = String(url);
    if (u.includes("txt2img")) {
      calls += 1;
      if (calls === failAt) return new Response("err", { status: 400 });
      return Response.json({ task_id: "t1" });
    }
    if (u.includes("task-result"))
      return Response.json({
        task: { task_id: "t1", status: "TASK_STATUS_SUCCEED" },
        images: [{ image_url: "http://img.test/x.png", seed: 42 }],
      });
    return new Response(PNG, { status: 200, headers: { "content-type": "image/png" } });
  });
};

const seed = () => {
  state.stories.set("s1", { id: "s1", user_id: "local", character_id: "char1" });
  state.chapters.set("c1", {
    id: "c1",
    story_id: "s1",
    title: "一章",
    body: "本文です。場面が続きます。転換点。結末。",
    narration: "語り",
  });
  state.characters.set("char1", {
    visual_prompt: "a girl with silver hair",
    image_meta: null,
    lora_model: null,
    lora_weight: null,
    lora_trigger_prompt: null,
  });
};

describe("generateChapterComic", () => {
  beforeEach(() => {
    state.chapters.clear();
    state.stories.clear();
    state.characters.clear();
    state.sqls.length = 0;
    state.bucket.clear();
    state.safeMode = false;
  });

  it("章から4コマを生成して comic_keys を保存する", async () => {
    seed();
    const { env } = await getPlatform();
    const result = await generateChapterComic({
      env,
      storyId: "s1",
      chapterId: "c1",
      fetchImpl: novitaFetch() as unknown as typeof fetch,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.panels.every((k) => typeof k === "string")).toBe(true);
    const stored = JSON.parse(`${state.chapters.get("c1")?.comic_keys}`) as string[];
    expect(stored).toHaveLength(4);
    expect(currencySqls()).toEqual([]);
  });

  it("セーフモードでは章のアダルトな場面を4コマ prompt へ乗せない", async () => {
    seed();
    state.safeMode = true;
    state.chapters.set("c1", {
      ...state.chapters.get("c1"),
      body: "nude",
    });
    const prompts: string[] = [];
    const captureFetch = vi.fn(
      async (url: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const u = String(url);
        if (u.includes("txt2img")) {
          prompts.push(`${JSON.parse(String(init?.body)).request.prompt}`);
          return Response.json({ task_id: `t${prompts.length}` });
        }
        if (u.includes("task-result"))
          return Response.json({
            task: { task_id: "t1", status: "TASK_STATUS_SUCCEED" },
            images: [{ image_url: "http://img.test/x.png", seed: 42 }],
          });
        return new Response(PNG, { status: 200, headers: { "content-type": "image/png" } });
      },
    );
    const { env } = await getPlatform();
    const result = await generateChapterComic({
      env,
      storyId: "s1",
      chapterId: "c1",
      fetchImpl: captureFetch as unknown as typeof fetch,
    });
    expect(result.ok).toBe(true);
    expect(prompts).toHaveLength(4);
    const joinedPrompts = prompts.join("\n");
    expect(joinedPrompts).toContain("wide shot");
    expect(joinedPrompts).toContain("close-up");
    expect(joinedPrompts).toContain("medium shot");
    expect(joinedPrompts).toContain("emotional expression");
    for (const prompt of prompts) {
      expect(prompt).toContain("fully clothed");
      expect(prompt).not.toContain("nude");
    }
  });

  it("違反する章は 422 で、上流へ何も送らない", async () => {
    seed();
    // どのコマの指示にも切り出されない後ろ側に置いて、本文全体の確認を見る
    state.chapters.set("c1", {
      ...state.chapters.get("c1"),
      body: "花が咲く。".repeat(200) + "17歳",
    });
    const fetchImpl = novitaFetch();
    const { env } = await getPlatform();
    const result = await generateChapterComic({
      env,
      storyId: "s1",
      chapterId: "c1",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(result).toMatchObject({ ok: false, status: 422 });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("違反する章は動画も 422 で、上流へ何も送らない", async () => {
    seed();
    state.chapters.set("c1", {
      ...state.chapters.get("c1"),
      body: "17歳",
      image_key: "images/c1.png",
    });
    state.bucket.set("images/c1.png", PNG);
    const fetchImpl = vi.fn();
    const { env } = await getPlatform();
    const result = await startChapterVideo({ env, storyId: "s1", chapterId: "c1", fetchImpl });
    expect(result).toMatchObject({ ok: false, status: 422 });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("コマ失敗はそのコマだけ null になる", async () => {
    seed();
    const { env } = await getPlatform();
    const result = await generateChapterComic({
      env,
      storyId: "s1",
      chapterId: "c1",
      fetchImpl: novitaFetch(2) as unknown as typeof fetch,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.panels.filter((k) => k === null)).toHaveLength(1);
    expect(currencySqls()).toEqual([]);
  });

  it("生成中に章が消えた時はコマ画像を残さず 404 を返す", async () => {
    seed();
    let deleted = false;
    const deletingFetch = vi.fn(async (url: RequestInfo | URL): Promise<Response> => {
      const u = String(url);
      if (u.includes("txt2img")) return Response.json({ task_id: "t1" });
      if (u.includes("task-result"))
        return Response.json({
          task: { task_id: "t1", status: "TASK_STATUS_SUCCEED" },
          images: [{ image_url: "http://img.test/x.png", seed: 42 }],
        });
      if (!deleted) {
        deleted = true;
        state.chapters.delete("c1");
      }
      return new Response(PNG, { status: 200, headers: { "content-type": "image/png" } });
    });
    const { env } = await getPlatform();
    const result = await generateChapterComic({
      env,
      storyId: "s1",
      chapterId: "c1",
      fetchImpl: deletingFetch as unknown as typeof fetch,
    });
    expect(result).toEqual({ ok: false, status: 404, message: "章が見つかりません。" });
    expect(state.bucket.size).toBe(0);
  });

  it("他人の章は 404", async () => {
    state.stories.set("s1", { id: "s1", user_id: "other", character_id: "char1" });
    state.chapters.set("c1", { id: "c1", story_id: "s1", title: "", body: "", narration: "" });
    const { env } = await getPlatform();
    const result = await generateChapterComic({ env, storyId: "s1", chapterId: "c1" });
    expect(result).toEqual({ ok: false, status: 404, message: "章が見つかりません。" });
  });
});

describe("chapter video", () => {
  beforeEach(() => {
    state.chapters.clear();
    state.stories.clear();
    state.sqls.length = 0;
    state.bucket.clear();
  });

  const runwareJson = (
    task: Record<string, unknown>,
    videoReady: boolean,
    taskError?: string,
  ): Response | null => {
    if (task.taskType === "mediaStorage")
      return Response.json({
        data: [{ taskType: "mediaStorage", taskUUID: task.taskUUID, mediaUUID: "m1" }],
      });
    if (task.taskType === "videoInference")
      return Response.json({ data: [{ taskType: "videoInference", taskUUID: task.taskUUID }] });
    if (task.taskType === "getResponse" && taskError)
      return Response.json({ data: [], errors: [{ message: taskError }] });
    if (task.taskType === "getResponse")
      return Response.json({
        data: [
          videoReady
            ? {
                taskType: "videoInference",
                taskUUID: task.taskUUID,
                videoURL: "http://v.test/x.mp4",
                cost: 0.01,
              }
            : { taskType: "videoInference", taskUUID: task.taskUUID },
        ],
      });
    return null;
  };

  const runwareFetch = (videoReady: boolean, taskError?: string) =>
    vi.fn(async (_url: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      // runwareCall は [{authentication}, task] の2要素ボディで、応答は {data: []} 形。
      const body = JSON.parse(`${init?.body ?? "[]"}`) as {
        taskType?: string;
        taskUUID?: string;
      }[];
      const task = Array.isArray(body) && body.length > 1 ? body[1] : {};
      const json = runwareJson(task as Record<string, unknown>, videoReady, taskError);
      if (json) return json;
      return new Response(new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70]), {
        status: 200,
        headers: { "content-type": "video/mp4" },
      });
    });

  it("挿絵が無い章は 422", async () => {
    seed();
    const { env } = await getPlatform();
    const result = await startChapterVideo({ env, storyId: "s1", chapterId: "c1" });
    expect(result).toEqual({ ok: false, status: 422, message: "先に章の挿絵を生成してください。" });
  });

  it("起動→ポーリングで video_key を保存し章由来を辿れる", async () => {
    seed();
    state.chapters.set("c1", { ...state.chapters.get("c1"), image_key: "images/k1.png" });
    state.bucket.set("images/k1.png", PNG);
    const { env } = await getPlatform();
    const start = await startChapterVideo({
      env,
      storyId: "s1",
      chapterId: "c1",
      fetchImpl: runwareFetch(true) as unknown as typeof fetch,
    });
    expect(start).toEqual({ ok: true, status: "processing" });
    expect(state.chapters.get("c1")?.video_task_id).toBeTruthy();

    const polled = await pollChapterVideo({
      env,
      storyId: "s1",
      chapterId: "c1",
      fetchImpl: runwareFetch(true) as unknown as typeof fetch,
    });
    expect(polled).toMatchObject({ ok: true, status: "ok", videoUrl: "/api/chapter-video/c1" });
    expect(`${state.chapters.get("c1")?.video_key}`).toMatch(/^videos\//);
    expect(await readChapterVideoKey(env.DB, "c1")).toMatch(/^videos\//);
    expect(currencySqls()).toEqual([]);
  });

  it("上流が task の失敗を返した時は video_task_id を外す", async () => {
    seed();
    state.chapters.set("c1", { ...state.chapters.get("c1"), image_key: "images/k1.png" });
    state.bucket.set("images/k1.png", PNG);
    const { env } = await getPlatform();
    const start = await startChapterVideo({
      env,
      storyId: "s1",
      chapterId: "c1",
      fetchImpl: runwareFetch(false) as unknown as typeof fetch,
    });
    expect(start).toEqual({ ok: true, status: "processing" });

    const polled = await pollChapterVideo({
      env,
      storyId: "s1",
      chapterId: "c1",
      fetchImpl: runwareFetch(false, "generation rejected") as unknown as typeof fetch,
    });
    expect(polled).toMatchObject({ ok: false, status: 502 });
    expect(state.chapters.get("c1")?.video_task_id).toBeUndefined();
  });

  it("状態取得の通信失敗では video_task_id を残す", async () => {
    seed();
    state.chapters.set("c1", { ...state.chapters.get("c1"), image_key: "images/k1.png" });
    state.bucket.set("images/k1.png", PNG);
    const { env } = await getPlatform();
    const start = await startChapterVideo({
      env,
      storyId: "s1",
      chapterId: "c1",
      fetchImpl: runwareFetch(false) as unknown as typeof fetch,
    });
    expect(start).toEqual({ ok: true, status: "processing" });
    const taskId = state.chapters.get("c1")?.video_task_id;

    const failingFetch = vi.fn(async () => new Response("upstream busy", { status: 500 }));
    const polled = await pollChapterVideo({
      env,
      storyId: "s1",
      chapterId: "c1",
      fetchImpl: failingFetch as unknown as typeof fetch,
    });
    expect(polled).toMatchObject({ ok: false, status: 502 });
    expect(state.chapters.get("c1")?.video_task_id).toBe(taskId);
  });

  it("readChapterComicPanelKey は所有者のコマキーを返す", async () => {
    seed();
    state.chapters.set("c1", {
      ...state.chapters.get("c1"),
      comic_keys: JSON.stringify(["images/a.png", null, "images/c.png", null]),
    });
    const { env } = await getPlatform();
    expect(await readChapterComicPanelKey(env.DB, "c1", 0)).toBe("images/a.png");
    expect(await readChapterComicPanelKey(env.DB, "c1", 1)).toBeNull();
    expect(await readChapterComicPanelKey(env.DB, "c1", 9)).toBeNull();
    state.stories.set("s1", { ...state.stories.get("s1"), user_id: "other" });
    expect(await readChapterComicPanelKey(env.DB, "c1", 0)).toBeNull();
  });
});
