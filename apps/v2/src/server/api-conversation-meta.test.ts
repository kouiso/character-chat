// @vitest-environment node
// #305/#172: 会話の名前と「ふたりの関係」の API。持ち主の絞り込み、入力の検証、
// 保存した値が一覧と開き直しに出ることを、本物の SQL で確かめる。
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  FRESH_LOCAL_D1_TIMEOUT_MS,
  openLocalD1,
  type LocalD1,
} from "../../../../packages/db/src/test/local-d1";
import { createCharacterWithVersion } from "../../../../packages/db/src/character-version-store";
import { characterContentSchema } from "../../../../packages/db/src/character-version";
import { listConversations } from "../../../../packages/db/src/legacy-migration";
import { ensureLocalUser } from "../../../../packages/db/src/local-user";
import { v2ConversationTable, v2MessageTable } from "../../../../packages/db/src/v2-schema";

const platform = vi.hoisted(() => ({ env: {} as Record<string, unknown> }));

vi.mock("./platform", () => ({
  getPlatform: async () => ({ env: platform.env }),
}));

const { handleConversationMetaRead, handleConversationMetaPatch } =
  await import("./api-conversation-meta");

const url = "http://localhost/api/chat/x/conversation?conversationId=";
let characterId = "";

const patch = (body: unknown, conversationId = "conv-1", character = characterId) =>
  handleConversationMetaPatch(
    character,
    new Request(`${url}${conversationId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );

const read = (conversationId = "conv-1", character = characterId) =>
  handleConversationMetaRead(character, new Request(`${url}${conversationId}`));

describe("/api/chat/:id/conversation の名前と関係", () => {
  let local: LocalD1;
  let persistRoot: string;

  beforeAll(async () => {
    persistRoot = await mkdtemp(join(tmpdir(), "api-conversation-meta-test-"));
    local = await openLocalD1({ persistRoot });
    await ensureLocalUser(local.db);
    platform.env = { DB: local.d1 };
    const character = await createCharacterWithVersion(
      local.db,
      "local",
      characterContentSchema.parse({
        name: "紬",
        personality: "穏やか。",
        speechStyle: "簡潔な日本語。",
        greeting: "こんにちは。",
        privateNotes: "メモ。",
      }),
    );
    characterId = character.id;
  }, FRESH_LOCAL_D1_TIMEOUT_MS);

  afterAll(async () => {
    await local.dispose();
    await rm(persistRoot, { recursive: true, force: true });
  });

  beforeEach(async () => {
    await local.db.delete(v2MessageTable);
    await local.db.delete(v2ConversationTable);
    const base = {
      characterId,
      promptVersion: "test",
      createdAt: 1_000,
      updatedAt: 2_000,
    };
    await local.db.insert(v2ConversationTable).values([
      { ...base, id: "conv-1", userId: "local", threadId: "conv-1" },
      { ...base, id: "conv-other", userId: "someone", threadId: "conv-other" },
    ]);
    await local.db.insert(v2MessageTable).values({
      id: "m-1",
      conversationId: "conv-1",
      turn: 1,
      role: "user",
      content: "こんにちは",
      createdAt: 1_000,
    });
  });

  it("保存した名前と関係が、開き直しと一覧の読み出しに出る。更新の時刻は動かさない", async () => {
    expect((await patch({ title: "朝の散歩" })).status).toBe(200);
    expect((await patch({ relation: "となりの部屋の住人" })).status).toBe(200);
    await expect((await read()).json()).resolves.toEqual({
      title: "朝の散歩",
      relation: "となりの部屋の住人",
      createdAt: 1_000,
      imageCount: 0,
    });
    const [row] = await listConversations(local.db, "local");
    expect(row).toMatchObject({ title: "朝の散歩", createdAt: 1_000, updatedAt: 2_000 });
  });

  it.each([
    ["空", "", "無題の会話"],
    ["空白だけ", " 　 ", "無題の会話"],
    ["改行入り", "朝の\r\n散歩\nの話", "朝の 散歩 の話"],
    ["200 字ちょうど", "あ".repeat(200), "あ".repeat(200)],
  ])("名前が%sでも壊れず保存できる", async (_label, input, saved) => {
    const response = await patch({ title: input });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ title: saved });
    // 返事の値だけでは、保存されたかどうかは分からない
    await expect((await read()).json()).resolves.toMatchObject({ title: saved });
  });

  it("null は名付ける前へ戻し、関係の空は「決めない」になる", async () => {
    await patch({ title: "朝の散歩" });
    await patch({ relation: "友だち" });
    await patch({ title: null });
    await patch({ relation: "" });
    await expect((await read()).json()).resolves.toMatchObject({ title: "", relation: "" });
  });

  it.each([
    ["201 字の名前", { title: "あ".repeat(201) }],
    ["301 字の関係", { relation: "あ".repeat(301) }],
    ["中身なし", {}],
    ["知らない項目", { userId: "someone" }],
    ["文字でない値", { title: 1 }],
  ])("%sは 400 で、保存しない", async (_label, body) => {
    expect((await patch(body)).status).toBe(400);
    await expect((await read()).json()).resolves.toMatchObject({ title: "", relation: "" });
  });

  it("他の利用者の会話と、別のキャラからは読み書きできない", async () => {
    expect((await read("conv-other")).status).toBe(404);
    expect((await patch({ title: "x" }, "conv-other")).status).toBe(404);
    expect((await read("conv-1", "char-other")).status).toBe(404);
    expect((await patch({ title: "x" }, "conv-1", "char-other")).status).toBe(404);
    const rows = await local.db.select().from(v2ConversationTable);
    expect(rows.map((row) => row.title)).toEqual(["", ""]);
  });

  it("18 歳未満を思わせる関係は 422 で、保存しない", async () => {
    const response = await patch({ relation: "17歳の後輩" });
    expect(response.status).toBe(422);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    await expect((await read()).json()).resolves.toMatchObject({ relation: "" });
  });
});
