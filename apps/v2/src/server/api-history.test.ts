// @vitest-environment node
// 履歴の一覧と本文の検索（板 History）。自分の物だけを出すことと、札の扱いを確かめる。
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  FRESH_LOCAL_D1_TIMEOUT_MS,
  openLocalD1,
  type LocalD1,
} from "../../../../packages/db/src/test/local-d1";

import type { HistoryHit, HistoryItem } from "./api-history";

const platform = vi.hoisted(() => ({ env: {} as Record<string, unknown> }));
vi.mock("./platform", () => ({ getPlatform: async () => ({ env: platform.env }) }));

const { handleHistoryRequest } = await import("./api-history");

let local: LocalD1;
let persistRoot: string;

const run = (sql: string, ...values: (string | number)[]) =>
  local.d1
    .prepare(sql)
    .bind(...values)
    .run();

const conversation = async (id: string, userId: string, title: string, updatedAt: number) => {
  await run(
    "INSERT INTO v2_conversation (id, user_id, character_id, title, thread_id, prompt_version, created_at, updated_at) VALUES (?, ?, 'history-a', ?, ?, 'test', 1, ?)",
    id,
    userId,
    title,
    id,
    updatedAt,
  );
};

const message = (
  id: string,
  conversationId: string,
  turn: number,
  content: string,
  active = 1,
  role: "user" | "assistant" = "assistant",
) =>
  run(
    "INSERT INTO v2_message (id, conversation_id, turn, role, content, active, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    id,
    conversationId,
    turn,
    role,
    content,
    active,
    turn,
  );

const group = async (id: string, userId: string, members: string[], content: string) => {
  await run(
    "INSERT INTO v2_group (id, user_id, title, prompt_version, created_at, updated_at) VALUES (?, ?, '朝の会', 'test', 1, 1)",
    id,
    userId,
  );
  for (const [position, characterId] of members.entries()) {
    await run(
      "INSERT INTO v2_group_member (id, group_id, character_id, position, created_at) VALUES (?, ?, ?, ?, 1)",
      `${id}-${characterId}`,
      id,
      characterId,
      position,
    );
  }
  await run(
    "INSERT INTO v2_group_message (id, group_id, turn, content, created_at) VALUES (?, ?, 1, ?, 5)",
    `${id}-message`,
    id,
    content,
  );
};

const get = async (query = "") => {
  const response = await handleHistoryRequest(
    new Request(`https://app.invalid/api/history${query}`),
  );
  return { status: response.status, body: await response.json() };
};
const items = async () => ((await get()).body as { items: HistoryItem[] }).items;
const hits = async (q: string) =>
  ((await get(`?q=${encodeURIComponent(q)}`)).body as { hits: HistoryHit[] }).hits;

beforeAll(async () => {
  persistRoot = await mkdtemp(join(tmpdir(), "api-history-test-"));
  local = await openLocalD1({ persistRoot });
  platform.env = { DB: local.d1 };
  for (const user of ["local", "other-user"]) {
    await run("INSERT OR IGNORE INTO user (id, email, created_at) VALUES (?, 'x@x', 1)", user);
  }
  await run(
    "INSERT INTO character (id, user_id, name, system_prompt, greeting, tags, created_at) VALUES ('history-a', 'local', 'さくら', 'sp', 'g', '[]', 1)",
  );
  await conversation("cafe", "local", "閉店まぎわのカフェで", 20);
  await message("m1", "cafe", 1, "<action>カップを置く</action>また、あのカフェで");
  await message("m2", "cafe", 2, "<dialogue>おやすみ</dialogue>");
  await message("m3", "cafe", 3, "消した枝のプラネタリウム", 0);
  // 返事が空白だけで終わった turn。会話画面は丸ごと隠す
  await conversation("failed", "local", "雨の日の相談", 10);
  await message("f1", "failed", 1, "傘を借りてもいい？", 1, "user");
  await message("f2", "failed", 1, "どうぞ");
  await message("f3", "failed", 2, "望遠鏡の話をしよう", 1, "user");
  await message("f4", "failed", 2, "\n\u3000");
  await conversation("tagged", "local", "札だけの会話", 5);
  await message("tag-old", "tagged", 1, "station action hero");
  for (const turn of [2, 3, 4, 5, 6]) {
    await message(`tag-only-${turn}`, "tagged", turn, "<action>微笑む</action>");
  }
  await conversation("theirs", "other-user", "よその会話", 30);
  await message("m4", "theirs", 1, "よそのカフェ");
  await group("room", "local", ["history-a", "gone"], "缶コーヒーを買ってきたよ");
  await group("empty-room", "local", ["gone"], "だれもいない");
  await group("their-room", "other-user", ["history-a"], "よそのコーヒー");
}, FRESH_LOCAL_D1_TIMEOUT_MS);

