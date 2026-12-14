// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

// #354: アカウント削除 API。カスケードの呼び出し・R2 の実体削除・失敗の数え方を見る。
const state = vi.hoisted(() => ({
  cascade: vi.fn(),
  deletedKeys: [] as string[],
  failKeys: new Set<string>(),
  deletedVectorIds: [] as string[],
  failVectors: false,
}));

vi.mock("@v2/db", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createDb: vi.fn(() => ({})),
  deleteAccountCascade: state.cascade,
}));

vi.mock("./identity", () => ({
  listOwnerIds: vi.fn(async () => ["local", "legacy-user-1"]),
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
}));

import { handleAccountDeleteRequest } from "./api-account";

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
      _userIds: string[],
      beforeDelete: (payload: CascadePayload) => Promise<void>,
    ) => {
      const payload = { r2Keys, memories };
      await beforeDelete(payload);
      return payload;
    },
  );
};

const req = (headers: Record<string, string> = {}) =>
  new Request("https://local.test/api/account", { method: "DELETE", headers });

describe("handleAccountDeleteRequest", () => {
  beforeEach(() => {
    state.cascade.mockReset();
    state.deletedKeys = [];
    state.deletedVectorIds = [];
    state.failKeys.clear();
    state.failVectors = false;
  });

  it("カスケードを呼んで R2 のキーを全部消す", async () => {
    cascadeSuccess(["images/a.png", "videos/b.mp4"], [{ id: "mem-1", content: "記憶" }]);
    const res = await handleAccountDeleteRequest(req());
    expect(res.status).toBe(200);
    const body = (await res.json()) as { deleted: boolean; r2Keys: number; r2Failures: number };
    expect(body.deleted).toBe(true);
    expect(body.r2Keys).toBe(2);
    expect(body.r2Failures).toBe(0);
    expect(state.deletedKeys.sort()).toEqual(["images/a.png", "videos/b.mp4"]);
    expect(state.deletedVectorIds).toHaveLength(1);
  });

  it("R2 の削除に失敗した時は 503 で D1 削除へ進ませず retry させる", async () => {
    cascadeSuccess(["images/a.png", "images/b.png"]);
    state.failKeys.add("images/b.png");
    const res = await handleAccountDeleteRequest(req());
    expect(res.status).toBe(503);
    expect(state.deletedKeys).toEqual(["images/a.png"]);
  });

  it("Vectorize の削除に失敗した時も 503 で retry させる", async () => {
    cascadeSuccess([], [{ id: "mem-1", content: "記憶" }]);
    state.failVectors = true;
    const res = await handleAccountDeleteRequest(req());
    expect(res.status).toBe(503);
    expect(state.deletedVectorIds).toEqual([]);
  });

  it("cross-site の要求は拒否する", async () => {
    cascadeSuccess([]);
    const res = await handleAccountDeleteRequest(req({ "sec-fetch-site": "cross-site" }));
    expect(res.status).toBe(403);
    expect(state.cascade).not.toHaveBeenCalled();
  });

  it("全名義をカスケードへ渡す", async () => {
    cascadeSuccess([]);
    const res = await handleAccountDeleteRequest(req());
    expect(res.status).toBe(200);
    // 旧名義のキャラが残らないよう、名義の集合ごと渡ることを固定する
    expect(state.cascade).toHaveBeenCalledWith(
      expect.anything(),
      ["local", "legacy-user-1"],
      expect.any(Function),
    );
  });

  it("origin がリクエストと食い違う時は拒否する", async () => {
    cascadeSuccess([]);
    const res = await handleAccountDeleteRequest(req({ origin: "https://evil.example" }));
    expect(res.status).toBe(403);
    expect(state.cascade).not.toHaveBeenCalled();
  });

  it("DELETE 以外は 405", async () => {
    const res = await handleAccountDeleteRequest(
      new Request("https://local.test/api/account", { method: "POST" }),
    );
    expect(res.status).toBe(405);
  });
});
