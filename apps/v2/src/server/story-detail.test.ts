// リーダーが「{名前}と話す」を出すための名前の結合を実 D1 で見る。
// @vitest-environment node
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  FRESH_LOCAL_D1_TIMEOUT_MS,
  openLocalD1,
  type LocalD1,
} from "../../../../packages/db/src/test/local-d1";
import { storyDetailRows } from "./api-stories";

let local: LocalD1;
let directory = "";

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "story-detail-"));
  local = await openLocalD1({ persistRoot: directory });
  await local.d1.batch([
    local.d1.prepare(
      "INSERT OR IGNORE INTO user (id, email, created_at) VALUES ('local', 'local@example.invalid', 0)",
    ),
    local.d1.prepare(
      "INSERT OR REPLACE INTO character (id, user_id, name, system_prompt, greeting, tags, created_at) VALUES ('detail-char', 'local', '案内役', '案内する。', 'こんにちは。', '[]', 0)",
    ),
    local.d1.prepare(
      "INSERT OR REPLACE INTO v2_story (id, user_id, character_id, title, created_at, updated_at) VALUES ('detail-here', 'local', 'detail-char', '散歩', 0, 0)",
    ),
    local.d1.prepare(
      "INSERT OR REPLACE INTO v2_story (id, user_id, character_id, title, created_at, updated_at) VALUES ('detail-gone', 'local', 'detail-nobody', '散歩', 0, 0)",
    ),
    local.d1.prepare(
      "INSERT OR REPLACE INTO v2_story (id, user_id, character_id, title, created_at, updated_at) VALUES ('detail-other', 'someone', 'detail-char', '散歩', 0, 0)",
    ),
  ]);
}, FRESH_LOCAL_D1_TIMEOUT_MS);

afterAll(async () => {
  await local.dispose();
  await rm(directory, { recursive: true, force: true });
});

describe("ストーリーの詳細", () => {
  it("登場する子の名前を返す", async () => {
    expect(await storyDetailRows(local.d1, "detail-here")).toMatchObject({
      characterName: "案内役",
    });
  });

  it("登場する子の行が無くてもストーリーは返り、名前は null", async () => {
    expect(await storyDetailRows(local.d1, "detail-gone")).toMatchObject({
      title: "散歩",
      characterName: null,
    });
  });

  it("他の人のストーリーは返さない", async () => {
    expect(await storyDetailRows(local.d1, "detail-other")).toBeNull();
  });
});