afterAll(async () => {
  await local.dispose();
  await rm(persistRoot, { recursive: true, force: true });
});

describe("GET /api/history", () => {
  it("自分の会話とグループを新しい順に返し、抜けた子は名前に出さない", async () => {
    const list = await items();
    expect(list.map((item) => item.id)).toEqual(["cafe", "failed", "tagged", "room", "empty-room"]);
    expect(list[0]).toMatchObject({
      names: "さくら",
      title: "閉店まぎわのカフェで",
      lastMessage: "おやすみ",
    });
    expect(list[3]).toMatchObject({ kind: "group", names: "さくら" });
    expect(list[4]).toMatchObject({ names: "", faces: [] });
  });

  // UTC では前日になる時刻を使い、日付が日本時間の開始日で決まることを見る
  it("名付けていない会話の名前は、キャラクター名と日本時間の開始日にする", async () => {
    const startedAt = Date.UTC(2026, 10, 30, 15);
    await run(
      "INSERT INTO v2_conversation (id, user_id, character_id, title, thread_id, prompt_version, created_at, updated_at) VALUES ('unnamed', 'local', 'history-a', '', 'unnamed', 'test', ?, 1)",
      startedAt,
    );
    // 発言の無い会話は一覧に出ないので、1 件だけ入れる
    await message("unnamed-1", "unnamed", 1, "こんばんは");
    try {
      expect((await items()).find((item) => item.id === "unnamed")).toMatchObject({
        title: "さくら 12月1日",
        storedTitle: "",
      });
    } finally {
      await run("DELETE FROM v2_message WHERE conversation_id = 'unnamed'");
      await run("DELETE FROM v2_conversation WHERE id = 'unnamed'");
    }
  });

  it("本文の中を探し、札を外した抜き書きを自分の分だけ返す", async () => {
    const found = await hits("カフェ");
    expect(found.map((hit) => hit.item.id)).toEqual(["cafe"]);
    expect(found[0]).toMatchObject({
      before: "カップを置く また、あの",
      match: "カフェ",
      after: "で",
    });
    expect((await hits("コーヒー")).map((hit) => hit.item.id)).toEqual(["room"]);
  });

  it("札の名前と表示していない枝には当たらない", async () => {
    expect(await hits("response")).toEqual([]);
    expect(await hits("プラネタリウム")).toEqual([]);
  });

  it("札の名前だけの当たりは新しい 5 件の枠を使い切らない", async () => {
    const found = await hits("action");
    expect(found.map((hit) => hit.item.id)).toEqual(["tagged"]);
    expect(found[0]?.match).toBe("action");
  });

  it("返事が空で終わった turn の発言には当たらず、返事のある turn の発言には当たる", async () => {
    expect(await hits("望遠鏡")).toEqual([]);
    expect((await hits("借りて")).map((hit) => hit.item.id)).toEqual(["failed"]);
  });

  it("LIKE の記号はそのままの字として探し、長い言葉も落ちない", async () => {
    expect(await hits("%")).toEqual([]);
    expect(await hits("あ".repeat(60))).toEqual([]);
  });

  it("空の言葉・長すぎる言葉・よそのサイトからの要求は断る", async () => {
    expect((await get("?q=%20")).status).toBe(400);
    expect((await get(`?q=${"a".repeat(201)}`)).status).toBe(400);
    const response = await handleHistoryRequest(
      new Request("https://app.invalid/api/history", {
        headers: { "sec-fetch-site": "cross-site" },
      }),
    );
    expect(response.status).toBe(403);
  });
});
