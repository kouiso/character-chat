// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

// RIT-206: 公開カタログ API。公開/非公開の所有者確認・一覧・フォーク経路を見る。
const state = vi.hoisted(() => ({
  publishes: new Map<string, { user_id: string; summary: string | null; published_at: number }>(),
  characters: new Map<
    string,
    {
      user_id: string;
      is_official?: number;
      name: string;
      avatar: string | null;
      greeting: string;
      tags?: string[];
      plays?: number;
      system_prompt?: string;
    }
  >(),
  legacyOwners: new Set<string>(),
  versions: new Map<string, string>(),
  created: vi.fn(async () => ({ id: "forked-1", versionId: "v1", revision: 1 })),
}));

const visibleCharacter = (id: unknown, userId: unknown) => {
  const c = state.characters.get(id as string);
  if (!c) return null;
  const visible = c.user_id === userId || c.is_official === 1 || state.legacyOwners.has(c.user_id);
  return visible ? { ok: 1 } : null;
};

const officialRow = (id: unknown) => {
  const c = state.characters.get(id as string);
  if (c?.is_official !== 1) return null;
  return {
    name: c.name,
    system_prompt: "案内役です。",
    greeting: c.greeting,
    tags: JSON.stringify(c.tags ?? []),
    avatar: c.avatar,
  };
};

// 公開の前に中身を見る時の読み出し
const characterFields = (id: unknown) => {
  const c = state.characters.get(String(id));
  if (!c) return null;
  return {
    name: c.name,
    system_prompt: c.system_prompt ?? "",
    greeting: c.greeting,
    tags: JSON.stringify(c.tags ?? []),
  };
};

// どちらも "SELECT name, system_prompt" で始まるので、公式に絞る問いを先に見分ける
const contentRow = (sql: string, id: unknown) => {
  if (sql.includes("AND is_official = 1")) return officialRow(id);
  return characterFields(id);
};

vi.mock("@v2/db", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createDb: vi.fn(() => ({})),
  ensureLocalUser: vi.fn(async () => undefined),
  createCharacterWithVersion: state.created,
}));

vi.mock("./platform", () => ({
  getPlatform: vi.fn(async () => ({
    env: {
      DB: {
        prepare: (sql: string) => ({
          // bind 無しの一覧クエリ（カタログ一覧）
          all: async () => ({
            results: [...state.publishes.entries()]
              .sort((a, b) => b[1].published_at - a[1].published_at)
              .map(([id, p]) => ({
                character_id: id,
                user_id: p.user_id,
                summary: p.summary,
                published_at: p.published_at,
                name: state.characters.get(id)?.name ?? "",
                avatar: null,
                greeting: state.characters.get(id)?.greeting ?? "",
                tags: JSON.stringify(state.characters.get(id)?.tags ?? []),
                play_count: state.characters.get(id)?.plays ?? 0,
              })),
          }),
          bind: (...args: unknown[]) => ({
            first: async () => {
              if (sql.startsWith("SELECT name, system_prompt")) return contentRow(sql, args[0]);
              if (sql.includes("FROM character WHERE id"))
                return visibleCharacter(args[0], args[1]);
              if (sql.includes("FROM v2_character_publish")) {
                const p = state.publishes.get(args[0] as string);
                return p
                  ? {
                      character_id: args[0],
                      user_id: p.user_id,
                      summary: p.summary,
                      published_at: p.published_at,
                    }
                  : null;
              }
              if (sql.includes("JOIN character")) {
                const p = state.publishes.get(args[0] as string);
                const c = state.characters.get(args[0] as string);
                return p && c
                  ? {
                      character_id: args[0],
                      user_id: p.user_id,
                      summary: p.summary,
                      published_at: p.published_at,
                      name: c.name,
                      avatar: c.avatar,
                      greeting: c.greeting,
                    }
                  : null;
              }
              if (sql.includes("FROM character_version")) {
                const json = state.versions.get(args[0] as string);
                return json ? { content_json: json } : null;
              }
              return null;
            },
            all: async () => ({
              results: [...state.publishes.entries()]
                .sort((a, b) => b[1].published_at - a[1].published_at)
                .map(([id, p]) => ({
                  character_id: id,
                  user_id: p.user_id,
                  summary: p.summary,
                  published_at: p.published_at,
                  name: state.characters.get(id)?.name ?? "",
                  avatar: null,
                  greeting: state.characters.get(id)?.greeting ?? "",
                })),
            }),
            run: async () => {
              if (sql.startsWith("DELETE")) state.publishes.delete(args[0] as string);
              if (sql.startsWith("INSERT"))
                state.publishes.set(args[0] as string, {
                  user_id: args[1] as string,
                  summary: args[2] as string | null,
                  published_at: args[3] as number,
                });
              return { success: true };
            },
          }),
        }),
      },
    },
  })),
}));

const {
  handleCatalogDetail,
  handleCatalogFork,
  handleCatalogList,
  handlePublishSet,
  handlePublishStatus,
  handlePublishUnset,
} = await import("./api-publish");

const { MinorContentError } = await import("@v2/db");

