// 消した子を「いつもの子」に残さないことを確かめる。
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { deleteCharacterCascade } from "./delete-cascade";
import { pinCharacter, readPinnedCharacterId } from "./pinned-character-store";
import { FRESH_LOCAL_D1_TIMEOUT_MS, openLocalD1, type LocalD1 } from "./test/local-d1";

describe("削除といつもの子", () => {
  let local: LocalD1;
  let persistRoot: string | undefined;

  beforeAll(async () => {
    persistRoot = await mkdtemp(join(tmpdir(), "cascade-pin-"));
    local = await openLocalD1({ persistRoot });
  }, FRESH_LOCAL_D1_TIMEOUT_MS);

  afterAll(async () => {
    await local?.dispose();
    if (persistRoot) await rm(persistRoot, { recursive: true, force: true });
  });

  it("消した子を指す行だけが空になり、別の子を指す人の行は変わらない", async () => {
    await local.d1
      .prepare("INSERT INTO user (id, email, created_at) VALUES ('u1', 'u1@example.invalid', 0)")
      .run();
    await local.d1
      .prepare(
        `INSERT INTO character (id, user_id, name, system_prompt, greeting, tags, created_at)
         VALUES ('c1', 'u1', 'n', 's', 'g', '[]', 1)`,
      )
      .run();
    await pinCharacter(local.d1, "u1", "c1", 1);
    await pinCharacter(local.d1, "u2", "c2", 1);

    await deleteCharacterCascade(local.d1, "c1", "u1");

    await expect(readPinnedCharacterId(local.d1, "u1")).resolves.toBeNull();
    await expect(readPinnedCharacterId(local.d1, "u2")).resolves.toBe("c2");
  });
});
