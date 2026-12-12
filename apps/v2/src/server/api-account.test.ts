// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

// #354: アカウント削除 API。カスケードの呼び出し・R2 の実体削除・失敗の数え方を見る。
const state = vi.hoisted(() => ({
  cascade: vi.fn(),
  deletedKeys: [] as string[],
  failKeys: new Set<string>(),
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
    },
  })),
}));

import { handleAccountDeleteRequest } from "./api-account";

const req = (headers: Record<string, string> = {}) =>
  new Request("https://local.test/api/account", { method: "DELETE", headers });

describe("handleAccountDeleteRequest", () => {
  beforeEach(() => {
    state.cascade.mockReset();
    state.deletedKeys = [];
    state.failKeys.clear();
  });

  it("カスケードを呼んで R2 のキーを全部消す", async () => {
    state.cascade.mockResolvedValue({ r2Keys: ["images/a.png", "videos/b.mp4"] });
    const res = await handleAccountDeleteRequest(req());
    expect(res.status).toBe(200);
    const body = (await res.json()) as { deleted: boolean; r2Keys: number; r2Failures: number };
    expect(body.deleted).toBe(true);
    expect(body.r2Keys).toBe(2);
    expect(body.r2Failures).toBe(0);
    expect(state.deletedKeys.sort()).toEqual(["images/a.png", "videos/b.mp4"]);
  });

  it("R2 の削除に失敗したキーは数だけ返す", async () => {
    state.cascade.mockResolvedValue({ r2Keys: ["images/a.png", "images/b.png"] });
    state.failKeys.add("images/b.png");
    const res = await handleAccountDeleteRequest(req());
    const body = (await res.json()) as { r2Failures: number };
    expect(body.r2Failures).toBe(1);
  });

  it("cross-site の要求は拒否する", async () => {
    state.cascade.mockResolvedValue({ r2Keys: [] });
    const res = await handleAccountDeleteRequest(req({ "sec-fetch-site": "cross-site" }));
    expect(res.status).toBe(403);
    expect(state.cascade).not.toHaveBeenCalled();
  });

  it("全名義をカスケードへ渡す", async () => {
    state.cascade.mockResolvedValue({ r2Keys: [] });
    const res = await handleAccountDeleteRequest(req());
    expect(res.status).toBe(200);
    // 旧名義のキャラが残らないよう、名義の集合ごと渡ることを固定する
    expect(state.cascade).toHaveBeenCalledWith(expect.anything(), ["local", "legacy-user-1"]);
  });

  it("origin がリクエストと食い違う時は拒否する", async () => {
    state.cascade.mockResolvedValue({ r2Keys: [] });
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
