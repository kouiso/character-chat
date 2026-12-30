import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { pinCharacter, readPinnedCharacterId } from "./pinned-character-store";
import { FRESH_LOCAL_D1_TIMEOUT_MS, openLocalD1, type LocalD1 } from "./test/local-d1";

describe("いつもの子", () => {
  let local: LocalD1;
  let persistRoot: string | undefined;

  beforeAll(async () => {
    persistRoot = await mkdtemp(join(tmpdir(), "pinned-character-"));
    local = await openLocalD1({ persistRoot });
  }, FRESH_LOCAL_D1_TIMEOUT_MS);

  afterAll(async () => {
    await local?.dispose();
    if (persistRoot) await rm(persistRoot, { recursive: true, force: true });
  });

  it("未設定は NULL", async () => {
    await expect(readPinnedCharacterId(local.d1, "nobody")).resolves.toBeNull();
  });

  it("保存して読める", async () => {
    await pinCharacter(local.d1, "u1", "c1", 1);
    await expect(readPinnedCharacterId(local.d1, "u1")).resolves.toBe("c1");
  });
});
