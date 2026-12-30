// キャラ削除とアカウント削除で、つぶやき・「見たよ」・日記が残らないことを確かめる。
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { deleteAccountCascade, deleteCharacterCascade } from "./delete-cascade";
import { insertDiary, insertPost, markPostSeen } from "./post-store";
import { FRESH_LOCAL_D1_TIMEOUT_MS, openLocalD1, type LocalD1 } from "./test/local-d1";

describe("削除とつぶやき・日記", () => {
  let local: LocalD1;
  let persistRoot: string | undefined;

  beforeAll(async () => {
    persistRoot = await mkdtemp(join(tmpdir(), "cascade-post-"));
    local = await openLocalD1({ persistRoot });
  }, FRESH_LOCAL_D1_TIMEOUT_MS);

  afterAll(async () => {
    await local?.dispose();
    if (persistRoot) await rm(persistRoot, { recursive: true, force: true });
  });

  const seed = async (userId: string, characterId: string) => {
    const scope = { userId, characterId };
    const id = `${userId}:${characterId}`;
    await insertPost(local.db, { ...scope, id, body: "b", imageKey: `${id}.png`, createdAt: 1 });
    await markPostSeen(local.db, scope, id, 2);
    await insertDiary(local.db, {
      ...scope,
      day: "2026-11-06",
      body: "b",
      inner: "",
      conversationId: null,
      createdAt: 1,
    });
  };
  const addCharacter = async (userId: string, characterId: string) => {
    await local.d1
      .prepare("INSERT OR IGNORE INTO user (id, email, created_at) VALUES (?, ?, 0)")
      .bind(userId, `${userId}@example.invalid`)
      .run();
    await local.d1
      .prepare(
        `INSERT INTO character (id, user_id, name, system_prompt, greeting, tags, created_at)
         VALUES (?, ?, 'n', 's', 'g', '[]', 1)`,
      )
      .bind(characterId, userId)
      .run();
  };
  const remaining = async () => {
    const rows = await local.d1
      .prepare(
        `SELECT 'post' t, id k FROM v2_post
         UNION ALL SELECT 'seen', post_id FROM v2_post_seen
         UNION ALL SELECT 'diary', user_id || ':' || character_id FROM v2_diary
         ORDER BY 1, 2`,
      )
      .all<{ t: string; k: string }>();
    return rows.results.map((row) => `${row.t} ${row.k}`);
  };

  it("キャラ削除はその子の 3 表と写真の鍵だけを消し、アカウント削除は本人あての残りも消す", async () => {
    await addCharacter("u1", "c1");
    await addCharacter("u2", "c2");
    await seed("u1", "c1");
    await seed("u1", "c2");
    await seed("u2", "c2");

    const result = await deleteCharacterCascade(local.d1, "c1", "u1");
    expect(result.ok && result.r2Keys).toEqual(["u1:c1.png"]);
    expect(await remaining()).toEqual([
      "diary u1:c2",
      "diary u2:c2",
      "post u1:c2",
      "post u2:c2",
      "seen u1:c2",
      "seen u2:c2",
    ]);

    const account = await deleteAccountCascade(local.d1, ["u1"]);
    expect(account.r2Keys).toEqual(["u1:c2.png"]);
    expect(await remaining()).toEqual(["diary u2:c2", "post u2:c2", "seen u2:c2"]);
  });
});