const putBody = (body: object) =>
  new Request("https://example.com/api/characters/c/publish", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

beforeEach(() => {
  state.publishes.clear();
  state.characters.clear();
  state.versions.clear();
  state.created.mockClear();
  state.legacyOwners.clear();
  state.characters.set("mine", {
    user_id: "local",
    name: "ミア",
    avatar: null,
    greeting: "やあ",
  });
  state.characters.set("theirs", {
    user_id: "other",
    name: "ライバル",
    avatar: null,
    greeting: "どうも",
  });
  state.versions.set(
    "mine",
    JSON.stringify({
      name: "ミア",
      personality: "明るい",
      speechStyle: "タメ口",
      greeting: "やあ",
    }),
  );
});

describe("api-publish", () => {
  it("自分のキャラを公開して一覧に出る", async () => {
    const res = await handlePublishSet("mine", putBody({ summary: "元気な子" }));
    expect(res.status).toBe(200);
    const status: { published: boolean; summary: string | null } = await (
      await handlePublishStatus("mine")
    ).json();
    expect(status).toEqual({ published: true, summary: "元気な子" });
    const list: { items: { name: string }[] } = await (await handleCatalogList()).json();
    expect(list.items).toHaveLength(1);
    expect(list.items[0].name).toBe("ミア");
  });

  it("一覧は q で絞れ、sort が不正なら 422、該当なしは空配列", async () => {
    await handlePublishSet("mine", putBody({}));
    const get = (query: string) =>
      handleCatalogList(new Request(`https://example.com/api/catalog${query}`));
    const hit: { items: { name: string }[] } = await (await get("?q=ミア")).json();
    expect(hit.items.map((i) => i.name)).toEqual(["ミア"]);
    const none: { items: unknown[] } = await (await get("?q=存在しない&sort=popular")).json();
    expect(none.items).toEqual([]);
    expect((await get("?sort=rank")).status).toBe(422);
  });

  it("一覧はタグで絞り、人気順なら再生数の多い順で返す", async () => {
    state.characters.set("mine", { ...state.characters.get("mine")!, tags: ["先輩"], plays: 2 });
    state.characters.set("other-pub", {
      user_id: "local",
      name: "ノア",
      avatar: null,
      greeting: "おはよう",
      tags: ["先輩", "幼なじみ"],
      plays: 9,
    });
    await handlePublishSet("mine", putBody({}));
    await handlePublishSet("other-pub", putBody({}));
    const get = async (query: string) => {
      const list: { items: { name: string; tags: string[] }[] } = await (
        await handleCatalogList(new Request(`https://example.com/api/catalog${query}`))
      ).json();
      return list.items;
    };
    expect((await get("?sort=popular")).map((i) => i.name)).toEqual(["ノア", "ミア"]);
    expect((await get("?tag=幼なじみ")).map((i) => i.name)).toEqual(["ノア"]);
    expect((await get("?tag=先輩&sort=popular"))[0].tags).toEqual(["先輩", "幼なじみ"]);
  });

  it("他人のキャラは公開操作できない（404）", async () => {
    expect((await handlePublishSet("theirs", putBody({}))).status).toBe(404);
    expect((await handlePublishStatus("theirs")).status).toBe(404);
    expect((await handlePublishUnset("theirs")).status).toBe(404);
  });

  it("非公開にすると一覧・詳細から消える", async () => {
    await handlePublishSet("mine", putBody({}));
    await handlePublishUnset("mine");
    const list: { items: unknown[] } = await (await handleCatalogList()).json();
    expect(list.items).toHaveLength(0);
    expect((await handleCatalogDetail("mine")).status).toBe(404);
  });

  it("フォークで自分のライブラリへ複製される", async () => {
    await handlePublishSet("mine", putBody({}));
    const res = await handleCatalogFork("mine");
    expect(res.status).toBe(201);
    expect(state.created).toHaveBeenCalledWith(
      {},
      "local",
      expect.objectContaining({ name: "ミア" }),
    );
  });

  it("非公開キャラはフォークできない（404）", async () => {
    expect((await handleCatalogFork("mine")).status).toBe(404);
    expect(state.created).not.toHaveBeenCalled();
  });

  it("公式の子は公開の行が無くてもコピーできる", async () => {
    state.characters.set("official", {
      user_id: "seed",
      is_official: 1,
      name: "案内役",
      avatar: null,
      greeting: "こんにちは。",
    });
    expect((await handleCatalogFork("official")).status).toBe(201);
    expect(state.created).toHaveBeenCalledWith(
      {},
      "local",
      expect.objectContaining({ name: "案内役", personality: "案内役です。" }),
    );
  });

  it("過長 summary は 422", async () => {
    expect((await handlePublishSet("mine", putBody({ summary: "x".repeat(501) }))).status).toBe(
      422,
    );
  });

  it("18 歳未満を思わせる紹介文では公開しない", async () => {
    expect((await handlePublishSet("mine", putBody({ summary: "17歳" }))).status).toBe(422);
    expect(state.publishes.has("mine")).toBe(false);
  });

  it.each([
    ["名前", { name: "17歳のミア" }],
    ["指示文", { system_prompt: "17歳" }],
    ["挨拶", { greeting: "17歳だよ" }],
    ["タグ", { tags: ["17歳"] }],
  ])("保存済みの%sが 18 歳未満を思わせるキャラは公開しない", async (_label, patch) => {
    state.characters.set("mine", { ...state.characters.get("mine")!, ...patch });
    expect((await handlePublishSet("mine", putBody({}))).status).toBe(422);
    expect(state.publishes.has("mine")).toBe(false);
  });

  it("18 歳未満の内容は複製できず 422", async () => {
    await handlePublishSet("mine", putBody({}));
    state.created.mockRejectedValueOnce(new MinorContentError("17歳"));
    expect((await handleCatalogFork("mine")).status).toBe(422);
  });
});
