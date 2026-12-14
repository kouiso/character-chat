// @vitest-environment node
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { DEV_PERSIST_ROOT, resolvePersistRoot } from "../../../../packages/db/src/test/local-d1";

const originalPersistRoot = process.env.WRANGLER_PERSIST_DIR;
const originalPoolId = process.env.VITEST_POOL_ID;

afterEach(() => {
  if (originalPersistRoot === undefined) delete process.env.WRANGLER_PERSIST_DIR;
  else process.env.WRANGLER_PERSIST_DIR = originalPersistRoot;
  if (originalPoolId === undefined) delete process.env.VITEST_POOL_ID;
  else process.env.VITEST_POOL_ID = originalPoolId;
});

describe("テストのローカル D1 置き場", () => {
  it("dev サーバーの .wrangler/state を指さない", () => {
    const root = resolvePersistRoot();
    expect(root).not.toBe(DEV_PERSIST_ROOT);
    expect(root.startsWith(`${DEV_PERSIST_ROOT}/`)).toBe(false);
  });

  it("Vitest の実行枠番号が入っている", () => {
    expect(process.env.VITEST_POOL_ID).toMatch(/^\d+$/);
  });

  it("Vitest の実行枠ごとに分ける", () => {
    const base = path.resolve("/tmp/v2-d1-pool-probe");
    process.env.WRANGLER_PERSIST_DIR = base;
    process.env.VITEST_POOL_ID = "2";

    expect(resolvePersistRoot()).toBe(path.join(base, "pool-2"));
  });
});
