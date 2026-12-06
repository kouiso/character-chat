// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

// RIT-219: 伏線 CRUD。所有者だけ・20件上限・condition/reveal の上限を見る。
const state = vi.hoisted(() => ({
  stories: new Map<string, { id: string; user_id: string }>(),
  rows: new Map<string, Record<string, unknown>>(),
  conversations: new Map<string, { user_id: string; story_id: string | null }>(),
  generationTurns: new Map<string, number>(),
  unlocks: new Map<string, Record<string, unknown>>(),
}));

const storyRow = (args: unknown[]) => state.stories.get(`${args[0]}`) ?? null;

const joinedOwnerRow = (args: unknown[]) => {
  const row = state.rows.get(`${args[0]}`);
  if (!row || row.story_id !== args[1]) return null;
  return { user_id: state.stories.get(`${row.story_id}`)?.user_id };
};

const countRow = (args: unknown[]) => {
  const list = [...state.rows.values()].filter((row) => row.story_id === args[0]);
  return {
    count: list.length,
    maxOrd: list.length ? Math.max(...list.map((row) => row.ord as number)) : null,
  };
};

const firstRow = (sql: string, args: unknown[]): unknown => {
  if (sql.includes("FROM v2_story")) return storyRow(args);
  if (sql.includes("JOIN v2_story")) return joinedOwnerRow(args);
  if (sql.includes("COUNT(*)")) return countRow(args);
  if (sql.includes("FROM v2_conversation")) return state.conversations.get(`${args[0]}`) ?? null;
  if (sql.includes("MAX(turn)")) return { turn: state.generationTurns.get(`${args[0]}`) ?? 0 };
  if (sql.includes("FROM v2_foreshadow")) return state.rows.get(`${args[0]}`) ?? null;
  return null;
};

const runWrite = (sql: string, args: unknown[]): number => {
  if (sql.includes("INSERT OR IGNORE INTO v2_foreshadow_unlock")) {
    state.unlocks.set(`${args[0]}:${args[1]}`, {
      conversation_id: args[0],
      foreshadow_id: args[1],
      unlocked_turn: args[2],
      unlocked_by: "manual",
    });
    return 1;
  }
  if (sql.includes("DELETE FROM v2_foreshadow_unlock")) {
    state.unlocks.delete(`${args[0]}:${args[1]}`);
    return 1;
  }
  if (sql.includes("INSERT")) {
    const list = [...state.rows.values()].filter((row) => row.story_id === args[8]);
    if (list.length >= 20) return 0;
    state.rows.set(`${args[0]}`, {
      id: args[0],
      story_id: args[1],
      hint: args[2],
      condition: args[3],
      reveal: args[4],
      ord: list.length ? Math.max(...list.map((row) => row.ord as number)) + 1 : 0,
    });
    return 1;
  }
  if (sql.includes("UPDATE")) {
    Object.assign(state.rows.get(`${args[4]}`) ?? {}, {
      hint: args[0],
      condition: args[1],
      reveal: args[2],
    });
    return 1;
  }
  if (sql.includes("DELETE")) state.rows.delete(`${args[0]}`);
  return 1;
};

vi.mock("./platform", () => ({
  getPlatform: vi.fn(async () => ({
    env: {
      DB: {
        prepare: (sql: string) => ({
          bind: (...args: unknown[]) => ({
            first: async () => firstRow(sql, args),
            all: async () => ({
              results: sql.includes("v2_foreshadow_unlock")
                ? [...state.unlocks.values()]
                    .filter(
                      (row) => row.conversation_id === args[0] && row.foreshadow_id === args[2],
                    )
                    .map((row) => ({
                      foreshadowId: row.foreshadow_id,
                      unlockedTurn: row.unlocked_turn,
                      unlockedBy: row.unlocked_by,
                    }))
                : [...state.rows.values()]
                    .filter((row) => row.story_id === args[0])
                    .sort((a, b) => (a.ord as number) - (b.ord as number)),
            }),
            run: async () => ({ success: true, meta: { changes: runWrite(sql, args) } }),
          }),
        }),
      },
    },
  })),
}));

import {
  handleForeshadowDelete,
  handleForeshadowGet,
  handleForeshadowPut,
  handleForeshadowsGet,
  handleForeshadowsPost,
  handleForeshadowUnlockDelete,
  handleForeshadowUnlockPost,
  handleForeshadowUnlocksGet,
} from "./api-foreshadows";

const post = (storyId: string, body: unknown) =>
  handleForeshadowsPost(
    storyId,
    new Request("http://local", { method: "POST", body: JSON.stringify(body) }),
  );
