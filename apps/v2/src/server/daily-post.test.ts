// @vitest-environment node
import { FakeListChatModel } from "@langchain/core/utils/testing";
import { createDb } from "@v2/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { openLocalD1, type LocalD1 } from "../../../../packages/db/src/test/local-d1";

import { runDailyPosts } from "./daily-post";
import { createNoticePush, type NoticePush } from "./proactive-sink";

import type * as Push from "./push";

// 通知は送る口を身代わりにして、渡る payload だけを見る。
const sent = vi.hoisted(() => vi.fn(async () => ({ sent: 1, dropped: 0 })));
vi.mock("./push", async (importOriginal) => ({
  ...(await importOriginal<typeof Push>()),
  sendProactivePush: sent,
}));

const characterId = `daily-post-${crypto.randomUUID()}`;
const now = Date.parse("2026-11-07T03:00:00+09:00");

describe("1 日 1 回のつぶやき・日記と知らせ", () => {
  let local: LocalD1;

  const run = (push: NoticePush) =>
    runDailyPosts({
      db: createDb(local.d1),
      model: new FakeListChatModel({
        responses: ["雨の音を聞いてた。", "よく話した日。\n心の声：また来てほしい。"],
      }),
      loadCharacter: async () => ({ systemPrompt: "あなたは山小屋の番人です。", name: "試し役" }),
      now: () => now,
      push,
    });

  beforeAll(async () => {
    local = await openLocalD1();
    await local.d1
      .prepare("INSERT OR IGNORE INTO user (id, email, created_at) VALUES ('local', 'l@l', 0)")
      .run();
    await local.d1
      .prepare(
        `INSERT INTO character (id, user_id, name, system_prompt, greeting, tags, created_at)
         VALUES (?, 'local', '試し役', 'test', 'hi', '[]', 9999999999999)`,
      )
      .bind(characterId)
      .run();
    await local.d1
      .prepare(
        `INSERT INTO v2_conversation
          (id, user_id, character_id, thread_id, prompt_version, created_at, updated_at)
         VALUES (?, 'local', ?, ?, 'test', 1, 1)`,
      )
      .bind(characterId, characterId, characterId)
      .run();
    await local.d1
      .prepare(
        `INSERT INTO v2_message (id, conversation_id, turn, role, content, created_at)
         VALUES (?, ?, 1, 'user', 'きょうは雨だったね', ?)`,
      )
      .bind(crypto.randomUUID(), characterId, Date.parse("2026-11-06T22:00:00+09:00"))
      .run();
  }, 300_000);
  afterAll(() => local.dispose());
  beforeEach(() => sent.mockClear());

  it("きのう話した子の分を書いて 1 回だけ知らせる", async () => {
    const push = vi.fn<NoticePush>(async () => {});
    await run(push);
    await run(push);
    expect(push.mock.calls.filter(([input]) => input.url.includes(characterId))).toEqual([
      [
        {
          kind: "feed",
          characterName: "試し役",
          text: "雨の音を聞いてた。",
          url: `/characters/${characterId}/feed`,
          tag: `feed:${characterId}:2026-11-07`,
        },
      ],
    ]);
  });

  it("「つぶやき・日記」を切っていると送らん", async () => {
    const set = (feed: number) =>
      local.d1
        .prepare(
          `INSERT INTO v2_user_settings
             (user_id, notify_enabled, notify_feed, notify_hide_text, updated_at)
           VALUES ('local', 1, ?, 0, 0)
           ON CONFLICT(user_id) DO UPDATE SET notify_enabled = 1,
             notify_feed = excluded.notify_feed, notify_hide_text = 0`,
        )
        .bind(feed)
        .run();
    const push = createNoticePush(createDb(local.d1), { DB: local.d1 });
    const input = {
      kind: "feed",
      characterName: "試し役",
      text: "本文",
      url: "/x",
      tag: "t",
    } as const;
    await set(0);
    await push(input);
    expect(sent).not.toHaveBeenCalled();
    await set(1);
    await push(input);
    expect(sent).toHaveBeenCalledWith(expect.anything(), expect.anything(), {
      userId: "local",
      payload: { title: "試し役", body: "本文", url: "/x", tag: "t" },
    });
  });
});
