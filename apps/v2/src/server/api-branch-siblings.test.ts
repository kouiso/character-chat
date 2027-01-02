// 「別の返事」に、書き直す前の発言への返事が混ざらない事を見る。
// 行の並びと時刻が要なので、実 D1 と本物の保存関数を通す。
// @vitest-environment node
import {
  activateBranch,
  createD1TurnStore,
  createDb,
  listBranchSiblings,
  rewriteUserMessage,
  truncateFromTurn,
} from "@v2/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { openLocalD1, type LocalD1 } from "../../../../packages/db/src/test/local-d1";

let local: LocalD1;
const CHAR = `char-${crypto.randomUUID()}`;

beforeAll(async () => {
  local = await openLocalD1();
  await local.d1
    .prepare("INSERT OR IGNORE INTO user (id, email, created_at) VALUES ('local', 'l@x', 1)")
    .run();
  await local.d1
    .prepare(
      "INSERT INTO character (id, user_id, name, system_prompt, greeting, tags, created_at) VALUES (?, 'local', 'c', 'sp', 'g', '[]', 1)",
    )
    .bind(CHAR)
    .run();
});

afterAll(async () => {
  await local?.dispose();
});

// 時刻は保存の順どおりに過去の値を置く。書き直しと保存は今の時刻で行を作る。
const conversation = async () => {
  const id = `conv-${crypto.randomUUID()}`;
  await local.d1
    .prepare(
      "INSERT INTO v2_conversation (id, user_id, character_id, thread_id, prompt_version, created_at, updated_at) VALUES (?, 'local', ?, ?, 'v', 1, 1)",
    )
    .bind(id, CHAR, id)
    .run();
  const insert = (role: string, content: string, createdAt: number) =>
    local.d1
      .prepare(
        "INSERT INTO v2_message (id, conversation_id, turn, role, content, created_at) VALUES (?, ?, 1, ?, ?, ?)",
      )
      .bind(crypto.randomUUID(), id, role, content, createdAt)
      .run();
  await insert("user", "元の発言", 10);
  await insert("assistant", "元の返事", 11);
  return id;
};

// 呼び出しのたびに時刻を進める。同じミリ秒だと前後が付かない。
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

const save = async (conversationId: string, userText: string, text: string, branch: boolean) => {
  await tick();
  const store = createD1TurnStore(createDb(local.d1), {
    userId: "local",
    characterId: CHAR,
    promptVersion: "v",
    branch,
  });
  await store.saveTurn({
    conversationId,
    turn: 1,
    userText,
    ledger: { facts: [] } as never,
    events: [
      { type: "chunk", seq: 0, text, attempt: 1, judge: { ok: true, reasons: [] } } as never,
      { type: "done", turn: 1 } as never,
    ],
  });
};

const regenerate = (id: string, userText: string, text: string) => save(id, userText, text, true);

const rewrite = async (id: string, content: string) => {
  await tick();
  return await rewriteUserMessage(createDb(local.d1), id, 1, content);
};

const replies = async (id: string) =>
  (await listBranchSiblings(createDb(local.d1), id, 1, "assistant")).map((row) => row.content);

describe("別の返事に数える返事", () => {
  it("流れを分けずに書き直して再生成したら、新しい返事だけ", async () => {
    const id = await conversation();
    await rewrite(id, "直した発言");
    await regenerate(id, "直した発言", "直した発言への返事");
    expect(await replies(id)).toEqual(["直した発言への返事"]);
  });

  it("戻して送り直したら、新しい返事だけ", async () => {
    const id = await conversation();
    await truncateFromTurn(createDb(local.d1), id, 1);
    await save(id, "別の発言", "別の発言への返事", false);
    expect(await replies(id)).toEqual(["別の発言への返事"]);
  });

  it("書き直した後に再生成できていない間は、表示中の返事を残す", async () => {
    const id = await conversation();
    await rewrite(id, "直した発言");
    expect(await replies(id)).toEqual(["元の返事"]);
  });

  it("書き直していない再生成は、全部を数える", async () => {
    const id = await conversation();
    await regenerate(id, "元の発言", "別の返事");
    expect(await replies(id)).toEqual(["元の返事", "別の返事"]);
  });

  it("分けた後に元の流れへ戻って再生成しても、元の返事は消えない", async () => {
    const id = await conversation();
    const original = await local.d1
      .prepare("SELECT id FROM v2_message WHERE conversation_id = ? AND role = 'user'")
      .bind(id)
      .first<{ id: string }>();
    await rewrite(id, "分けた発言");
    await regenerate(id, "分けた発言", "分けた返事");
    await activateBranch(createDb(local.d1), id, original?.id ?? "");
    await regenerate(id, "元の発言", "元の作り直し");
    // 分けた側の返事は画面の replyFilter が外す。ここでは元の返事が残る事を見る。
    expect(await replies(id)).toEqual(["元の返事", "分けた返事", "元の作り直し"]);
  });
});
