// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

// #372: 伏線 CRUD。上限・所有者・削除連動を SQL モックで固定する。
const state = vi.hoisted(() => ({
  stories: new Map<string, { user_id: string }>(),
  foreshadows: new Map<string, Record<string, unknown>>(),
  unlocks: new Map<string, Record<string, unknown>>(),
}));

const storyForeshadows = (storyId: unknown): Record<string, unknown>[] =>
  [...state.foreshadows.values()].filter((f) => f.story_id === storyId);

const maxOrdRow = (storyId: unknown): { m: number | null } => {
  const rows = storyForeshadows(storyId);
  return { m: rows.length ? Math.max(...rows.map((f) => f.ord as number)) : null };
};

const joinedOwnerRow = (foreshadowId: unknown, storyId: unknown): { user_id: unknown } | null => {
  const row = state.foreshadows.get(`${foreshadowId}`);
  if (!row || row.story_id !== storyId) return null;
  return { user_id: state.stories.get(`${row.story_id}`)?.user_id };
};

const detailRow = (foreshadowId: unknown): Record<string, unknown> | null => {
  const row = state.foreshadows.get(`${foreshadowId}`);
  return row ? { ...row, storyId: row.story_id, createdAt: 1, updatedAt: 1 } : null;
};

const firstRow = (sql: string, args: unknown[]): unknown => {
  if (sql.includes("SELECT user_id FROM v2_story")) return state.stories.get(`${args[0]}`) ?? null;
  if (sql.includes("COUNT(*)")) return { n: storyForeshadows(args[0]).length };
  if (sql.includes("MAX(ord)")) return maxOrdRow(args[0]);
  if (sql.includes("JOIN v2_story")) return joinedOwnerRow(args[0], args[1]);
  if (sql.includes("SELECT hint, condition, reveal")) {
    return state.foreshadows.get(`${args[0]}`) ?? null;
  }
  if (sql.includes("FROM v2_foreshadow WHERE id = ?")) return detailRow(args[0]);
  return null;
};

const allRows = (sql: string, args: unknown[]): { results: unknown[] } => {
  if (sql.includes("FROM v2_foreshadow WHERE story_id = ?"))
    return {
      results: [...state.foreshadows.values()]
        .filter((f) => f.story_id === args[0])
        .sort((a, b) => (a.ord as number) - (b.ord as number))
        .map((f) => ({ ...f, storyId: f.story_id, createdAt: 1, updatedAt: 1 })),
    };
  return { results: [] };
};

const runWrite = (sql: string, args: unknown[]): void => {
  if (sql.includes("INSERT INTO v2_foreshadow")) {
    state.foreshadows.set(`${args[0]}`, {
      id: args[0],
      story_id: args[1],
      hint: args[2],
      condition: args[3],
      reveal: args[4],
      ord: args[5],
    });
    return;
  }
  if (sql.includes("UPDATE v2_foreshadow SET hint")) {
    Object.assign(state.foreshadows.get(`${args[4]}`) ?? {}, {
      hint: args[0],
      condition: args[1],
      reveal: args[2],
    });
    return;
  }
  if (sql.includes("DELETE FROM v2_conversation_foreshadow")) {
    for (const [key, row] of state.unlocks)
      if (row.foreshadow_id === args[0]) state.unlocks.delete(key);
    return;
  }
  if (sql.includes("DELETE FROM v2_foreshadow")) state.foreshadows.delete(`${args[0]}`);
};

vi.mock("./platform", () => ({
  getPlatform: vi.fn(async () => ({
    env: {
      DB: {
        prepare: (sql: string) => ({
          bind: (...args: unknown[]) => ({
            first: async () => firstRow(sql, args),
            all: async () => allRows(sql, args),
            run: async () => {
              runWrite(sql, args);
              return { success: true };
            },
          }),
        }),
      },
    },
  })),
}));

const {
  handleForeshadowDelete,
  handleForeshadowGet,
  handleForeshadowPut,
  handleForeshadowsGet,
  handleForeshadowsPost,
} = await import("./api-foreshadows");

const request = (body: unknown): Request =>
  new Request("http://x/", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

const create = async (
  storyId: string,
  condition = "約束に触れた時",
  reveal = "約束の真相",
): Promise<string> => {
  const res = await handleForeshadowsPost(storyId, request({ condition, reveal }));
  expect(res.status).toBe(201);
  const body: { id: string } = await res.json();
  return body.id;
};

beforeEach(() => {
  state.stories.clear();
  state.foreshadows.clear();
  state.unlocks.clear();
  state.stories.set("s1", { user_id: "local" });
  state.stories.set("other", { user_id: "someone" });
});

describe("api-foreshadows", () => {
  it("作成・一覧・取得・更新・削除できる", async () => {
    const id = await create("s1");
    const list: { id: string; hint: string }[] = await (await handleForeshadowsGet("s1")).json();
    expect(list.map((f) => f.id)).toEqual([id]);
    const detail: { condition: string } = await (await handleForeshadowGet("s1", id)).json();
    expect(detail.condition).toBe("約束に触れた時");
    const put = await handleForeshadowPut("s1", id, request({ hint: "古い写真" }));
    expect(put.status).toBe(200);
    expect(state.foreshadows.get(id)?.hint).toBe("古い写真");
    expect((await handleForeshadowDelete("s1", id)).status).toBe(200);
    expect(state.foreshadows.size).toBe(0);
  });

  it("condition と reveal の境界だけを受け付ける", async () => {
    expect(
      (await handleForeshadowsPost("s1", request({ condition: "x".repeat(200), reveal: "r" })))
        .status,
    ).toBe(201);
    expect(
      (await handleForeshadowsPost("s1", request({ condition: "x".repeat(201), reveal: "r" })))
        .status,
    ).toBe(400);
    expect(
      (await handleForeshadowsPost("s1", request({ condition: "c", reveal: "x".repeat(500) })))
        .status,
    ).toBe(201);
    expect(
      (await handleForeshadowsPost("s1", request({ condition: "c", reveal: "x".repeat(501) })))
        .status,
    ).toBe(400);
  });

  it("20件までは作れて21件目は拒否する", async () => {
    for (let i = 0; i < 20; i += 1) await create("s1", `c${i}`, `r${i}`);
    expect(state.foreshadows.size).toBe(20);
    expect(
      (await handleForeshadowsPost("s1", request({ condition: "c", reveal: "r" }))).status,
    ).toBe(400);
  });

  it("他人のストーリーの伏線は触れない", async () => {
    expect((await handleForeshadowsGet("other")).status).toBe(404);
    expect(
      (await handleForeshadowsPost("other", request({ condition: "c", reveal: "r" }))).status,
    ).toBe(404);
    state.foreshadows.set("f1", {
      id: "f1",
      story_id: "other",
      hint: "",
      condition: "c",
      reveal: "r",
      ord: 0,
    });
    expect((await handleForeshadowGet("other", "f1")).status).toBe(404);
    expect((await handleForeshadowPut("other", "f1", request({ hint: "x" }))).status).toBe(404);
    expect((await handleForeshadowDelete("other", "f1")).status).toBe(404);
    expect(state.foreshadows.has("f1")).toBe(true);
  });

  it("伏線を消すと会話ごとの解放記録も消える", async () => {
    const id = await create("s1");
    state.unlocks.set("u1", { conversation_id: "conv", foreshadow_id: id });
    expect((await handleForeshadowDelete("s1", id)).status).toBe(200);
    expect(state.unlocks.size).toBe(0);
  });
});
