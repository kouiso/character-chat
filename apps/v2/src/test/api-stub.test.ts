import { afterEach, describe, expect, it, vi } from "vitest";

import { failed, stubApi } from "./api-stub";

afterEach(() => vi.unstubAllGlobals());

describe("stubApi", () => {
  it("METHOD と道の一部で当てる", async () => {
    stubApi([
      ["POST /api/x", failed(503)],
      ["GET /api/x", { ok: true }],
    ]);
    expect((await fetch("/api/x", { method: "POST" })).status).toBe(503);
    await expect((await fetch("/api/x")).json()).resolves.toEqual({ ok: true });
  });
  it("書いていない道は 404", async () => {
    stubApi([]);
    expect((await fetch("/api/y")).status).toBe(404);
  });
});
