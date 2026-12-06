import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createLoreEntry,
  deleteLoreEntry,
  listLoreEntries,
  LoreRequestError,
  updateLoreEntry,
} from "./lore";

const entry = {
  id: "lore-1",
  keyword: "王都",
  content: "城壁の都",
  createdAt: 1,
  updatedAt: 1,
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("lore api client", () => {
  it("一覧・追加・更新・削除をキャラごとの経路へ送る", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ entries: [entry] }))
      .mockResolvedValueOnce(Response.json({ entry }, { status: 201 }))
      .mockResolvedValueOnce(Response.json({ entry }))
      .mockResolvedValueOnce(Response.json({ deleted: true }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(listLoreEntries("char 1")).resolves.toEqual([entry]);
    await expect(
      createLoreEntry("char 1", { keyword: "王都", content: "城壁の都" }),
    ).resolves.toEqual(entry);
    await expect(
      updateLoreEntry("char 1", "lore 1", { keyword: "王都", content: "城壁の都" }),
    ).resolves.toEqual(entry);
    await expect(deleteLoreEntry("char 1", "lore 1")).resolves.toBeUndefined();

    expect(fetchMock.mock.calls.map(([url, init]) => [url, init?.method ?? "GET"])).toEqual([
      ["/api/characters/char%201/lore", "GET"],
      ["/api/characters/char%201/lore", "POST"],
      ["/api/characters/char%201/lore/lore%201", "PUT"],
      ["/api/characters/char%201/lore/lore%201", "DELETE"],
    ]);
  });

  it("サーバの code を LoreRequestError へ乗せる", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(Response.json({ code: "duplicate_keyword" }, { status: 409 })),
    );
    const error = await createLoreEntry("char", { keyword: "王都", content: "城壁の都" }).catch(
      (cause: unknown) => cause,
    );
    expect(error).toBeInstanceOf(LoreRequestError);
    if (!(error instanceof LoreRequestError)) throw error;
    expect(error.status).toBe(409);
    expect(error.code).toBe("duplicate_keyword");
  });
});
