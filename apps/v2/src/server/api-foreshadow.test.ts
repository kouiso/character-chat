// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { openLocalD1, type LocalD1 } from "../../../../packages/db/src/test/local-d1";

const mocks = vi.hoisted(() => ({ d1: undefined as D1Database | undefined }));

vi.mock("./platform", () => ({
  getPlatform: vi.fn(async () => ({ env: { DB: mocks.d1 } })),
}));

const {
  handleForeshadowCreate,
  handleForeshadowDelete,
  handleForeshadowList,
  handleForeshadowUpdate,
} = await import("./api-foreshadow");
const { LOCAL_USER_ID } = await import("./identity");

const request = (body: unknown) =>
  new Request("https://example.com/api/foreshadows", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

const value = { hint: "古い手紙", condition: "利用者が約束に触れた時", reveal: "手紙の差出人は姉" };

const foreshadowBodySchema = z.object({
  foreshadow: z.object({
    id: z.string(),
    hint: z.string(),
    ord: z.number(),
    updatedAt: z.number(),
  }),
});
const listBodySchema = z.object({ foreshadows: z.array(z.object({ id: z.string() })) });
const errorBodySchema = z.object({ code: z.string() });

describe("伏線 API", () => {
  let local: LocalD1;
  let storyId: string;
  let otherStoryId: string;
  const otherUser = `fs-api-other-${crypto.randomUUID()}`;
  const characterId = `fs-api-char-${crypto.randomUUID()}`;

  beforeEach(async () => {
    local = await openLocalD1();
    mocks.d1 = local.d1;
    storyId = `fs-api-story-${crypto.randomUUID()}`;
    otherStoryId = `fs-api-story-other-${crypto.randomUUID()}`;
    const now = Date.now();
    await local.d1
      .prepare("INSERT OR IGNORE INTO user (id, email, created_at) VALUES (?, ?, ?)")
      .bind(LOCAL_USER_ID, `${LOCAL_USER_ID}@test`, now)
      .run();
    await local.d1
      .prepare("INSERT INTO user (id, email, created_at) VALUES (?, ?, ?)")
      .bind(otherUser, `${otherUser}@test`, now)
      .run();
    await local.d1
      .prepare(
        "INSERT INTO character (id, user_id, name, system_prompt, greeting, tags, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .bind(characterId, LOCAL_USER_ID, characterId, "test", "hi", "[]", now)
      .run();
    for (const [id, userId] of [
      [storyId, LOCAL_USER_ID],
      [otherStoryId, otherUser],
    ] as const) {
      await local.d1
        .prepare(
          "INSERT INTO v2_story (id, user_id, character_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
        )
        .bind(id, userId, characterId, "t", now, now)
        .run();
    }
  }, 300_000);

  afterEach(async () => {
    try {
      await local.d1.prepare("DELETE FROM v2_story WHERE character_id = ?").bind(characterId).run();
      await local.d1.prepare("DELETE FROM character WHERE id = ?").bind(characterId).run();
      await local.d1.prepare("DELETE FROM user WHERE id = ?").bind(otherUser).run();
    } finally {
      mocks.d1 = undefined;
      await local.dispose();
    }
  });

  it("追加・一覧・更新・削除できる", async () => {
    const created = await handleForeshadowCreate(storyId, request(value));
    expect(created.status).toBe(201);
    const { foreshadow } = foreshadowBodySchema.parse(await created.json());
    expect(foreshadow).toMatchObject({ hint: "古い手紙", ord: 0 });

    const listed = listBodySchema.parse(await (await handleForeshadowList(storyId)).json());
    expect(listed.foreshadows.map((row) => row.id)).toEqual([foreshadow.id]);

    const updated = await handleForeshadowUpdate(
      storyId,
      foreshadow.id,
      request({ ...value, hint: "新しい手紙", expectedUpdatedAt: foreshadow.updatedAt }),
    );
    expect(updated.status).toBe(200);
    const updatedBody = foreshadowBodySchema.parse(await updated.json()).foreshadow;
    expect(updatedBody.hint).toBe("新しい手紙");

    const stale = await handleForeshadowUpdate(
      storyId,
      foreshadow.id,
      request({ ...value, expectedUpdatedAt: foreshadow.updatedAt }),
    );
    expect(stale.status).toBe(409);
    expect(errorBodySchema.parse(await stale.json()).code).toBe("conflict");

    const noToken = await handleForeshadowDelete(storyId, foreshadow.id, request({}));
    expect(noToken.status).toBe(422);
    // トークンの無い更新は、古い画面の保存が別の編集を上書きしないよう受け付けない。
    const updateNoToken = await handleForeshadowUpdate(storyId, foreshadow.id, request(value));
    expect(updateNoToken.status).toBe(422);
    const current = updatedBody;
    const deleted = await handleForeshadowDelete(
      storyId,
      foreshadow.id,
      request({ expectedUpdatedAt: current.updatedAt }),
    );
    expect(deleted.status).toBe(200);
    expect(
      listBodySchema.parse(await (await handleForeshadowList(storyId)).json()).foreshadows,
    ).toEqual([]);
  });

  it("不正な本文は 422、上限超過は 409", async () => {
    const bad = await handleForeshadowCreate(storyId, request({ ...value, hint: "" }));
    expect(bad.status).toBe(422);
    const missing = await handleForeshadowCreate(storyId, request({ hint: "x" }));
    expect(missing.status).toBe(422);
    for (let index = 0; index < 20; index += 1) {
      expect((await handleForeshadowCreate(storyId, request(value))).status).toBe(201);
    }
    const over = await handleForeshadowCreate(storyId, request(value));
    expect(over.status).toBe(409);
    expect(errorBodySchema.parse(await over.json()).code).toBe("limit_reached");
  });

  it("他人のストーリーと存在しないストーリーは 404 で、他人の伏線を直せない", async () => {
    for (const id of [otherStoryId, "no-such-story"]) {
      expect((await handleForeshadowList(id)).status).toBe(404);
      expect((await handleForeshadowCreate(id, request(value))).status).toBe(404);
    }
    const theirs = await local.d1
      .prepare(
        "INSERT INTO v2_foreshadow (id, story_id, hint, condition, reveal, ord, created_at, updated_at) VALUES ('fs-theirs', ?, 'h', 'c', 'r', 0, 1, 1)",
      )
      .bind(otherStoryId)
      .run();
    expect(theirs.success).toBe(true);
    expect(
      (
        await handleForeshadowUpdate(
          storyId,
          "fs-theirs",
          request({ ...value, expectedUpdatedAt: 1 }),
        )
      ).status,
    ).toBe(404);
    expect(
      (await handleForeshadowDelete(storyId, "fs-theirs", request({ expectedUpdatedAt: 1 })))
        .status,
    ).toBe(404);
    const row = await local.d1
      .prepare("SELECT hint FROM v2_foreshadow WHERE id = 'fs-theirs'")
      .first<{ hint: string }>();
    expect(row?.hint).toBe("h");
  });

  it.each(["hint", "condition", "reveal"])(
    "%s が 18 歳未満を思わせる伏線は追加も編集もできない",
    async (field) => {
      const bad = { ...value, [field]: "17歳" };
      expect((await handleForeshadowCreate(storyId, request(bad))).status).toBe(422);
      const created = await handleForeshadowCreate(storyId, request(value));
      const { foreshadow } = foreshadowBodySchema.parse(await created.json());
      const updated = await handleForeshadowUpdate(
        storyId,
        foreshadow.id,
        request({ ...bad, expectedUpdatedAt: foreshadow.updatedAt }),
      );
      expect(updated.status).toBe(422);
      const listed = listBodySchema.parse(await (await handleForeshadowList(storyId)).json());
      expect(listed.foreshadows).toHaveLength(1);
    },
  );
});
