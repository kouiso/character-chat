// @vitest-environment node
// 注記 1: 編集画面でつくった子の見た目が、画像の指示まで届く。
import {
  createCharacterWithVersion,
  createDb,
  ensureLocalUser,
  updateCharacterWithVersion,
} from "@v2/db";
import { characterContentSchema } from "@v2/db/character-version";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { openLocalD1, type LocalD1 } from "../../../../packages/db/src/test/local-d1";

import { buildImagePrompt, readCharacterVisual } from "./image-generation";

const content = characterContentSchema.parse({
  name: "案内役",
  personality: "旅の案内人",
  speechStyle: "丁寧に話す",
  greeting: "こんにちは。",
  lookHair: "brown",
});

let local: LocalD1;

beforeAll(async () => {
  local = await openLocalD1();
  await ensureLocalUser(createDb(local.d1));
}, 180_000);
afterAll(async () => {
  await local?.dispose();
});

describe("「絵の見た目」", () => {
  it("つくった子の画像の指示に入り、空にすると消える", async () => {
    const db = createDb(local.d1);
    const created = await createCharacterWithVersion(db, "local", content);
    const visual = await readCharacterVisual(local.d1, created.id);
    expect(buildImagePrompt(visual, [], "conversation", 1).prompt).toContain("brown hair");

    await updateCharacterWithVersion(db, {
      id: created.id,
      userId: "local",
      expectedRevision: 1,
      content: { ...content, lookHair: "" },
    });
    expect((await readCharacterVisual(local.d1, created.id)).visualPrompt).toBeNull();
  });
});
