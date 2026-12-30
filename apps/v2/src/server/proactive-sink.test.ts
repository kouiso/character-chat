// @vitest-environment node
import { FakeListChatModel } from "@langchain/core/utils/testing";
import { createDb } from "@v2/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { openLocalD1, type LocalD1 } from "../../../../packages/db/src/test/local-d1";

import { MINOR_PROMPT_LINE } from "./minor-guard";
import { createProactivePush, createProactiveSink } from "./proactive-sink";

import type * as Push from "./push";

const platform = vi.hoisted(() => ({ env: {} as Record<string, unknown> }));
vi.mock("./platform", () => ({ getPlatform: async () => platform }));

// 通知は送る口を身代わりにして、渡る payload だけを見る。
const sent = vi.hoisted(() => vi.fn(async () => ({ sent: 1, dropped: 0 })));
vi.mock("./push", async (importOriginal) => ({
  ...(await importOriginal<typeof Push>()),
  sendProactivePush: sent,
}));

// sink 内の readCharacter は platform.env.DB を引くので、local D1 を指させる。
const calls: { role: string; content: string }[][] = [];
const model = () =>
  new (class extends FakeListChatModel {
    override async invoke(input: { role: string; content: string }[]) {
      calls.push(input);
      return super.invoke(input);
    }
  })({ responses: ["そろそろお茶にしよ？さっきの続きが気になってん。"] });

// local D1 は共有 store なので、テストごとに別の冪等キーを使う。
const uniqueKey = () => `sink-test-${crypto.randomUUID()}`;

const selectByKey = async (d1: LocalD1["d1"], generationId: string) => {
  const { results } = await d1
    .prepare(
      "SELECT conversation_id,turn,role,content,generation_id FROM v2_message WHERE generation_id = ?",
    )
    .bind(generationId)
    .all<{
      conversation_id: string;
      turn: number;
      role: string;
      content: string;
      generation_id: string | null;
    }>();
  return results;
};

