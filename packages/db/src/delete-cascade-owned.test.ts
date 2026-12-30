// 画面の土台の表は外部キーを持たないので、削除で消し残しが出ないことを表ごとに確かめる。
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { deleteAccountCascade, deleteCharacterCascade } from "./delete-cascade";
import { FRESH_LOCAL_D1_TIMEOUT_MS, openLocalD1, type LocalD1 } from "./test/local-d1";

type OwnedTable = {
  table: string;
  // 行が誰のどの子の物かを "user:character" で返す列
  owner: string;
  insert: string;
  values: (userId: string, characterId: string) => (string | number)[];
  // 親の行が要る表だけ
  before?: Pick<OwnedTable, "insert" | "values">;
};

const ownerColumns = "user_id || ':' || character_id";

const TABLES: OwnedTable[] = [
  {
    table: "v2_character_preference",
    owner: ownerColumns,
    insert:
      "INSERT INTO v2_character_preference (user_id, character_id, updated_at) VALUES (?, ?, 1)",
    values: (userId, characterId) => [userId, characterId],
  },
  {
    table: "v2_post",
    owner: ownerColumns,
    insert:
      "INSERT INTO v2_post (id, user_id, character_id, body, created_at) VALUES (?, ?, ?, 'b', 1)",
    values: (userId, characterId) => [`${userId}:${characterId}`, userId, characterId],
  },
  {
    // 子の列が無いので、つぶやきの id を「持ち主:子」にして辿る
    table: "v2_post_seen",
    owner: "post_id",
    insert:
      "INSERT INTO v2_post_seen (user_id, post_id, created_at) SELECT ?, id, 1 FROM v2_post WHERE id = ?",
    values: (userId, characterId) => [userId, `${userId}:${characterId}`],
    before: {
      insert:
        "INSERT INTO v2_post (id, user_id, character_id, body, created_at) VALUES (?, ?, ?, 'b', 1)",
      values: (userId, characterId) => [`${userId}:${characterId}`, userId, characterId],
    },
  },
  {
    table: "v2_diary",
    owner: ownerColumns,
    insert:
      "INSERT INTO v2_diary (user_id, character_id, day, body, created_at) VALUES (?, ?, '2026-11-06', 'b', 1)",
    values: (userId, characterId) => [userId, characterId],
  },
];

describe("削除で土台の表に行が残らない", () => {
  let local: LocalD1;
  let persistRoot: string | undefined;

  beforeAll(async () => {
    persistRoot = await mkdtemp(join(tmpdir(), "cascade-owned-"));
    local = await openLocalD1({ persistRoot });
  }, FRESH_LOCAL_D1_TIMEOUT_MS);

  afterAll(async () => {
    await local?.dispose();
    if (persistRoot) await rm(persistRoot, { recursive: true, force: true });
  });

  // 本人の子と別の人の子を 1 人ずつ作り、本人は両方に、別の人は自分の子に行を持つ
  const seed = async ({ insert, values, before }: OwnedTable) => {
    const suffix = crypto.randomUUID();
    const me = `me-${suffix}`;
    const other = `other-${suffix}`;
    const mine = `mine-${suffix}`;
    const theirs = `theirs-${suffix}`;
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
           VALUES (?, ?, 'n', 's', 'g', '[]', 1)`,
        )
        .bind(characterId, userId)
        .run();
    }
    for (const [userId, characterId] of [
      [me, mine],
      [me, theirs],
      [other, theirs],
    ]) {
      if (before) {
        await local.d1
          .prepare(before.insert)
          .bind(...before.values(userId, characterId))
          .run();
      }
      await local.d1
        .prepare(insert)
        .bind(...values(userId, characterId))
        .run();
    }
    return { me, other, mine, theirs, suffix };
  };

  const remaining = async ({ table, owner }: OwnedTable, suffix: string) => {
    const { results } = await local.d1
      .prepare(`SELECT ${owner} AS k FROM ${table} WHERE ${owner} LIKE ? ORDER BY k`)
      .bind(`%${suffix}`)
      .all<{ k: string }>();
    return results.map((row) => row.k);
  };

  it.each(TABLES)("$table: キャラを消すとその子の行は 0 件、ほかの子の行は残る", async (owned) => {
    const { me, other, mine, theirs, suffix } = await seed(owned);
    await deleteCharacterCascade(local.d1, mine, me);
    expect(await remaining(owned, suffix)).toEqual([`${me}:${theirs}`, `${other}:${theirs}`]);
  });

  it.each(TABLES)("$table: アカウントを消すと本人の行は 0 件、別の人の行は残る", async (owned) => {
    const { me, other, theirs, suffix } = await seed(owned);
    await deleteAccountCascade(local.d1, [me]);
    expect(await remaining(owned, suffix)).toEqual([`${other}:${theirs}`]);
  });
});
