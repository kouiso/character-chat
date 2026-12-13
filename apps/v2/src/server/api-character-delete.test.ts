// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

// #354: キャラ単位の解除 API。所有者の解決・カスケード・R2 の削除と拒否の経路を見る。
const state = vi.hoisted(() => ({
  cascade: vi.fn(),
  deletedKeys: [] as string[],
  failKeys: new Set<string>(),
  editorUserId: "local",
}));

vi.mock("@v2/db", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createDb: vi.fn(() => ({})),
  deleteCharacterCascade: state.cascade,
  ensureLocalUser: vi.fn(async () => undefined),
}));

vi.mock("./platform", () => ({
  getPlatform: vi.fn(async () => ({
    env: {
      DB: {},
      BUCKET: {
        delete: async (key: string) => {
          if (state.failKeys.has(key)) throw new Error("r2 failure");
          state.deletedKeys.push(key);
        },
      },
    },
  })),
  runAfterResponse: vi.fn(),
}));

vi.mock("./identity", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveEditorUserId: vi.fn(async () => state.editorUserId),
}));

vi.mock("./avatar-cleanup", () => ({
  cleanupUnreferencedAvatarObjects: vi.fn(),
  isUploadedAvatarRef: vi.fn(() => false),
}));

import { handleCharacterRequest } from "./api-characters";

describe("handleCharacterRequest DELETE", () => {
  beforeEach(() => {
    state.cascade.mockReset();
    state.deletedKeys = [];
    state.failKeys.clear();
  });

  it("解除するとカスケードを呼んで R2 のキーを消す", async () => {
    state.cascade.mockResolvedValue({ ok: true, r2Keys: ["images/x.png"] });
    const res = await handleCharacterRequest(
      "char-1",
      new Request("https://local.test/api/characters/char-1", { method: "DELETE" }),
    );
    expect(res.status).toBe(200);
    expect(state.cascade).toHaveBeenCalledWith(expect.anything(), "char-1", "local");
    expect(state.deletedKeys).toEqual(["images/x.png"]);
  });

  it("所有者でないなら 403 で消さない", async () => {
    state.cascade.mockResolvedValue({ ok: false, reason: "not-owner" });
    const res = await handleCharacterRequest(
      "char-1",
      new Request("https://local.test/api/characters/char-1", { method: "DELETE" }),
    );
    expect(res.status).toBe(403);
  });

  it("存在しないなら 404", async () => {
    state.cascade.mockResolvedValue({ ok: false, reason: "not-found" });
    const res = await handleCharacterRequest(
      "char-x",
      new Request("https://local.test/api/characters/char-x", { method: "DELETE" }),
    );
    expect(res.status).toBe(404);
  });

  it("cross-site の DELETE は拒否する", async () => {
    const res = await handleCharacterRequest(
      "char-1",
      new Request("https://local.test/api/characters/char-1", {
        method: "DELETE",
        headers: { "sec-fetch-site": "cross-site" },
      }),
    );
    expect(res.status).toBe(403);
    expect(state.cascade).not.toHaveBeenCalled();
  });

  it("origin が食い違う DELETE は拒否する", async () => {
    const res = await handleCharacterRequest(
      "char-1",
      new Request("https://local.test/api/characters/char-1", {
        method: "DELETE",
        headers: { origin: "https://evil.example" },
      }),
    );
    expect(res.status).toBe(403);
    expect(state.cascade).not.toHaveBeenCalled();
  });

  it("content-type の無い PUT は 415 のまま（DELETE の免除が広がらない）", async () => {
    const res = await handleCharacterRequest(
      "char-1",
      new Request("https://local.test/api/characters/char-1", {
        method: "PUT",
        body: JSON.stringify({ expectedRevision: 0, content: {} }),
      }),
    );
    expect(res.status).toBe(415);
  });

  it("対応していない POST は 405 のまま（DELETE の免除で素通しにならない）", async () => {
    const res = await handleCharacterRequest(
      "char-1",
      new Request("https://local.test/api/characters/char-1", {
        method: "POST",
        body: JSON.stringify({ versionId: "v1", expectedRevision: 0 }),
      }),
    );
    expect(res.status).toBe(405);
    expect(state.cascade).not.toHaveBeenCalled();
  });

  it("R2 の削除に失敗したキーは数だけ返す", async () => {
    state.cascade.mockResolvedValue({ ok: true, r2Keys: ["images/x.png", "images/y.png"] });
    state.failKeys.add("images/y.png");
    const res = await handleCharacterRequest(
      "char-1",
      new Request("https://local.test/api/characters/char-1", { method: "DELETE" }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { r2Keys: number; r2Failures: number };
    expect(body.r2Keys).toBe(2);
    expect(body.r2Failures).toBe(1);
    expect(state.deletedKeys).toEqual(["images/x.png"]);
  });
});
