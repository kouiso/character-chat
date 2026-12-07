import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { characterTable } from "../../../src/schema/character";
import { userTable } from "../../../src/schema/user";

import {
  addLoreEntry,
  deleteLoreEntry,
  listLoreEntries,
  LoreError,
  LORE_CONTENT_MAX,
  LORE_ENTRY_LIMIT,
  LORE_KEYWORD_MAX,
  LORE_MATCH_LIMIT,
  matchLoreEntries,
  updateLoreEntry,
  type LoreEntry,
  type LoreScope,
} from "./lore-store";
import { openLocalD1, type LocalD1 } from "./test/local-d1";
import { v2LoreEntryTable } from "./v2-schema";

const owner = `lore-test-${crypto.randomUUID()}`;
const other = `lore-other-${crypto.randomUUID()}`;
const characterId = `lore-char-${crypto.randomUUID()}`;
const otherCharacterId = `lore-char-${crypto.randomUUID()}`;
const scope: LoreScope = { userId: owner, characterId };

const entry = (keyword: string, createdAt = 1): LoreEntry => ({
  id: keyword,
  keyword,
  content: `${keyword}の説明`,
  createdAt,
  updatedAt: createdAt,
});

describe("matchLoreEntries", () => {
  const entries = [entry("王都"), entry("魔剣アルド"), entry("Aldo")];

  it("文に登録語が含まれる資料だけ返し、含まれなければ空", () => {
    expect(matchLoreEntries({ entries, text: "王都へ行こう" }).map((e) => e.keyword)).toEqual([
      "王都",
    ]);
    expect(matchLoreEntries({ entries, text: "今日は晴れだね" })).toEqual([]);
  });

  it("完全一致だけ: 大文字小文字違い・語の一部・言い換えでは当たらない", () => {
    expect(matchLoreEntries({ entries, text: "aldo" })).toEqual([]);
    expect(matchLoreEntries({ entries, text: "魔剣" })).toEqual([]);
    expect(matchLoreEntries({ entries, text: "みやこ" })).toEqual([]);
  });

  it("語の長い順に並べ、上限で切る", () => {
    const text = "王都で魔剣アルドとAldoの話";
    expect(matchLoreEntries({ entries, text }).map((e) => e.keyword)).toEqual([
      "魔剣アルド",
      "Aldo",
      "王都",
    ]);
    expect(matchLoreEntries({ entries, text, limit: 2 }).map((e) => e.keyword)).toEqual([
      "魔剣アルド",
      "Aldo",
    ]);
  });

  it("limit が固定上限を超えても LORE_MATCH_LIMIT 件で切る", () => {
    const many = Array.from({ length: LORE_MATCH_LIMIT + 2 }, (_, index) =>
      entry(`語${index}`, index),
    );
    const text = many.map((e) => e.keyword).join("");
    expect(matchLoreEntries({ entries: many, text, limit: LORE_MATCH_LIMIT + 1 })).toHaveLength(
      LORE_MATCH_LIMIT,
    );
  });

  it("limit が負・小数なら invalid", () => {
    expect(() => matchLoreEntries({ entries, text: "王都", limit: -1 })).toThrowError(LoreError);
    expect(() => matchLoreEntries({ entries, text: "王都", limit: 1.5 })).toThrowError(LoreError);
    expect(matchLoreEntries({ entries, text: "王都", limit: 0 })).toEqual([]);
  });

  it("資料が0件・文が空なら空", () => {
    expect(matchLoreEntries({ entries: [], text: "王都" })).toEqual([]);
    expect(matchLoreEntries({ entries, text: "" })).toEqual([]);
  });
});

const seedCharacter = async (local: LocalD1, id: string) => {
  await local.db.insert(characterTable).values({
    id,
    userId: owner,
    name: id,
    systemPrompt: "test",
    greeting: "hi",
    tags: [],
    createdAt: Date.now(),
  });
};

