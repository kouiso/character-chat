// #325: ストーリーの削除・上限・並べ替え・削除された子の生成止めを実 D1 で見る。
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
import { generateChapterComic, startChapterVideo } from "./api-story-media";
import {
  handleChapterDelete,
  handleChapterReorder,
  handleStoriesPost,
  handleStoryDelete,
  handleStoryPut,
} from "./api-stories";

const state = vi.hoisted(() => ({ env: {} as Record<string, unknown> }));
vi.mock("./platform", () => ({ getPlatform: async () => ({ env: state.env }) }));

let local: LocalD1;
let persistRoot: string;
const removed: string[] = [];
let bucketFails = false;

const put = (body: unknown) =>
  new Request("http://test.invalid/api/stories/s", { method: "PUT", body: JSON.stringify(body) });

const count = async (sql: string) => (await local.d1.prepare(sql).first<{ n: number }>())?.n ?? 0;

beforeAll(async () => {
  persistRoot = await mkdtemp(join(tmpdir(), "story-write-test-"));
  local = await openLocalD1({ persistRoot });
}, FRESH_LOCAL_D1_TIMEOUT_MS);

afterAll(async () => {
  await local.dispose();
  await rm(persistRoot, { recursive: true, force: true });
});

beforeEach(async () => {
  removed.length = 0;
  bucketFails = false;
  state.env = {
    DB: local.d1,
    BUCKET: {
      delete: async (key: string) => {
        if (bucketFails) throw new Error("r2");
        removed.push(key);
      },
    },
  };
  await local.d1.batch(
    [
      "DELETE FROM v2_chapter",
      "DELETE FROM v2_story",
      "INSERT INTO v2_story (id, user_id, character_id, title, worldview, created_at, updated_at) VALUES ('s1', 'local', 'gone', '朝の話', '', 1, 1)",
      "INSERT INTO v2_story (id, user_id, character_id, title, worldview, created_at, updated_at) VALUES ('s2', 'someone', 'gone', '別の人', '', 1, 1)",
      "INSERT INTO v2_chapter (id, story_id, ord, image_key, comic_keys, video_key, created_at, updated_at) VALUES ('c1', 's1', 0, 'images/a.png', '[\"images/b.png\",null]', 'videos/c.mp4', 1, 1)",
      "INSERT INTO v2_foreshadow (id, story_id, hint, condition, reveal, ord, created_at, updated_at) VALUES ('f1', 's1', 'h', 'c', 'r', 0, 1, 1)",
    ].map((sql) => local.d1.prepare(sql)),
  );
});

describe("ストーリーの削除", () => {
  it("章の挿絵・4コマ・クリップの実体と、章・伏線も消す", async () => {
    expect((await handleStoryDelete("s1")).status).toBe(200);
    expect(removed.sort()).toEqual(["images/a.png", "images/b.png", "videos/c.mp4"]);
    expect(await count("SELECT COUNT(*) AS n FROM v2_chapter")).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM v2_foreshadow")).toBe(0);
  });

  it("実体を消せない時は、ストーリーを残して失敗を返す", async () => {
    bucketFails = true;
    expect((await handleStoryDelete("s1")).status).toBe(500);
    expect(await count("SELECT COUNT(*) AS n FROM v2_story WHERE id = 's1'")).toBe(1);
  });

  it("他の人のストーリーは消さない", async () => {
    expect((await handleStoryDelete("s2")).status).toBe(404);
    expect(removed).toEqual([]);
    expect(await count("SELECT COUNT(*) AS n FROM v2_story WHERE id = 's2'")).toBe(1);
  });
});

describe("章の削除", () => {
  it("挿絵・4コマ・クリップの実体を消してから章の行を消す", async () => {
    expect((await handleChapterDelete("s1", "c1")).status).toBe(200);
    expect(removed.sort()).toEqual(["images/a.png", "images/b.png", "videos/c.mp4"]);
    expect(await count("SELECT COUNT(*) AS n FROM v2_chapter WHERE id = 'c1'")).toBe(0);
  });

  it("実体を消せない時は、章を残して失敗を返す", async () => {
    bucketFails = true;
    expect((await handleChapterDelete("s1", "c1")).status).toBe(500);
    expect(await count("SELECT COUNT(*) AS n FROM v2_chapter WHERE id = 'c1'")).toBe(1);
  });
});

describe("章の並べ替え", () => {
  it("他の人のストーリーは並べ替えない", async () => {
    await local.d1
      .prepare(
        "INSERT INTO v2_chapter (id, story_id, ord, created_at, updated_at) VALUES ('c2', 's2', 5, 1, 1)",
      )
      .run();
    const request = new Request("http://test.invalid/api/stories/s2/chapters", {
      method: "PUT",
      body: JSON.stringify({ ids: ["c2"] }),
    });
    expect((await handleChapterReorder("s2", request)).status).toBe(404);
    expect(await count("SELECT ord AS n FROM v2_chapter WHERE id = 'c2'")).toBe(5);
  });
});

describe("ストーリーの字数の上限", () => {
  it("あらすじは 2,000 文字まで", async () => {
    expect((await handleStoryPut("s1", put({ worldview: "あ".repeat(2000) }))).status).toBe(200);
    expect((await handleStoryPut("s1", put({ worldview: "あ".repeat(2001) }))).status).toBe(400);
  });

  it("題は 100 文字まで（つくる時も同じ）", async () => {
    expect((await handleStoryPut("s1", put({ title: "あ".repeat(101) }))).status).toBe(400);
    const post = new Request("http://test.invalid/api/stories", {
      method: "POST",
      body: JSON.stringify({ characterId: "gone", title: "あ".repeat(101) }),
    });
    expect((await handleStoriesPost(post)).status).toBe(400);
  });
});

describe("登場する子が削除された時の生成", () => {
  const input = () => ({ env: state.env as never, storyId: "s1", chapterId: "c1" });

  it.each([
    ["挿絵", generateChapterIllustration],
    ["4コマ", generateChapterComic],
    ["クリップ", startChapterVideo],
  ])("%sは新しくつくれない", async (_label, generate) => {
    expect(await generate(input())).toMatchObject({
      ok: false,
      status: 409,
      message: "この子は削除されているため、新しくつくれません。",
    });
  });
});
