// ローカル D1 に migrations を適用し、getPlatformProxy 経由で character テーブルへ疎通できることを確認する。
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { applyLocalMigrations } from "./migrate";

import { createPlatform, type Platform } from "./index";

describe("createPlatform", () => {
  let platform: Platform;
  let persistRoot: string;

  beforeAll(async () => {
    persistRoot = mkdtempSync(path.join(tmpdir(), "v2-cf-platform-"));
    try {
      // ほかの v2 package と parallel に走っても dev の .wrangler/state を掴まない。
      applyLocalMigrations({ persistRoot, quiet: true });
      platform = await createPlatform({ persistRoot });
    } catch (error) {
      rmSync(persistRoot, { recursive: true, force: true });
      throw error;
    }
  });

  afterAll(async () => {
    await platform.dispose();
    rmSync(persistRoot, { recursive: true, force: true });
  });

  it("ローカル D1 の character テーブルへ疎通する", async () => {
    const row = await platform.env.DB.prepare("select count(*) as n from character").first<{
      n: number;
    }>();
    expect(row).not.toBeNull();
    expect(typeof row?.n).toBe("number");
    expect(row?.n).toBeGreaterThanOrEqual(0);
  });

  it("CLI から本番への接続を許可しない", async () => {
    await expect(createPlatform({ remote: true })).rejects.toThrow("ローカル限定");
  });
});
