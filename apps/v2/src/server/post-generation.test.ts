// @vitest-environment node
import { FakeListChatModel } from "@langchain/core/utils/testing";
import { createDb, listDiaries, listPosts } from "@v2/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { openLocalD1, type LocalD1 } from "../../../../packages/db/src/test/local-d1";

import { MINOR_PROMPT_LINE } from "./minor-guard";
import { generateDailyPosts, splitDiary } from "./post-generation";

const calls: string[] = [];
const model = () =>
  new (class extends FakeListChatModel {
    override async invoke(input: { role: string; content: string }[]) {
      calls.push(input[0]?.content ?? "");
      return super.invoke(input);
    }
  })({ responses: ["雨の音を聞いてた。", "よく話した日。\n心の声：また来てほしい。"] });

const suffix = crypto.randomUUID();
const talked = `post-gen-talked-${suffix}`;
const silent = `post-gen-silent-${suffix}`;
const conversationId = `post-gen-conv-${suffix}`;
// 2026-11-07 03:00 JST。前の日は 11-06
const now = Date.parse("2026-11-07T03:00:00+09:00");
const yesterday = Date.parse("2026-11-06T22:00:00+09:00");

describe("つぶやきと日記を書く", () => {
  let local: LocalD1;

  const run = (characterId: string) =>
    generateDailyPosts(
      {
        db: createDb(local.d1),
        model: model(),
        loadCharacter: async () => ({ systemPrompt: "あなたは山小屋の番人です。", name: "試し役" }),
        now: () => now,
      },
      characterId,
    );

  beforeAll(async () => {
    local = await openLocalD1();
    await local.d1
      .prepare("INSERT OR IGNORE INTO user (id, email, created_at) VALUES ('local', 'l@l', 0)")
      .run();
    for (const id of [talked, silent]) {
      await local.d1
        .prepare(
          `INSERT INTO character (id, user_id, name, system_prompt, greeting, tags, created_at)
           VALUES (?, 'local', '試し役', 'test', 'hi', '[]', 9999999999999)`,
        )
        .bind(id)
        .run();
    }
    await local.d1
      .prepare(
        `INSERT INTO v2_conversation
          (id, user_id, character_id, thread_id, prompt_version, created_at, updated_at)
         VALUES (?, 'local', ?, ?, 'test', 1, 1)`,
      )
      .bind(conversationId, talked, conversationId)
      .run();
    await local.d1
      .prepare(
        `INSERT INTO v2_message (id, conversation_id, turn, role, content, created_at)
         VALUES (?, ?, 1, 'user', 'きょうは雨だったね', ?)`,
      )
      .bind(crypto.randomUUID(), conversationId, yesterday)
      .run();
  }, 120_000);
  afterAll(() => local.dispose());
  beforeEach(() => {
    calls.length = 0;
  });

  it("前の日に話した子は、つぶやきと日記を 1 件ずつ書き、指示文に 18 歳未満の行が入る", async () => {
    const result = await run(talked);
    expect(result.post?.body).toBe("雨の音を聞いてた。");
    expect(result.diary).toEqual({ day: "2026-11-06", body: "よく話した日。" });
    expect(calls).toHaveLength(2);
    for (const prompt of calls) {
      expect(prompt).toContain("あなたは山小屋の番人です。");
      expect(prompt).toContain("きょうは雨だったね");
      expect(prompt).toContain(MINOR_PROMPT_LINE);
    }
    const scope = { userId: "local", characterId: talked };
    const { diaries } = await listDiaries(createDb(local.d1), scope, { limit: 5 });
    expect(diaries).toEqual([
      {
        day: "2026-11-06",
        body: "よく話した日。",
        inner: "また来てほしい。",
        conversationId,
        createdAt: now,
      },
    ]);
  });

  it("同じ日の 2 回目は model を呼ばず、増えない", async () => {
    await expect(run(talked)).resolves.toEqual({ post: null, diary: null });
    expect(calls).toHaveLength(0);
    const scope = { userId: "local", characterId: talked };
    const { posts } = await listPosts(createDb(local.d1), scope, { limit: 5 });
    expect(posts).toHaveLength(1);
  });

  it("話していない子には書かない", async () => {
    await expect(run(silent)).resolves.toEqual({ post: null, diary: null });
    expect(calls).toHaveLength(0);
  });

  it("日記の本文と心の声を分ける", () => {
    expect(splitDiary("一行目\n二行目\n心の声: 本音")).toEqual({
      body: "一行目\n二行目",
      inner: "本音",
    });
  });
});
