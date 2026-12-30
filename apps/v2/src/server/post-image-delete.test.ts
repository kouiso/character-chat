// @vitest-environment node
// キャラ削除とアカウント削除で、つぶやきの写真の実体も消える。保存先は手元の身代わり。
import { createDb, deleteAccountCascade, deleteCharacterCascade, insertPost } from "@v2/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { openLocalD1, type LocalD1 } from "../../../../packages/db/src/test/local-d1";

import { deleteExternalCopies, ExternalDeleteError } from "./external-delete";

const suffix = crypto.randomUUID();
const me = `img-me-${suffix}`;
const other = `img-other-${suffix}`;
const mine = `img-mine-${suffix}`;
const theirs = `img-theirs-${suffix}`;

describe("つぶやきの写真の削除", () => {
  let local: LocalD1;
  const stored = new Set<string>();
  let failing = false;
  const env = {
    BUCKET: {
      delete: async (key: string) => {
        if (failing) throw new Error("synthetic storage failure");
        stored.delete(key);
      },
    },
  } as unknown as Cloudflare.Env;
  const removeCopies = (payload: Parameters<typeof deleteExternalCopies>[1]) =>
    deleteExternalCopies(env, payload);

  const post = async (userId: string, characterId: string) => {
    const imageKey = `post/${userId}/${characterId}.png`;
    await insertPost(createDb(local.d1), {
      userId,
      characterId,
      id: `${userId}:${characterId}`,
      body: "b",
      imageKey,
      createdAt: 1,
    });
    stored.add(imageKey);
    return imageKey;
  };

  beforeAll(async () => {
    local = await openLocalD1();
    for (const [userId, characterId] of [
      [me, mine],
      [other, theirs],
    ]) {
      await local.d1
        .prepare("INSERT INTO user (id, email, created_at) VALUES (?, ?, 0)")
        .bind(userId, `${userId}@example.invalid`)
        .run();
      await local.d1
        .prepare(
          `INSERT INTO character (id, user_id, name, system_prompt, greeting, tags, created_at)
           VALUES (?, ?, 'n', 's', 'g', '[]', 9999999999999)`,
        )
        .bind(characterId, userId)
        .run();
    }
  }, 300_000);
  afterAll(() => local.dispose());

  it("消せない時は行を残し、やり直すと写真が消える。別の人の写真は残る", async () => {
    await post(me, mine);
    const onTheirs = await post(me, theirs);
    const others = await post(other, theirs);

    failing = true;
    await expect(deleteCharacterCascade(local.d1, mine, me, removeCopies)).rejects.toBeInstanceOf(
      ExternalDeleteError,
    );
    failing = false;
    await deleteCharacterCascade(local.d1, mine, me, removeCopies);
    expect([...stored].sort()).toEqual([onTheirs, others].sort());

    await deleteAccountCascade(local.d1, [me], removeCopies);
    expect([...stored]).toEqual([others]);
  });
});