describe("lore store (local D1)", () => {
  let local: LocalD1;
  beforeAll(async () => {
    local = await openLocalD1();
    await local.db
      .insert(userTable)
      .values({ id: owner, email: `${owner}@test`, createdAt: Date.now() });
    for (const id of [characterId, otherCharacterId]) await seedCharacter(local, id);
  }, 300_000);
  afterAll(async () => {
    if (!local) return;
    try {
      await local.db.delete(characterTable).where(eq(characterTable.userId, owner));
      await local.db.delete(userTable).where(eq(userTable.id, owner));
    } finally {
      await local.dispose();
    }
  });

  it("追加・一覧・更新・削除ができる", async () => {
    const added = await addLoreEntry(local.db, {
      scope,
      keyword: "  王都  ",
      content: " 白い城壁の都 ",
      now: 10,
    });
    expect(added).toMatchObject({ keyword: "王都", content: "白い城壁の都" });
    expect(await listLoreEntries(local.db, scope)).toEqual([added]);

    const updated = await updateLoreEntry(local.db, {
      scope,
      id: added.id,
      keyword: "王都",
      content: "白い城壁の大きな都",
      now: 20,
    });
    expect(updated).toMatchObject({ id: added.id, content: "白い城壁の大きな都", updatedAt: 20 });
    expect(updated?.createdAt).toBe(10);

    expect(await deleteLoreEntry(local.db, { scope, id: added.id })).toBe(true);
    expect(await listLoreEntries(local.db, scope)).toEqual([]);
    expect(await deleteLoreEntry(local.db, { scope, id: added.id })).toBe(false);
  });

  it("更新時の版が古ければ conflict で上書きしない", async () => {
    const added = await addLoreEntry(local.db, {
      scope,
      keyword: "王都",
      content: "古い本文",
      now: 10,
    });
    const updated = await updateLoreEntry(local.db, {
      scope,
      id: added.id,
      keyword: "王都",
      content: "新しい本文",
      now: 20,
      expectedUpdatedAt: 10,
    });
    expect(updated?.updatedAt).toBe(20);
    await expect(
      updateLoreEntry(local.db, {
        scope,
        id: added.id,
        keyword: "王都",
        content: "古い版からの本文",
        now: 30,
        expectedUpdatedAt: 10,
      }),
    ).rejects.toMatchObject({ code: "conflict" });
    expect((await listLoreEntries(local.db, scope))[0]?.content).toBe("新しい本文");
    await deleteLoreEntry(local.db, { scope, id: added.id });
  });

  it("更新時刻が進まなくても版を必ず進め、直後の古い版は conflict", async () => {
    const added = await addLoreEntry(local.db, {
      scope,
      keyword: "時計の丘",
      content: "古い本文",
      now: 10,
    });
    const updated = await updateLoreEntry(local.db, {
      scope,
      id: added.id,
      keyword: "時計の丘",
      content: "新しい本文",
      now: 5,
      expectedUpdatedAt: 10,
    });
    expect(updated?.updatedAt).toBe(11);
    await expect(
      updateLoreEntry(local.db, {
        scope,
        id: added.id,
        keyword: "時計の丘",
        content: "古い版からの本文",
        now: 6,
        expectedUpdatedAt: 10,
      }),
    ).rejects.toMatchObject({ code: "conflict" });
    await deleteLoreEntry(local.db, { scope, id: added.id });
  });


  it("削除時の版が古ければ conflict で消さない", async () => {
    const added = await addLoreEntry(local.db, {
      scope,
      keyword: "古い版の港",
      content: "古い本文",
      now: 10,
    });
    const updated = await updateLoreEntry(local.db, {
      scope,
      id: added.id,
      keyword: "古い版の港",
      content: "新しい本文",
      now: 20,
      expectedUpdatedAt: 10,
    });
    expect(updated?.updatedAt).toBe(20);
    await expect(
      deleteLoreEntry(local.db, { scope, id: added.id, expectedUpdatedAt: 10 }),
    ).rejects.toMatchObject({ code: "conflict" });
    expect(await listLoreEntries(local.db, scope)).toHaveLength(1);
    expect(await deleteLoreEntry(local.db, { scope, id: added.id, expectedUpdatedAt: 20 })).toBe(
      true,
    );
  });

  it("expectedUpdatedAt 付きでも削除済みと別 scope は conflict でなく null", async () => {
    expect(
      await updateLoreEntry(local.db, {
        scope,
        id: `missing-${crypto.randomUUID()}`,
        keyword: "欠けた資料",
        content: "ない",
        now: 20,
        expectedUpdatedAt: 1,
      }),
    ).toBeNull();

    const mine = await addLoreEntry(local.db, {
      scope,
      keyword: "境界の森",
      content: "自分の資料",
      now: 10,
    });
    for (const foreign of [
      { userId: other, characterId },
      { userId: owner, characterId: otherCharacterId },
    ]) {
      expect(
        await updateLoreEntry(local.db, {
          scope: foreign,
          id: mine.id,
          keyword: "境界の森",
          content: "他人からの更新",
          now: 20,
          expectedUpdatedAt: 10,
        }),
      ).toBeNull();
    }
    expect(
      (await listLoreEntries(local.db, scope)).find((item) => item.id === mine.id)?.content,
    ).toBe("自分の資料");
    await deleteLoreEntry(local.db, { scope, id: mine.id });
  });

  it("他の人・他のキャラの資料は見えず、直せず、消せない", async () => {
    const mine = await addLoreEntry(local.db, {
      scope,
      keyword: "秘密の庭",
      content: "裏手にある",
    });
    for (const foreign of [
      { userId: other, characterId },
      { userId: owner, characterId: otherCharacterId },
    ]) {
      expect(await listLoreEntries(local.db, foreign)).toEqual([]);
      expect(
        await updateLoreEntry(local.db, {
          scope: foreign,
          id: mine.id,
          keyword: "乗っ取り",
          content: "書き換え",
        }),
      ).toBeNull();
      expect(await deleteLoreEntry(local.db, { scope: foreign, id: mine.id })).toBe(false);
    }
    expect(await listLoreEntries(local.db, scope)).toEqual([mine]);
    await deleteLoreEntry(local.db, { scope, id: mine.id });
  });

  it("同じ語の二重登録と、別の資料への語の付け替えは duplicate_keyword", async () => {
    const first = await addLoreEntry(local.db, { scope, keyword: "月の塔", content: "古い塔" });
    const second = await addLoreEntry(local.db, { scope, keyword: "星の塔", content: "新しい塔" });
    await expect(
      addLoreEntry(local.db, { scope, keyword: "月の塔", content: "別の説明" }),
    ).rejects.toMatchObject({ code: "duplicate_keyword" });
    await expect(
      updateLoreEntry(local.db, { scope, id: second.id, keyword: "月の塔", content: "x" }),
    ).rejects.toMatchObject({ code: "duplicate_keyword" });
    // 別キャラなら同じ語を使える
    await addLoreEntry(local.db, {
      scope: { userId: owner, characterId: otherCharacterId },
      keyword: "月の塔",
      content: "こちらは別の塔",
    });
    await local.db.delete(v2LoreEntryTable).where(eq(v2LoreEntryTable.userId, owner));
    expect(first.id).not.toBe(second.id);
  });

  it("空・長すぎる語と本文は invalid（境目: 最大長ちょうどは通る）", async () => {
    const invalid = { code: "invalid" } satisfies Partial<LoreError>;
    await expect(
      addLoreEntry(local.db, { scope, keyword: "  ", content: "a" }),
    ).rejects.toMatchObject(invalid);
    await expect(
      addLoreEntry(local.db, { scope, keyword: "a", content: " " }),
    ).rejects.toMatchObject(invalid);
    await expect(
      addLoreEntry(local.db, { scope, keyword: "あ".repeat(LORE_KEYWORD_MAX + 1), content: "a" }),
    ).rejects.toMatchObject(invalid);
    await expect(
      addLoreEntry(local.db, { scope, keyword: "a", content: "あ".repeat(LORE_CONTENT_MAX + 1) }),
    ).rejects.toMatchObject(invalid);
    const edge = await addLoreEntry(local.db, {
      scope,
      keyword: "あ".repeat(LORE_KEYWORD_MAX),
      content: "あ".repeat(LORE_CONTENT_MAX),
    });
    expect(edge.keyword).toHaveLength(LORE_KEYWORD_MAX);
    await deleteLoreEntry(local.db, { scope, id: edge.id });
  });

  it(`1キャラ${LORE_ENTRY_LIMIT}件を超えると limit_reached`, async () => {
    const now = Date.now();
    // D1 は 1 文の束縛変数に上限があるので 10 件ずつ入れる。
    for (let start = 0; start < LORE_ENTRY_LIMIT; start += 10) {
      await local.db.insert(v2LoreEntryTable).values(
        Array.from({ length: 10 }, (_, offset) => ({
          id: `${owner}-${start + offset}`,
          ...scope,
          keyword: `語${start + offset}`,
          content: "本文",
          createdAt: now,
          updatedAt: now,
        })),
      );
    }
    await expect(
      addLoreEntry(local.db, { scope, keyword: "あふれる語", content: "本文" }),
    ).rejects.toMatchObject({ code: "limit_reached" });
    await local.db.delete(v2LoreEntryTable).where(eq(v2LoreEntryTable.userId, owner));
  });

  it("キャラを消すと資料も消える", async () => {
    const tempId = `lore-char-${crypto.randomUUID()}`;
    await seedCharacter(local, tempId);
    await addLoreEntry(local.db, {
      scope: { userId: owner, characterId: tempId },
      keyword: "語",
      content: "本文",
    });
    await local.db.delete(characterTable).where(eq(characterTable.id, tempId));
    expect(await listLoreEntries(local.db, { userId: owner, characterId: tempId })).toEqual([]);
  });
});
