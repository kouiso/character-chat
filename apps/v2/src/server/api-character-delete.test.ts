// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

// #354: キャラ単位の解除 API。所有者の解決・カスケード・R2 の削除と拒否の経路を見る。
const state = vi.hoisted(() => ({
  cascade: vi.fn(),
  deletedKeys: [] as string[],
  failKeys: new Set<string>(),
  deletedVectorIds: [] as string[],
  failVectors: false,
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
      V2_RAG_ENABLED: "1",
      AI: {},
      MEMORY_INDEX: {
        deleteByIds: async (ids: string[]) => {
          if (state.failVectors) throw new Error("vector failure");
          state.deletedVectorIds.push(...ids);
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

type CascadePayload = {
  r2Keys: string[];
  memories: { id: string; content: string }[];
};

// 本物の cascade は外部削除 callback を D1 の batch より先に待つ。
// API 側の失敗応答を試すため、mock でも同じ順で callback を実行する。
const cascadeSuccess = (r2Keys: string[], memories: CascadePayload["memories"] = []) => {
  state.cascade.mockImplementation(
    async (
      _d1: unknown,
      _id: string,
      _userId: string,
      beforeDelete: (payload: CascadePayload) => Promise<void>,
    ) => {
      const payload = { r2Keys, memories };
      await beforeDelete(payload);
      return { ok: true, ...payload };
    },
  );
};

describe("handleCharacterRequest DELETE", () => {
  beforeEach(() => {
    state.cascade.mockReset();
    state.deletedKeys = [];
    state.deletedVectorIds = [];
    state.failKeys.clear();
    state.failVectors = false;
  });

  it("解除するとカスケードを呼んで R2 のキーを消す", async () => {
    cascadeSuccess(["images/x.png"], [{ id: "mem-1", content: "記憶" }]);
    const res = await handleCharacterRequest(
      "char-1",
      new Request("https://local.test/api/characters/char-1", { method: "DELETE" }),
    );
    expect(res.status).toBe(200);
    expect(state.cascade).toHaveBeenCalledWith(
      expect.anything(),
      "char-1",
      "local",
      expect.any(Function),
    );
    expect(state.deletedKeys).toEqual(["images/x.png"]);
    expect(state.deletedVectorIds).toHaveLength(1);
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

  it("R2 の削除に失敗した時は 503 で D1 削除へ進ませず retry させる", async () => {
    cascadeSuccess(["images/x.png", "images/y.png"]);
    state.failKeys.add("images/y.png");
    const res = await handleCharacterRequest(
      "char-1",
      new Request("https://local.test/api/characters/char-1", { method: "DELETE" }),
    );
    expect(res.status).toBe(503);
    expect(state.deletedKeys).toEqual(["images/x.png"]);
  });

  it("Vectorize の削除に失敗した時も 503 で retry させる", async () => {
    cascadeSuccess([], [{ id: "mem-1", content: "記憶" }]);
    state.failVectors = true;
    const res = await handleCharacterRequest(
      "char-1",
      new Request("https://local.test/api/characters/char-1", { method: "DELETE" }),
    );
    expect(res.status).toBe(503);
    expect(state.deletedVectorIds).toEqual([]);
  });
});
