import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { characterTable } from "../../../src/schema/character";
import { userTable } from "../../../src/schema/user";

import { characterContentSchema } from "./character-version";
import {
  CharacterAlreadyCreatedError,
  CharacterIdTakenError,
  createCharacterOnce,
  listCharacterVersions,
  readCharacterDetail,
  updateCharacterWithVersion,
} from "./character-version-store";
import { ensureLocalUser } from "./local-user";
import { FRESH_LOCAL_D1_TIMEOUT_MS, openLocalD1, type LocalD1 } from "./test/local-d1";

const content = (name: string) =>
  characterContentSchema.parse({
    name,
    personality: "穏やかで、好奇心旺盛。",
    speechStyle: "簡潔な日本語で話す。",
    greeting: "こんにちは。",
  });

describe("createCharacterOnce", () => {
  let local: LocalD1;

  beforeAll(async () => {
    local = await openLocalD1();
    await ensureLocalUser(local.db);
  }, FRESH_LOCAL_D1_TIMEOUT_MS);

  afterAll(async () => {
    await local.dispose();
  });

  const rows = (id: string) =>
    local.db.select().from(characterTable).where(eq(characterTable.id, id));

  it("同じ ID の再送は 2 人目をつくらず、作った子を返す", async () => {
    const id = crypto.randomUUID();
    const first = await createCharacterOnce(local.db, "local", id, content("一度だけ"));
    const again = await createCharacterOnce(local.db, "local", id, content("一度だけ"));

    expect(again).toEqual(first);
    expect(again.id).toBe(id);
    expect(await rows(id)).toHaveLength(1);
    expect((await listCharacterVersions(local.db, id, "local"))?.versions).toHaveLength(1);
  });

  const nameOf = async (id: string) =>
    (await readCharacterDetail(local.db, id, "local"))?.content.name;
  const versionCount = async (id: string) =>
    (await listCharacterVersions(local.db, id, "local"))?.versions.length;

  it("間に別の画面で直した子へ最初の中身を送り直しても、直した中身と顔は戻らない", async () => {
    const id = crypto.randomUUID();
    const first = await createCharacterOnce(local.db, "local", id, content("直す前"));
    const edited = { ...content("別の画面で直した"), avatarRef: "avatars/edited.png" };
    await updateCharacterWithVersion(local.db, {
      id,
      userId: "local",
      expectedRevision: first.revision,
      content: edited,
    });

    await expect(
      createCharacterOnce(local.db, "local", id, content("直す前")),
    ).rejects.toBeInstanceOf(CharacterAlreadyCreatedError);
    expect((await readCharacterDetail(local.db, id, "local"))?.content).toMatchObject({
      name: "別の画面で直した",
      avatarRef: "avatars/edited.png",
    });
    expect(await versionCount(id)).toBe(2);
  });

  it("同じ下書きを開いた 2 つのタブの後の方は、先の子を上書きしない", async () => {
    const id = crypto.randomUUID();
    await createCharacterOnce(local.db, "local", id, content("1 つ目のタブ"));

    await expect(
      createCharacterOnce(local.db, "local", id, content("2 つ目のタブ")),
    ).rejects.toBeInstanceOf(CharacterAlreadyCreatedError);
    expect(await nameOf(id)).toBe("1 つ目のタブ");
    expect(await versionCount(id)).toBe(1);
  });

  it("中身の違う 2 回が同時に届いても、片方だけが作られる", async () => {
    const id = crypto.randomUUID();
    const results = await Promise.allSettled([
      createCharacterOnce(local.db, "local", id, content("同時の片方")),
      createCharacterOnce(local.db, "local", id, content("同時のもう片方")),
    ]);

    expect(results.map((result) => result.status).toSorted()).toEqual(["fulfilled", "rejected"]);
    const rejected = results.find((result) => result.status === "rejected");
    expect(rejected?.reason).toBeInstanceOf(CharacterAlreadyCreatedError);
    expect(await rows(id)).toHaveLength(1);
    expect(await versionCount(id)).toBe(1);
  });

  it("同じ ID が同時に届いても 1 人だけになる", async () => {
    const id = crypto.randomUUID();
    const results = await Promise.all([
      createCharacterOnce(local.db, "local", id, content("同時")),
      createCharacterOnce(local.db, "local", id, content("同時")),
    ]);

    expect(results.map((result) => result.id)).toEqual([id, id]);
    expect(await rows(id)).toHaveLength(1);
  });

  it("他人の ID は中身を返さず断り、書き換えない", async () => {
    const id = crypto.randomUUID();
    const other = crypto.randomUUID();
    await local.db
      .insert(userTable)
      .values({ id: other, email: `${other}@example.invalid`, createdAt: Date.now() });
    await createCharacterOnce(local.db, other, id, content("他人の子"));

    await expect(
      createCharacterOnce(local.db, "local", id, content("横取り")),
    ).rejects.toBeInstanceOf(CharacterIdTakenError);
    expect((await rows(id)).map((row) => row.name)).toEqual(["他人の子"]);
  });
});
