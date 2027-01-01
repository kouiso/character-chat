// @vitest-environment node
// 公式の子のコピーは、いま使っている版と、絵の見た目の設定を引き継ぐ。
import {
  createCharacterWithVersion,
  createDb,
  ensureLocalUser,
  restoreCharacterVersion,
  updateCharacterWithVersion,
} from "@v2/db";
import { characterContentSchema } from "@v2/db/character-version";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { openLocalD1, type LocalD1 } from "../../../../packages/db/src/test/local-d1";

import { handleCatalogFork } from "./api-publish";
import { readCharacterVisual } from "./image-generation";

let local: LocalD1;

vi.mock("./platform", () => ({ getPlatform: async () => ({ env: { DB: local.d1 } }) }));

beforeAll(async () => {
  local = await openLocalD1();
  await ensureLocalUser(createDb(local.d1));
}, 180_000);
afterAll(async () => {
  await local?.dispose();
});

const content = (personality: string) =>
  characterContentSchema.parse({
    name: "案内役",
    personality,
    speechStyle: "丁寧に話す",
    greeting: "こんにちは。",
  });

const official = async () => {
  const created = await createCharacterWithVersion(createDb(local.d1), "local", content("朝型"));
  await local.d1
    .prepare("UPDATE character SET is_official = 1 WHERE id = ?")
    .bind(created.id)
    .run();
  return created;
};

const fork = async (id: string) => {
  const response = await handleCatalogFork(id);
  expect(response.status).toBe(201);
  return z.object({ id: z.string() }).parse(await response.json()).id;
};

const copiedContent = async (id: string) => {
  const row = await local.d1
    .prepare("SELECT content_json FROM character_version WHERE character_id = ?")
    .bind(id)
    .first<{ content_json: string }>();
  return z.object({ personality: z.string() }).parse(JSON.parse(row?.content_json ?? "null"));
};

describe("公式の子のコピー", () => {
  it("前の版に戻した後は、戻した版を写す", async () => {
    const db = createDb(local.d1);
    const created = await official();
    const updated = await updateCharacterWithVersion(db, {
      id: created.id,
      userId: "local",
      content: content("夜型"),
      expectedRevision: created.revision,
    });
    await restoreCharacterVersion(db, {
      id: created.id,
      userId: "local",
      versionId: created.versionId,
      expectedRevision: updated?.revision ?? 0,
    });

    expect(await copiedContent(await fork(created.id))).toMatchObject({ personality: "朝型" });
  });

  it("いまの版が指されていなければ、今の形から組み立てる", async () => {
    const created = await official();
    await local.d1
      .prepare("UPDATE character SET current_version_id = NULL, system_prompt = ? WHERE id = ?")
      .bind("案内役です。", created.id)
      .run();

    expect(await copiedContent(await fork(created.id))).toMatchObject({
      personality: "案内役です。",
    });
  });

  it("絵の見た目の設定を写す", async () => {
    const created = await official();
    await local.d1
      .prepare(
        "UPDATE character SET visual_prompt = ?, image_meta = ?, lora_model = ?, " +
          "lora_weight = ?, lora_trigger_prompt = ? WHERE id = ?",
      )
      .bind(
        "silver hair, blue eyes",
        JSON.stringify({ appearance: "silver hair", artStyle: "anime" }),
        "model:1",
        0.7,
        "guide girl",
        created.id,
      )
      .run();

    const copy = await fork(created.id);

    expect(await readCharacterVisual(local.d1, copy)).toEqual(
      await readCharacterVisual(local.d1, created.id),
    );
  });
});
