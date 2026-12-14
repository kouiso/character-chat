// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { openLocalD1, type LocalD1 } from "../../../../packages/db/src/test/local-d1";

const mocks = vi.hoisted(() => ({
  createOpenRouterModel: vi.fn(),
}));

vi.mock("@v2/engine", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createOpenRouterModel: mocks.createOpenRouterModel,
}));

const { setSafeMode } = await import("./user-settings");
const { createEnvProactiveSink } = await import("./proactive-sink");

describe("話しかけのセーフモード", () => {
  let local: LocalD1;

  beforeEach(async () => {
    local = await openLocalD1();
    vi.clearAllMocks();
    mocks.createOpenRouterModel.mockReturnValue({});
  }, 30_000);

  afterEach(async () => {
    await local.dispose();
  });

  it("env 由来のモデルへ利用者のセーフモードとセーフチェーン設定を渡す", async () => {
    await setSafeMode(local.d1, "local", true, Date.now());
    await createEnvProactiveSink({
      DB: local.d1,
      OPENROUTER_API_KEY: "test-key",
      V2_SAFE_MODEL_CHAIN: '[{"model":"safe/one"}]',
    });

    expect(mocks.createOpenRouterModel).toHaveBeenCalledOnce();
    const [env, options] = mocks.createOpenRouterModel.mock.calls[0] ?? [];
    expect(env).toMatchObject({
      OPENROUTER_API_KEY: "test-key",
      V2_SAFE_MODEL_CHAIN: '[{"model":"safe/one"}]',
    });
    expect(options).toEqual({ safeMode: true });
  });
});