describe("話しかけの生成と保存", () => {
  let local: LocalD1;
  let characterId: string;

  beforeAll(async () => {
    local = await openLocalD1();
    platform.env = { DB: local.d1 };
    // 共有 store で他テストの会話を拾わんよう、このテスト専用のキャラを立てる。
    characterId = "proactive-sink-test-character";
    await local.d1
      .prepare("INSERT OR IGNORE INTO user (id, email, created_at) VALUES ('local', 'l@l', 0)")
      .run();
    await local.d1
      .prepare(
        `INSERT OR IGNORE INTO character
          (id, user_id, name, system_prompt, greeting, tags, created_at)
         VALUES (?, 'local', '試し役', 'あなたは山小屋の番人です。一人称はわし。',
          'よう来たな。', '["test"]', 9999999999999)`,
      )
      .bind(characterId)
      .run();
  }, 120_000);
  afterAll(() => local.dispose());
  beforeEach(() => {
    calls.length = 0;
  });

  it("キャラの設定を載せた一言が assistant 行として会話に残る", async () => {
    const db = createDb(local.d1);
    const key = uniqueKey();
    const sink = createProactiveSink({ model: model(), db });
    await sink.send({ alarmId: "a-1", characterId, idempotencyKey: key });

    const messages = await selectByKey(local.d1, key);
    expect(messages).toEqual([
      {
        conversation_id: expect.any(String),
        turn: expect.any(Number),
        role: "assistant",
        content: "そろそろお茶にしよ？さっきの続きが気になってん。",
        generation_id: key,
      },
    ]);
    expect(calls).toHaveLength(1);
    const prompt = calls[0][0]?.content ?? "";
    expect(prompt).toContain("話しかける一言");
    expect(prompt).toContain(MINOR_PROMPT_LINE);
  });

  it("声の調子のしるしは保存する一言に残らん（RIT-212）", async () => {
    const db = createDb(local.d1);
    const key = uniqueKey();
    const sink = createProactiveSink({
      model: new FakeListChatModel({ responses: ["<tone>whisper</tone><dialogue>あ</dialogue>"] }),
      db,
    });
    await sink.send({ alarmId: "a-tone", characterId, idempotencyKey: key });
    const [message] = await selectByKey(local.d1, key);
    expect(message?.content).toBe("あ");
    expect(message?.content).not.toContain("tone");
    expect(message?.content).not.toContain("whisper");
  });

  // 共有 store への並行書込みで SQLITE_BUSY が起き得る。中身の断言は変えずにだけ再試行する。
  it("既存の会話と記憶を踏まえて生成する", { retry: 2 }, async () => {
    const db = createDb(local.d1);
    const { ensureProactiveConversation, loadRecentMemories } = await import("@v2/db");
    const conversationId = await ensureProactiveConversation(db, {
      userId: "local",
      characterId,
      promptVersion: "v2-proactive",
      now: Date.now(),
    });
    await local.d1
      .prepare(
        "INSERT INTO v2_memory (id,conversation_id,kind,content,created_at) VALUES (?,?,?,?,?)",
      )
      .bind(crypto.randomUUID(), conversationId, "fact", "ユーザーは鉄道が好き", Date.now())
      .run();

    const sink = createProactiveSink({ model: model(), db });
    const key = uniqueKey();
    await sink.send({ alarmId: "a-2", characterId, idempotencyKey: key });

    const messages = await selectByKey(local.d1, key);
    expect(messages).toHaveLength(1);
    expect(messages[0].conversation_id).toBe(conversationId);
    const prompt = calls[0][0]?.content ?? "";
    expect(prompt).toContain("鉄道が好き");
    // 共有 store では前回の実行分も残るので「含む」で見る。
    expect(
      await loadRecentMemories(db, { userId: "local", characterId, conversationId }, 8),
    ).toContain("ユーザーは鉄道が好き");
  });

  it("保存が済んだら push 送信口へ本文と会話URL要素を渡す", async () => {
    const db = createDb(local.d1);
    const key = uniqueKey();
    const pushed: {
      characterId: string;
      characterName: string;
      text: string;
      conversationId: string;
    }[] = [];
    const sink = createProactiveSink({
      model: model(),
      db,
      push: async (input) => {
        pushed.push(input);
      },
    });
    await sink.send({ alarmId: "a-push", characterId, idempotencyKey: key });

    // push は fire-and-forget なので、中身が来るまで1イベント回す。
    await vi.waitFor(() => expect(pushed).toHaveLength(1));
    const messages = await selectByKey(local.d1, key);
    expect(pushed[0]).toEqual({
      characterId,
      characterName: "試し役",
      text: "そろそろお茶にしよ？さっきの続きが気になってん。",
      conversationId: messages[0].conversation_id,
    });
  });

  it("recall トリガは記念日キューを話題にして生成する（RIT-198）", async () => {
    const db = createDb(local.d1);
    const { ensureProactiveConversation } = await import("@v2/db");
    const conversationId = await ensureProactiveConversation(db, {
      userId: "local",
      characterId,
      promptVersion: "v2-proactive",
      now: Date.now(),
    });
    await local.d1
      .prepare(
        "INSERT INTO v2_memory (id,conversation_id,kind,content,created_at) VALUES (?,?,?,?,?)",
      )
      .bind(
        crypto.randomUUID(),
        conversationId,
        "fact",
        "30日前に一緒に桜を見た",
        Date.now() - 30 * 24 * 60 * 60 * 1000,
      )
      .run();
    const sink = createProactiveSink({ model: model(), db, d1: local.d1 });
    expect(await sink.preflight?.({ alarmId: "r-1", characterId, trigger: "recall" })).toBe("send");
    const key = uniqueKey();
    await sink.send({ alarmId: "r-1", characterId, idempotencyKey: key, trigger: "recall" });
    const prompt = calls[0][0]?.content ?? "";
    // 想起発話は必ず該当記憶を参照することが受入条件。
    expect(prompt).toContain("30日前の記念日");
    expect(prompt).toContain("30日前に一緒に桜を見た");
    expect(await selectByKey(local.d1, key)).toHaveLength(1);
  });

  it("記憶キューが無いキャラの recall は skip し送信も行われん（RIT-198）", async () => {
    const lonely = "proactive-sink-test-no-cue";
    await local.d1
      .prepare(
        `INSERT OR IGNORE INTO character
          (id, user_id, name, system_prompt, greeting, tags, created_at)
         VALUES (?, 'local', '記憶なし役', 'テスト用', 'やあ', '["test"]', 9999999999999)`,
      )
      .bind(lonely)
      .run();
    const db = createDb(local.d1);
    const sink = createProactiveSink({ model: model(), db, d1: local.d1 });
    expect(await sink.preflight?.({ alarmId: "r-2", characterId: lonely, trigger: "recall" })).toBe(
      "skip",
    );
    const key = uniqueKey();
    await sink.send({
      alarmId: "r-2",
      characterId: lonely,
      idempotencyKey: key,
      trigger: "recall",
    });
    expect(await selectByKey(local.d1, key)).toHaveLength(0);
  });

  it("キャラが読めん時は何も残さん", async () => {
    const db = createDb(local.d1);
    const sink = createProactiveSink({ model: model(), db });
    const key = uniqueKey();
    await sink.send({ alarmId: "a-3", characterId: "no-such-character", idempotencyKey: key });
    expect(calls).toHaveLength(0);
    expect(await selectByKey(local.d1, key)).toHaveLength(0);
    const { results: convs } = await local.d1
      .prepare("SELECT id FROM v2_conversation WHERE character_id = ?")
      .bind("no-such-character")
      .all<{ id: string }>();
    expect(convs).toHaveLength(0);
  });

  // 通知の設定は local の行を書き換えて確かめる。
  const notifyRow = (proactive: number, hideText: number) =>
    local.d1
      .prepare(
        `INSERT INTO v2_user_settings
           (user_id, notify_enabled, notify_proactive, notify_hide_text, updated_at)
         VALUES ('local', 1, ?, ?, 0)
         ON CONFLICT(user_id) DO UPDATE SET notify_enabled = 1,
           notify_proactive = excluded.notify_proactive,
           notify_hide_text = excluded.notify_hide_text`,
      )
      .bind(proactive, hideText)
      .run();

  const message = {
    characterId: "c1",
    characterName: "試し役",
    text: "そろそろお茶にしよ？",
    conversationId: "conv-1",
  };

  it("文を隠す時は、通知の見出しと本文に名前も台詞も入らん", async () => {
    sent.mockClear();
    await notifyRow(1, 1);
    await createProactivePush(createDb(local.d1), { DB: local.d1 })(message);
    expect(sent).toHaveBeenCalledWith(expect.anything(), expect.anything(), {
      userId: "local",
      payload: {
        title: "燈",
        body: "新しいメッセージがあります",
        url: "/chat/c1?conversationId=conv-1",
        tag: "conv-1",
      },
    });
  });

  it("話しかけを切っていると送らん", async () => {
    sent.mockClear();
    await notifyRow(0, 1);
    await createProactivePush(createDb(local.d1), { DB: local.d1 })(message);
    expect(sent).not.toHaveBeenCalled();
  });
});
