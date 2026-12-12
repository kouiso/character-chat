// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

// #354: キャラ単位の解除 API。所有者の解決・カスケード・R2 の削除と拒否の経路を見る。
const state = vi.hoisted(() => ({
  cascade: vi.fn(),
  deletedKeys: [] as string[],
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
});
