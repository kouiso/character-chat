// @vitest-environment node
import { addLoreEntry } from "@v2/db";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { openLocalD1, type LocalD1 } from "../../../../packages/db/src/test/local-d1";

const mocks = vi.hoisted(() => ({ d1: undefined as D1Database | undefined }));

vi.mock("./platform", () => ({
  getPlatform: vi.fn(async () => ({ env: { DB: mocks.d1 } })),
}));

const { handleLoreCreate, handleLoreDelete, handleLoreList, handleLoreUpdate } =
  await import("./api-lore");
const { LOCAL_USER_ID } = await import("./identity");

const request = (body: unknown) =>
  new Request("https://example.com/api/lore", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

const entryBodySchema = z.object({
  entry: z.object({
    id: z.string(),
    keyword: z.string(),
    content: z.string(),
    updatedAt: z.number(),
  }),
});
const listBodySchema = z.object({
  entries: z.array(z.object({ id: z.string(), keyword: z.string(), content: z.string() })),
});
const errorBodySchema = z.object({ code: z.string() });

describe("資料 API", () => {
  let local: LocalD1;
  let characterId: string;
  let otherCharacterId: string;
  const otherUser = `lore-api-other-${crypto.randomUUID()}`;

  beforeEach(async () => {
    local = await openLocalD1();
    mocks.d1 = local.d1;
    characterId = `lore-api-char-${crypto.randomUUID()}`;
    otherCharacterId = `lore-api-other-char-${crypto.randomUUID()}`;
    const now = Date.now();
    await local.d1
      .prepare("INSERT OR IGNORE INTO user (id, email, created_at) VALUES (?, ?, ?)")
      .bind(LOCAL_USER_ID, `${LOCAL_USER_ID}@test`, now)
      .run();
    await local.d1
      .prepare("INSERT INTO user (id, email, created_at) VALUES (?, ?, ?)")
      .bind(otherUser, `${otherUser}@test`, now)
      .run();
    for (const id of [characterId, otherCharacterId]) {
      await local.d1
        .prepare(
          "INSERT INTO character (id, user_id, name, system_prompt, greeting, tags, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(id, id === otherCharacterId ? otherUser : LOCAL_USER_ID, id, "test", "hi", "[]", now)
        .run();
    }
  }, 300_000);

  afterEach(async () => {
    try {
      for (const id of [characterId, otherCharacterId]) {
        await local.d1.prepare("DELETE FROM character WHERE id = ?").bind(id).run();
      }
      await local.d1.prepare("DELETE FROM user WHERE id = ?").bind(otherUser).run();
    } finally {
      mocks.d1 = undefined;
      await local.dispose();
    }
  });

  it("追加・一覧・更新・削除できる", async () => {
    const created = await handleLoreCreate(
      characterId,
      request({ keyword: "王都", content: "首都" }),
    );
    expect(created.status).toBe(201);
    const createdBody = entryBodySchema.parse(await created.json());
    expect(createdBody.entry).toMatchObject({ keyword: "王都", content: "首都" });

    const listed = await handleLoreList(characterId);
    const listBody = listBodySchema.parse(await listed.json());
    expect(listed.status).toBe(200);
    expect(listBody.entries.map((entry) => entry.keyword)).toEqual(["王都"]);

    const updated = await handleLoreUpdate(
      characterId,
      createdBody.entry.id,
      request({ keyword: "王都", content: "城壁の都" }),
    );
    expect(updated.status).toBe(200);
    const updatedBody = entryBodySchema.parse(await updated.json());
    expect(updatedBody.entry.content).toBe("城壁の都");

    const deleted = await handleLoreDelete(
      characterId,
      createdBody.entry.id,
      request({ expectedUpdatedAt: updatedBody.entry.updatedAt }),
    );
    expect(deleted.status).toBe(200);
    expect((await handleLoreList(characterId)).status).toBe(200);
    const afterDelete = listBodySchema.parse(await (await handleLoreList(characterId)).json());
    expect(afterDelete.entries).toEqual([]);
  });

  it("更新時の版が古ければ conflict を返す", async () => {
    const created = await handleLoreCreate(
      characterId,
      request({ keyword: "王都", content: "古い本文" }),
    );
    const createdBody = entryBodySchema.parse(await created.json());
    const first = await handleLoreUpdate(
      characterId,
      createdBody.entry.id,
      request({
        keyword: "王都",
        content: "新しい本文",
        expectedUpdatedAt: createdBody.entry.updatedAt,
      }),
    );
    expect(first.status).toBe(200);
    const stale = await handleLoreUpdate(
      characterId,
      createdBody.entry.id,
      request({
        keyword: "王都",
        content: "古い版からの本文",
        expectedUpdatedAt: createdBody.entry.updatedAt,
      }),
    );
    expect(stale.status).toBe(409);
    expect(errorBodySchema.parse(await stale.json()).code).toBe("conflict");
  });

  it("削除時の版が古ければ conflict を返し、最新版なら消せる", async () => {
    const created = await handleLoreCreate(
      characterId,
      request({ keyword: "港", content: "古い本文" }),
    );
    const createdBody = entryBodySchema.parse(await created.json());
    const updated = await handleLoreUpdate(
      characterId,
      createdBody.entry.id,
      request({
        keyword: "港",
        content: "新しい本文",
        expectedUpdatedAt: createdBody.entry.updatedAt,
      }),
    );
    const updatedBody = entryBodySchema.parse(await updated.json());
    const stale = await handleLoreDelete(
      characterId,
      createdBody.entry.id,
      request({ expectedUpdatedAt: createdBody.entry.updatedAt }),
    );
    expect(stale.status).toBe(409);
    expect(errorBodySchema.parse(await stale.json()).code).toBe("conflict");
    const deleted = await handleLoreDelete(
      characterId,
      createdBody.entry.id,
      request({ expectedUpdatedAt: updatedBody.entry.updatedAt }),
    );
    expect(deleted.status).toBe(200);
  });

  it("削除の版指定がなければ invalid を返す", async () => {
    const response = await handleLoreDelete(
      characterId,
      `missing-${crypto.randomUUID()}`,
      request({}),
    );
    expect(response.status).toBe(422);
    expect(errorBodySchema.parse(await response.json()).code).toBe("invalid");
  });

  it("入力不正は invalid、重複は duplicate_keyword で返る", async () => {
    for (const body of [
      { keyword: "", content: "x" },
      { keyword: "x", content: "" },
      { keyword: "あ".repeat(41), content: "x" },
      { keyword: "x", content: "あ".repeat(801) },
    ]) {
      const response = await handleLoreCreate(characterId, request(body));
      expect(response.status).toBe(422);
      const errorBody = errorBodySchema.parse(await response.json());
      expect(errorBody.code).toBe("invalid");
    }

    await handleLoreCreate(characterId, request({ keyword: "魔剣", content: "1" }));
    const duplicate = await handleLoreCreate(
      characterId,
      request({ keyword: "魔剣", content: "2" }),
    );
    expect(duplicate.status).toBe(409);
    const duplicateBody = errorBodySchema.parse(await duplicate.json());
    expect(duplicateBody.code).toBe("duplicate_keyword");
  });

  it("expectedUpdatedAt が数値でなければ invalid を返す", async () => {
    const created = await handleLoreCreate(
      characterId,
      request({ keyword: "王都", content: "首都" }),
    );
    const createdBody = entryBodySchema.parse(await created.json());
    const response = await handleLoreUpdate(
      characterId,
      createdBody.entry.id,
      request({ keyword: "王都", content: "城壁の都", expectedUpdatedAt: "abc" }),
    );
    expect(response.status).toBe(422);
    expect(errorBodySchema.parse(await response.json()).code).toBe("invalid");
  });

  it("存在しない・見られないキャラは404", async () => {
    expect((await handleLoreList(`missing-${crypto.randomUUID()}`)).status).toBe(404);
    expect(
      (await handleLoreCreate(otherCharacterId, request({ keyword: "x", content: "x" }))).status,
    ).toBe(404);
    expect((await handleLoreList(otherCharacterId)).status).toBe(404);
  });

  it("他人・別キャラの資料は読めず更新削除も404", async () => {
    const foreign = await addLoreEntry(local.db, {
      scope: { userId: otherUser, characterId },
      keyword: "他人語",
      content: "他人の本文",
    });
    const otherCharacter = await addLoreEntry(local.db, {
      scope: { userId: LOCAL_USER_ID, characterId: otherCharacterId },
      keyword: "別キャラ語",
      content: "別キャラ",
    });

    const listed = listBodySchema.parse(await (await handleLoreList(characterId)).json());
    expect(listed.entries).toEqual([]);
    for (const [id, body] of [
      [foreign.id, { keyword: "上書き", content: "x" }],
      [otherCharacter.id, { keyword: "上書き", content: "x" }],
    ] as const) {
      expect((await handleLoreUpdate(characterId, id, request(body))).status).toBe(404);
      expect(
        (await handleLoreDelete(characterId, id, request({ expectedUpdatedAt: 1 }))).status,
      ).toBe(404);
    }
  });

  it("18 歳未満を思わせる資料は追加できない", async () => {
    const response = await handleLoreCreate(
      characterId,
      request({ keyword: "年", content: "17歳" }),
    );
    expect(response.status).toBe(422);
    const list = listBodySchema.parse(await (await handleLoreList(characterId)).json());
    expect(list.entries).toHaveLength(0);
  });

  it("18 歳未満を思わせる内容へは書き換えられない", async () => {
    const created = await handleLoreCreate(
      characterId,
      request({ keyword: "王都", content: "首都" }),
    );
    const createdBody = entryBodySchema.parse(await created.json());
    const response = await handleLoreUpdate(
      characterId,
      createdBody.entry.id,
      request({ keyword: "王都", content: "17歳" }),
    );
    expect(response.status).toBe(422);
    const list = listBodySchema.parse(await (await handleLoreList(characterId)).json());
    expect(list.entries.map((entry) => entry.content)).toEqual(["首都"]);
  });
});
