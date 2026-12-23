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

const message = (id: string, conversationId: string, turn: number, content: string, active = 1) =>
  run(
    "INSERT INTO v2_message (id, conversation_id, turn, role, content, active, created_at) VALUES (?, ?, ?, 'assistant', ?, ?, ?)",
    id,
    conversationId,
    turn,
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
    expect(list.map((item) => item.id)).toEqual(["cafe", "room", "empty-room"]);
    expect(list[0]).toMatchObject({
      names: "さくら",
      title: "閉店まぎわのカフェで",
      lastMessage: "おやすみ",
    });
    expect(list[1]).toMatchObject({ kind: "group", names: "さくら" });
    expect(list[2]).toMatchObject({ names: "", faces: [] });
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
    expect(await hits("action")).toEqual([]);
    expect(await hits("プラネタリウム")).toEqual([]);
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
