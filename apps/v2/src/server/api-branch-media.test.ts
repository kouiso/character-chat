// 返事の後に画像・動画の行がある会話の作り直し。行の並びが要なので実 D1 で見る。
// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { openLocalD1, type LocalD1 } from "../../../../packages/db/src/test/local-d1";

const mocks = vi.hoisted(() => ({
  startTurn: vi.fn(),
  db: { value: null as unknown },
}));

vi.mock("./platform", () => ({
  getPlatform: vi.fn(async () => ({
    env: { DB: mocks.db.value, CHAT_ROOMS: { getByName: () => ({ wasStopped: () => false }) } },
  })),
}));

vi.mock("./engine", () => ({ startTurn: mocks.startTurn }));

const { handleBranchAction } = await import("./api-branch");

let local: LocalD1;
const CHAR = `char-${crypto.randomUUID()}`;

beforeAll(async () => {
  local = await openLocalD1();
  mocks.db.value = local.d1;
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

// 試験用の D1 は同じ実行枠の他の試験と共有する。画像の行を残すとアルバムの試験に混ざる。
afterAll(async () => {
  const mine = "SELECT id FROM v2_conversation WHERE character_id = ?";
  await local?.d1
    .prepare(`DELETE FROM v2_message WHERE conversation_id IN (${mine})`)
    .bind(CHAR)
    .run();
  await local?.d1.prepare("DELETE FROM v2_conversation WHERE character_id = ?").bind(CHAR).run();
  await local?.dispose();
});

beforeEach(() => {
  mocks.startTurn.mockReset();
  mocks.startTurn.mockResolvedValue({
    events: (async function* () {
      yield { type: "done" };
    })(),
  });
});

type Row = {
  turn: number;
  role: "user" | "assistant";
  content: string;
  imageKey?: string;
  active?: number;
};

const conversation = async (rows: Row[]) => {
  const id = `conv-${crypto.randomUUID()}`;
  await local.d1
    .prepare(
      "INSERT INTO v2_conversation (id, user_id, character_id, thread_id, prompt_version, created_at, updated_at) VALUES (?, 'local', ?, ?, 'v', 1, 1)",
    )
    .bind(id, CHAR, id)
    .run();
  for (const row of rows) {
    await local.d1
      .prepare(
        "INSERT INTO v2_message (id, conversation_id, turn, role, content, image_key, active, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1)",
      )
      .bind(
        crypto.randomUUID(),
        id,
        row.turn,
        row.role,
        row.content,
        row.imageKey ?? null,
        row.active ?? 1,
      )
      .run();
  }
  return id;
};

const regenerate = (conversationId: string, turn: number) =>
  handleBranchAction(
    CHAR,
    new Request("https://example.com/api/chat/c/branch", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "regenerate", conversationId, turn }),
    }),
  );

const TALK: Row[] = [
  { turn: 1, role: "user", content: "話を聞いて" },
  { turn: 1, role: "assistant", content: "いいよ" },
];
const image = (turn: number, content = "（画像を生成した）"): Row => ({
  turn,
  role: "assistant",
  content,
  imageKey: `images/${turn}.png`,
});
const video = (turn: number): Row => ({
  turn,
  role: "assistant",
  content: "（動画を生成した）",
  imageKey: `videos/${turn}.mp4`,
});

const expectRegenerated = async (rows: Row[], requested: number) => {
  const response = await regenerate(await conversation(rows), requested);
  expect(response.status).toBe(200);
  expect(mocks.startTurn).toHaveBeenCalledWith(
    expect.objectContaining({ expectedTurn: 1, text: "話を聞いて", branch: true }),
  );
};

const expectNotFound = async (rows: Row[], requested: number) => {
  const response = await regenerate(await conversation(rows), requested);
  expect(response.status).toBe(404);
  expect(mocks.startTurn).not.toHaveBeenCalled();
};

describe("画像・動画の行がある会話の作り直し", () => {
  it("画像の行の turn を指されたら、手前の返事を作り直す", async () => {
    await expectRegenerated([...TALK, image(2)], 2);
  });

  it("動画の行の turn を指されたら、手前の返事を作り直す", async () => {
    await expectRegenerated([...TALK, video(2)], 2);
  });

  it("画像だけの会話（利用者の発言が無い）は 404", async () => {
    await expectNotFound([image(1), image(2, "（4コマ 1/4）")], 2);
  });

  it("4コマと動画が続き、戻して眠った番号が間に在っても手前の返事まで遡る", async () => {
    await expectRegenerated(
      [
        ...TALK,
        { turn: 2, role: "user", content: "戻した発言", active: 2 },
        { turn: 2, role: "assistant", content: "戻した返事", active: 2 },
        image(3, "（4コマ 1/4）"),
        video(4),
      ],
      4,
    );
  });

  // 発言の無い返事（挨拶など）を飛ばして、その前の返事を作り直してはいけない。
  it("画像の手前が発言の無い返事なら 404", async () => {
    await expectNotFound([...TALK, { turn: 2, role: "assistant", content: "ねえ" }, image(3)], 3);
  });

  it("行の無い turn は 404", async () => {
    await expectNotFound([...TALK, image(2)], 9);
  });
});