const put = (storyId: string, id: string, body: unknown) =>
  handleForeshadowPut(
    storyId,
    id,
    new Request("http://local", { method: "PUT", body: JSON.stringify(body) }),
  );

beforeEach(() => {
  state.stories.clear();
  state.rows.clear();
  state.conversations.clear();
  state.generationTurns.clear();
  state.unlocks.clear();
  state.stories.set("story-1", { id: "story-1", user_id: "local" });
  state.conversations.set("conv-1", { user_id: "local", story_id: "story-1" });
  state.generationTurns.set("conv-1", 7);
});

describe("伏線 CRUD（#372）", () => {
  it("作成・一覧・取得・更新・削除できる", async () => {
    const created = await post("story-1", {
      hint: "匂わせ",
      condition: "約束に触れた",
      reveal: "真相",
    });
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: string };

    expect((await handleForeshadowsGet("story-1")).status).toBe(200);
    expect((await handleForeshadowGet("story-1", id)).status).toBe(200);
    expect((await put("story-1", id, { reveal: "明かす" })).status).toBe(200);
    expect(state.rows.get(id)?.reveal).toBe("明かす");
    expect((await handleForeshadowDelete("story-1", id)).status).toBe(200);
    expect(state.rows.has(id)).toBe(false);
  });

  it("condition 200字・reveal 500字は通し、超過は400にする", async () => {
    expect(
      (await post("story-1", { hint: "h", condition: "c".repeat(200), reveal: "r".repeat(500) }))
        .status,
    ).toBe(201);
    expect(
      (await post("story-1", { hint: "h", condition: "c".repeat(201), reveal: "r" })).status,
    ).toBe(400);
    expect(
      (await post("story-1", { hint: "h", condition: "c", reveal: "r".repeat(501) })).status,
    ).toBe(400);
  });

  it("他人の伏線は取得・更新・削除できない", async () => {
    state.stories.set("other", { id: "other", user_id: "someone" });
    state.rows.set("foreign-1", {
      id: "foreign-1",
      story_id: "other",
      hint: "h",
      condition: "c",
      reveal: "r",
      ord: 0,
    });
    expect((await handleForeshadowGet("other", "foreign-1")).status).toBe(404);
    expect((await put("other", "foreign-1", { hint: "x" })).status).toBe(404);
    expect((await handleForeshadowDelete("other", "foreign-1")).status).toBe(404);
    expect(state.rows.has("foreign-1")).toBe(true);
  });

  it("21件目は400にし、他人のストーリーは404にする", async () => {
    for (let i = 0; i < 20; i += 1) {
      expect((await post("story-1", { hint: "h", condition: "c", reveal: "r" })).status).toBe(201);
    }
    expect((await post("story-1", { hint: "h", condition: "c", reveal: "r" })).status).toBe(400);
    state.stories.set("other", { id: "other", user_id: "someone" });
    expect((await post("other", { hint: "h", condition: "c", reveal: "r" })).status).toBe(404);
    expect((await handleForeshadowsGet("other")).status).toBe(404);
  });

  it("手で解放・取消でき、会話が結ばれていなければ404にする", async () => {
    const created = await post("story-1", {
      hint: "匂わせ",
      condition: "約束に触れた",
      reveal: "真相",
    });
    const { id } = (await created.json()) as { id: string };
    const body = JSON.stringify({ conversationId: "conv-1" });
    const unlock = await handleForeshadowUnlockPost(
      "story-1",
      id,
      new Request("http://local", { method: "POST", body }),
    );
    expect(unlock.status).toBe(200);
    expect(state.unlocks.get(`conv-1:${id}`)?.unlocked_turn).toBe(7);
    const listed = await handleForeshadowUnlocksGet(
      "story-1",
      id,
      new Request("http://local?conversationId=conv-1"),
    );
    expect(((await listed.json()) as unknown[]).length).toBe(1);
    const removed = await handleForeshadowUnlockDelete(
      "story-1",
      id,
      new Request("http://local?conversationId=conv-1", { method: "DELETE" }),
    );
    expect(removed.status).toBe(200);
    expect(state.unlocks.size).toBe(0);

    state.conversations.set("conv-other-story", { user_id: "local", story_id: null });
    const rejected = await handleForeshadowUnlockPost(
      "story-1",
      id,
      new Request("http://local", {
        method: "POST",
        body: JSON.stringify({ conversationId: "conv-other-story" }),
      }),
    );
    expect(rejected.status).toBe(404);
  });
});
