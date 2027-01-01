// @vitest-environment node
// プロフィールの名前の下の「ひとこと」を、編集画面の保存先から読む。
import { createCharacterWithVersion, createDb, ensureLocalUser } from "@v2/db";
import { characterContentSchema } from "@v2/db/character-version";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { openLocalD1, type LocalD1 } from "../../../../packages/db/src/test/local-d1";

import { readProfileData } from "./character-data.server";

let local: LocalD1;

vi.mock("./platform", () => ({ getPlatform: async () => ({ env: { DB: local.d1 } }) }));

beforeAll(async () => {
  local = await openLocalD1();
  await ensureLocalUser(createDb(local.d1));
}, 180_000);
afterAll(async () => {
  await local?.dispose();
});

const profileOf = async (tagline: string) => {
  const content = characterContentSchema.parse({
    name: "案内役",
    tagline,
    personality: "旅の案内人",
    speechStyle: "丁寧に話す",
    greeting: "こんにちは。",
    tags: ["旅", "朝"],
  });
  const created = await createCharacterWithVersion(createDb(local.d1), "local", content);
  return (await readProfileData(created.id))?.character;
};

describe("プロフィールのひとこと", () => {
  it("編集で入れた子はそれを出し、札は全部残す", async () => {
    expect(await profileOf("駅前の案内役")).toMatchObject({
      headline: "駅前の案内役",
      tags: ["旅", "朝"],
    });
  });

  it("入れていない子は 1 つ目の札を出す", async () => {
    expect(await profileOf("")).toMatchObject({ headline: "旅", tags: ["朝"] });
  });
});
