// @vitest-environment node
// #309: キャラを消しても残るストーリー・クリップが、落ちずに「削除された子」で読めること。
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  FRESH_LOCAL_D1_TIMEOUT_MS,
  openLocalD1,
  type LocalD1,
} from "../../../../packages/db/src/test/local-d1";

import { listAlbumItems } from "./api-album";
import { listClipRows } from "./api-clips";
import { listStoryRows, storyDetailRows } from "./api-stories";

let local: LocalD1;
let persistRoot: string;

beforeAll(async () => {
  persistRoot = await mkdtemp(join(tmpdir(), "deleted-character-works-test-"));
  local = await openLocalD1({ persistRoot });
  // キャラの行が無い状態＝削除したあと
  for (const sql of [
    "INSERT INTO v2_story (id, user_id, character_id, title, worldview, created_at, updated_at) VALUES ('s1', 'local', 'gone', '朝の話', '', 1, 1)",
    "INSERT INTO v2_clip (id, user_id, character_id, model, prompt, status, video_key, created_at) VALUES ('k1', 'local', 'gone', 'm', 'p', 'ok', 'videos/k1.mp4', 1)",
  ]) {
    await local.d1.prepare(sql).run();
  }
}, FRESH_LOCAL_D1_TIMEOUT_MS);

afterAll(async () => {
  await local.dispose();
  await rm(persistRoot, { recursive: true, force: true });
});

describe("削除された子の作品", () => {
  it("クリップの一覧とアルバムに残る", async () => {
    expect(await listClipRows(local.d1, "local")).toMatchObject([
      { id: "k1", characterName: "削除された子" },
    ]);
    expect(await listAlbumItems(local.d1, "local")).toMatchObject([
      { id: "clip-k1", characterName: "削除された子" },
    ]);
  });

  it("ストーリーの一覧と詳細は、子の名前を null で返す", async () => {
    const { results } = await listStoryRows(local.d1);
    expect(results).toMatchObject([{ id: "s1", characterName: null }]);
    expect(await storyDetailRows(local.d1, "s1")).toMatchObject({
      title: "朝の話",
      characterName: null,
    });
  });
});
