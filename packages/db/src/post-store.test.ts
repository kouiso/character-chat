import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { characterTable } from "../../../src/schema/character";
import { userTable } from "../../../src/schema/user";

import {
  hasDiary,
  insertDiary,
  insertPost,
  listDiaries,
  listPosts,
  listTalkedCharacterIds,
  loadDayTalk,
  markPostSeen,
  type PostScope,
} from "./post-store";
import { FRESH_LOCAL_D1_TIMEOUT_MS, openLocalD1, type LocalD1 } from "./test/local-d1";
import { v2ConversationTable, v2MessageTable } from "./v2-schema";

const suffix = crypto.randomUUID();
const owner = `post-owner-${suffix}`;
const characterId = `post-char-${suffix}`;
const scope: PostScope = { userId: owner, characterId };
const conversationId = `post-conv-${suffix}`;

describe("post store (local D1)", () => {
  let local: LocalD1;

  beforeAll(async () => {
    local = await openLocalD1();
    await local.db.insert(userTable).values({ id: owner, email: `${owner}@test`, createdAt: 1 });
    await local.db.insert(characterTable).values({
      id: characterId,
      userId: owner,
      name: characterId,
      systemPrompt: "test",
      greeting: "hi",
      tags: [],
      createdAt: 1,
    });
    await local.db.insert(v2ConversationTable).values({
      id: conversationId,
      userId: owner,
      characterId,
      threadId: conversationId,
      promptVersion: "test",
      createdAt: 1,
      updatedAt: 1,
    });
  }, FRESH_LOCAL_D1_TIMEOUT_MS);

  afterAll(async () => {
    await local?.dispose();
  });

  it("新しい順に区切って返し、同じ時刻の行も取りこぼさない", async () => {
    for (const [id, createdAt] of [
      ["a", 100],
      ["b", 200],
      ["c", 200],
    ] as const) {
      await insertPost(local.db, { ...scope, id: `${suffix}-${id}`, body: id, createdAt });
    }
    const first = await listPosts(local.db, scope, { limit: 2 });
    expect(first.posts.map((post) => post.body)).toEqual(["c", "b"]);
    const rest = await listPosts(local.db, scope, { cursor: first.nextCursor, limit: 2 });
    expect(rest.posts.map((post) => post.body)).toEqual(["a"]);
    expect(rest.nextCursor).toBeNull();
  });

  it("「見たよ」は持ち主のつぶやきにだけ残り、二度押しても 1 件", async () => {
    const postId = `${suffix}-a`;
    expect(await markPostSeen(local.db, { ...scope, userId: "someone" }, postId, 1)).toBe(false);
    expect(await markPostSeen(local.db, scope, postId, 1)).toBe(true);
    expect(await markPostSeen(local.db, scope, postId, 2)).toBe(true);
    const { posts } = await listPosts(local.db, scope, { limit: 5 });
    expect(posts.map((post) => post.seen)).toEqual([false, false, true]);
  });

  it("日記は 1 日 1 件で、会話が無くなった日は会話の id を返さない", async () => {
    const entry = { ...scope, body: "本文", inner: "本音", createdAt: 7 };
    await insertDiary(local.db, { ...entry, day: "2026-11-05", conversationId: "gone" });
    await insertDiary(local.db, { ...entry, day: "2026-11-06", conversationId });
    expect(await insertDiary(local.db, { ...entry, day: "2026-11-06", conversationId: null })).toBe(
      false,
    );
    expect(await hasDiary(local.db, scope, "2026-11-06")).toBe(true);
    const first = await listDiaries(local.db, scope, { limit: 1 });
    expect(first.diaries.map((row) => [row.conversationId, row.createdAt])).toEqual([
      [conversationId, 7],
    ]);
    const rest = await listDiaries(local.db, scope, { cursor: first.nextCursor, limit: 1 });
    expect(rest.diaries.map((row) => [row.day, row.conversationId])).toEqual([
      ["2026-11-05", null],
    ]);
    expect(rest.nextCursor).toBeNull();
  });

  it("その期間のやり取りだけを順に返し、話していない期間は null", async () => {
    const rows = [
      { turn: 1, role: "user", content: "前の日", createdAt: 500 },
      { turn: 2, role: "user", content: "おはよう", createdAt: 1000 },
      { turn: 2, role: "assistant", content: "おはよ", createdAt: 1001 },
    ] as const;
    for (const row of rows) {
      await local.db
        .insert(v2MessageTable)
        .values({ id: crypto.randomUUID(), conversationId, ...row });
    }
    const talk = await loadDayTalk(local.db, scope, { from: 900, to: 2000, limit: 10 });
    expect(talk).toEqual({
      conversationId,
      messages: [
        { role: "user", content: "おはよう" },
        { role: "assistant", content: "おはよ" },
      ],
    });
    expect(await loadDayTalk(local.db, scope, { from: 2000, to: 3000, limit: 10 })).toBeNull();
    expect(await listTalkedCharacterIds(local.db, owner, { from: 900, to: 2000 })).toEqual([
      characterId,
    ]);
    expect(await listTalkedCharacterIds(local.db, owner, { from: 2000, to: 3000 })).toEqual([]);
  });
});
