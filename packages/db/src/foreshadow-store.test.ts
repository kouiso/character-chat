import { and, eq, gte } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { characterTable } from "../../../src/schema/character";
import { userTable } from "../../../src/schema/user";

import { truncateFromTurn } from "./branch-store";
import {
  addForeshadow,
  deleteForeshadow,
  FORESHADOW_CONDITION_MAX,
  FORESHADOW_HINT_MAX,
  FORESHADOW_LIMIT,
  FORESHADOW_REVEAL_MAX,
  ForeshadowError,
  listConversationForeshadows,
  listForeshadows,
  lockConversationForeshadow,
  readForeshadowPromptContext,
  unlockConversationForeshadow,
  updateForeshadow,
  type ForeshadowInput,
  type ForeshadowScope,
} from "./foreshadow-store";
import { openLocalD1, type LocalD1 } from "./test/local-d1";
import {
  v2ConversationTable,
  v2ForeshadowTable,
  v2ForeshadowUnlockTable,
  v2MessageTable,
  v2StoryTable,
} from "./v2-schema";

const suffix = crypto.randomUUID();
const owner = `fs-owner-${suffix}`;
const other = `fs-other-${suffix}`;
const characterId = `fs-char-${suffix}`;
const storyId = `fs-story-${suffix}`;
const otherStoryId = `fs-story-other-${suffix}`;
const scope: ForeshadowScope = { userId: owner, storyId };
const otherScope: ForeshadowScope = { userId: other, storyId: otherStoryId };

const input = (label = "a"): ForeshadowInput => ({
  hint: `匂わせ${label}`,
  condition: `条件${label}`,
  reveal: `明かす内容${label}`,
});

const codeOf = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ForeshadowError) return error.code;
    throw error;
  }
  return null;
};

describe("foreshadow store (local D1)", () => {
  let local: LocalD1;

  beforeAll(async () => {
    local = await openLocalD1();
    const now = Date.now();
    for (const id of [owner, other]) {
      await local.db.insert(userTable).values({ id, email: `${id}@test`, createdAt: now });
    }
    await local.db.insert(characterTable).values({
      id: characterId,
      userId: owner,
      name: characterId,
      systemPrompt: "test",
      greeting: "hi",
      tags: [],
      createdAt: now,
    });
    await local.db.insert(v2StoryTable).values([
      { id: storyId, userId: owner, characterId, title: "t", createdAt: now, updatedAt: now },
      {
        id: otherStoryId,
        userId: other,
        characterId,
        title: "t",
        createdAt: now,
        updatedAt: now,
      },
    ]);
  }, 300_000);

  afterAll(async () => {
    if (!local) return;
    try {
      await local.db.delete(v2StoryTable).where(eq(v2StoryTable.characterId, characterId));
      await local.db.delete(characterTable).where(eq(characterTable.id, characterId));
      for (const id of [owner, other]) {
        await local.db.delete(userTable).where(eq(userTable.id, id));
      }
    } finally {
      await local.dispose();
    }
  });

  it("追加・一覧・更新・削除ができ、並びは追加順に採番される", async () => {
    const first = await addForeshadow(local.db, { scope, input: input("1"), now: 10 });
    const second = await addForeshadow(local.db, {
      scope,
      input: { hint: " 空白あり ", condition: " 条件 ", reveal: " 明かす " },
      now: 20,
    });
    expect([first.ord, second.ord]).toEqual([0, 1]);
    expect(second).toMatchObject({ hint: "空白あり", condition: "条件", reveal: "明かす" });
    expect((await listForeshadows(local.db, scope)).map((row) => row.id)).toEqual([
      first.id,
      second.id,
    ]);

    const updated = await updateForeshadow(local.db, {
      scope,
      id: first.id,
      input: input("改"),
      now: 30,
    });
    expect(updated).toMatchObject({ id: first.id, hint: "匂わせ改", ord: 0, createdAt: 10 });
    expect(updated?.updatedAt).toBe(30);

    expect(await deleteForeshadow(local.db, { scope, id: first.id })).toBe(true);
    expect(await deleteForeshadow(local.db, { scope, id: first.id })).toBe(false);
    // 消した後の追加は最大の並び+1。欠番を詰め直さん。
    const third = await addForeshadow(local.db, { scope, input: input("3"), now: 40 });
    expect(third.ord).toBe(2);
    await local.db.delete(v2ForeshadowTable).where(eq(v2ForeshadowTable.storyId, storyId));
  });

  it("文字数の上限ちょうどは通り、1字超えは invalid、空も invalid", async () => {
    const atLimit = await addForeshadow(local.db, {
      scope,
      input: {
        hint: "あ".repeat(FORESHADOW_HINT_MAX),
        condition: "い".repeat(FORESHADOW_CONDITION_MAX),
        reveal: "う".repeat(FORESHADOW_REVEAL_MAX),
      },
    });
    expect(atLimit.reveal).toHaveLength(FORESHADOW_REVEAL_MAX);

    const over = [
      { ...input(), hint: "あ".repeat(FORESHADOW_HINT_MAX + 1) },
      { ...input(), condition: "い".repeat(FORESHADOW_CONDITION_MAX + 1) },
      { ...input(), reveal: "う".repeat(FORESHADOW_REVEAL_MAX + 1) },
      { ...input(), hint: "   " },
      { ...input(), condition: "" },
      { ...input(), reveal: " " },
    ];
    for (const value of over) {
      expect(await codeOf(addForeshadow(local.db, { scope, input: value }))).toBe("invalid");
      expect(
        await codeOf(updateForeshadow(local.db, { scope, id: atLimit.id, input: value })),
      ).toBe("invalid");
    }
    await local.db.delete(v2ForeshadowTable).where(eq(v2ForeshadowTable.storyId, storyId));
  });

  it("件数は上限ちょうどまで追加でき、次は limit_reached。消せばまた追加できる", async () => {
    const added = [];
    for (let index = 0; index < FORESHADOW_LIMIT; index += 1) {
      added.push(await addForeshadow(local.db, { scope, input: input(String(index)) }));
    }
    expect(await listForeshadows(local.db, scope)).toHaveLength(FORESHADOW_LIMIT);
    expect(await codeOf(addForeshadow(local.db, { scope, input: input("超過") }))).toBe(
      "limit_reached",
    );
    // 別のストーリーの件数には数えん。
    await addForeshadow(local.db, { scope: otherScope, input: input("他") });

    const first = added[0];
    if (!first) throw new Error("seed");
    await deleteForeshadow(local.db, { scope, id: first.id });
    await addForeshadow(local.db, { scope, input: input("戻り") });
    await local.db.delete(v2ForeshadowTable).where(eq(v2ForeshadowTable.storyId, storyId));
    await local.db.delete(v2ForeshadowTable).where(eq(v2ForeshadowTable.storyId, otherStoryId));
  });

  it("並行して上限を超える追加をしても、上限を超えて入らない", async () => {
    for (let index = 0; index < FORESHADOW_LIMIT - 1; index += 1) {
      await addForeshadow(local.db, { scope, input: input(String(index)) });
    }
    const results = await Promise.allSettled([
      addForeshadow(local.db, { scope, input: input("x") }),
      addForeshadow(local.db, { scope, input: input("y") }),
      addForeshadow(local.db, { scope, input: input("z") }),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(await listForeshadows(local.db, scope)).toHaveLength(FORESHADOW_LIMIT);
    await local.db.delete(v2ForeshadowTable).where(eq(v2ForeshadowTable.storyId, storyId));
  });

  it("他人のストーリーの伏線は、読めず・足せず・直せず・消せない", async () => {
    const mine = await addForeshadow(local.db, { scope, input: input("自分") });
    const theirs = await addForeshadow(local.db, { scope: otherScope, input: input("他人") });

    const intruder: ForeshadowScope = { userId: other, storyId };
    expect(await codeOf(listForeshadows(local.db, intruder))).toBe("not_found");
    expect(await codeOf(addForeshadow(local.db, { scope: intruder, input: input() }))).toBe(
      "not_found",
    );
    expect(
      await updateForeshadow(local.db, { scope: intruder, id: mine.id, input: input("乗取") }),
    ).toBeNull();
    expect(await deleteForeshadow(local.db, { scope: intruder, id: mine.id })).toBe(false);
    // 自分のストーリーの URL に、他人の伏線の id を混ぜても触れん。
    expect(
      await updateForeshadow(local.db, { scope, id: theirs.id, input: input("横取") }),
    ).toBeNull();
    expect(await deleteForeshadow(local.db, { scope, id: theirs.id })).toBe(false);
    // 存在しないストーリーも同じ not_found（有無を漏らさん）。
    expect(
      await codeOf(listForeshadows(local.db, { userId: owner, storyId: "no-such-story" })),
    ).toBe("not_found");

    expect((await listForeshadows(local.db, scope))[0]).toMatchObject({ hint: "匂わせ自分" });
    expect((await listForeshadows(local.db, otherScope))[0]).toMatchObject({ hint: "匂わせ他人" });
    await local.db.delete(v2ForeshadowTable).where(eq(v2ForeshadowTable.storyId, storyId));
    await local.db.delete(v2ForeshadowTable).where(eq(v2ForeshadowTable.storyId, otherStoryId));
  });

  it("expectedUpdatedAt が食い違えば更新も削除も conflict で、値は変わらない", async () => {
    const row = await addForeshadow(local.db, { scope, input: input("競合"), now: 100 });
    expect(
      await codeOf(
        updateForeshadow(local.db, {
          scope,
          id: row.id,
          input: input("上書き"),
          expectedUpdatedAt: 99,
        }),
      ),
    ).toBe("conflict");
    expect(
      await codeOf(deleteForeshadow(local.db, { scope, id: row.id, expectedUpdatedAt: 99 })),
    ).toBe("conflict");
    expect((await listForeshadows(local.db, scope))[0]).toMatchObject({ hint: "匂わせ競合" });
    const ok = await updateForeshadow(local.db, {
      scope,
      id: row.id,
      input: input("通る"),
      expectedUpdatedAt: 100,
      now: 200,
    });
    expect(ok?.updatedAt).toBe(200);
    expect(await deleteForeshadow(local.db, { scope, id: row.id, expectedUpdatedAt: 200 })).toBe(
      true,
    );
  });

  it("生成向けには未解放の先頭5件と解放済みの新しい5件だけを返し、revealは解放後に限る", async () => {
    const conversationId = `fs-prompt-conv-${suffix}`;
    const otherConversationId = `fs-prompt-other-${suffix}`;
    const now = Date.now();
    for (const id of [conversationId, otherConversationId]) {
      await local.db.insert(v2ConversationTable).values({
        id,
        userId: owner,
        characterId,
        threadId: id,
        promptVersion: "test",
        storyId,
        createdAt: now,
        updatedAt: now,
      });
    }
    const rows = [];
    for (let index = 0; index < 6; index += 1) {
      rows.push(
        await addForeshadow(local.db, { scope, input: input(`p${index}`), now: now + index }),
      );
    }
    const first = rows[0];
    const second = rows[1];
    const sixth = rows[5];
    if (!first || !second || !sixth) throw new Error("seed");

    const initial = await readForeshadowPromptContext(local.db, {
      userId: owner,
      conversationId,
      beforeTurn: 1,
    });
    expect(initial.candidates.map((row) => row.id)).toEqual(rows.slice(0, 5).map((row) => row.id));
    expect(initial.candidates.some((row) => row.id === sixth.id)).toBe(false);
    expect(initial.candidates[0]).not.toHaveProperty("reveal");
    expect(initial.revealed).toEqual([]);

    // 解放は本文の行がある turn でだけ効くので、解放を置く turn の行を用意する。
    await local.db.insert(v2MessageTable).values(
      [3, 10, 11, 12, 13, 14].map((turn) => ({
        id: `fs-prompt-${turn}-${suffix}`,
        conversationId,
        turn,
        role: "user" as const,
        content: `問${turn}`,
        createdAt: now + turn,
      })),
    );
    await local.db.insert(v2ForeshadowUnlockTable).values([
      {
        conversationId,
        foreshadowId: first.id,
        unlockedTurn: 3,
        unlockedBy: "model",
        createdAt: now,
      },
      // 別会話の解放はこの会話の候補から外さない。
      {
        conversationId: otherConversationId,
        foreshadowId: second.id,
        unlockedTurn: 4,
        unlockedBy: "model",
        createdAt: now,
      },
    ]);
    const after = await readForeshadowPromptContext(local.db, {
      userId: owner,
      conversationId,
      beforeTurn: 4,
    });
    expect(after.candidates.map((row) => row.id)).toEqual(rows.slice(1, 6).map((row) => row.id));
    expect(after.revealed).toEqual([{ id: first.id, reveal: first.reveal }]);
    expect(after.candidates.some((row) => row.id === first.id)).toBe(false);
    expect(after.candidates.some((row) => row.id === second.id)).toBe(true);

    const beforeUnlockTurn = await readForeshadowPromptContext(local.db, {
      userId: owner,
      conversationId,
      beforeTurn: 3,
    });
    expect(beforeUnlockTurn.candidates.some((row) => row.id === first.id)).toBe(true);
    expect(beforeUnlockTurn.revealed).toEqual([]);
    const nextTurn = await readForeshadowPromptContext(local.db, {
      userId: owner,
      conversationId,
      beforeTurn: 4,
    });
    expect(nextTurn.revealed).toEqual([{ id: first.id, reveal: first.reveal }]);

    expect(
      await readForeshadowPromptContext(local.db, { userId: other, conversationId, beforeTurn: 4 }),
    ).toEqual({
      candidates: [],
      revealed: [],
    });
    expect(
      await readForeshadowPromptContext(local.db, {
        userId: owner,
        conversationId: "unlinked",
        beforeTurn: 1,
      }),
    ).toEqual({ candidates: [], revealed: [] });

    // 解放済みは新しい順に5件まで。古い分は残したまま指示文からだけ外す。
    for (const [offset, row] of rows.slice(1).entries()) {
      await local.db.insert(v2ForeshadowUnlockTable).values({
        conversationId,
        foreshadowId: row.id,
        unlockedTurn: 10 + offset,
        unlockedBy: "model",
        createdAt: now + offset,
      });
    }
    const manyRevealed = await readForeshadowPromptContext(local.db, {
      userId: owner,
      conversationId,
      beforeTurn: 20,
    });
    expect(manyRevealed.revealed.map((row) => row.id)).toEqual(
      rows
        .slice(1)
        .reverse()
        .map((row) => row.id),
    );
    expect(manyRevealed.revealed).toHaveLength(5);

    await local.db.delete(v2MessageTable).where(eq(v2MessageTable.conversationId, conversationId));
    await local.db.delete(v2ConversationTable).where(eq(v2ConversationTable.id, conversationId));
    await local.db
      .delete(v2ConversationTable)
      .where(eq(v2ConversationTable.id, otherConversationId));
    await local.db.delete(v2ForeshadowTable).where(eq(v2ForeshadowTable.storyId, storyId));
  });

  it("会話画面では手で解放・取り消しでき、次のターンの指示文へ反映する", async () => {
    const conversationId = `fs-manual-conv-${suffix}`;
    const now = Date.now();
    await local.db.insert(v2ConversationTable).values({
      id: conversationId,
      userId: owner,
      characterId,
      threadId: conversationId,
      promptVersion: "test",
      storyId,
      createdAt: now,
      updatedAt: now,
    });
    const foreshadow = await addForeshadow(local.db, { scope, input: input("手動"), now });
    await local.db.insert(v2MessageTable).values({
      id: `fs-manual-message-${suffix}`,
      conversationId,
      turn: 4,
      role: "user",
      content: "続きを聞かせて",
      createdAt: now,
    });

    const initial = await listConversationForeshadows(local.db, {
      userId: owner,
      conversationId,
      characterId,
    });
    expect(initial).toHaveLength(1);
    expect(initial?.[0]).toMatchObject({
      id: foreshadow.id,
      hint: foreshadow.hint,
      condition: foreshadow.condition,
      reveal: null,
      unlockedTurn: null,
      unlockedBy: null,
    });

    expect(
      await unlockConversationForeshadow(local.db, {
        userId: owner,
        conversationId,
        characterId,
        foreshadowId: foreshadow.id,
        now: now + 1,
      }),
    ).toBe(true);
    const unlocked = await listConversationForeshadows(local.db, {
      userId: owner,
      conversationId,
      characterId,
    });
    expect(unlocked?.[0]).toMatchObject({
      reveal: foreshadow.reveal,
      unlockedTurn: 4,
      unlockedBy: "manual",
    });
    // 解放は今の最新ターンへ付くので、次ターン（5）の指示文には reveal が入る。
    const nextPrompt = await readForeshadowPromptContext(local.db, {
      userId: owner,
      conversationId,
      beforeTurn: 5,
    });
    expect(nextPrompt.revealed).toEqual([{ id: foreshadow.id, reveal: foreshadow.reveal }]);

    // 再送しても重複させない。
    expect(
      await unlockConversationForeshadow(local.db, {
        userId: owner,
        conversationId,
        characterId,
        foreshadowId: foreshadow.id,
        now: now + 2,
      }),
    ).toBe(true);
    expect(
      await local.db
        .select()
        .from(v2ForeshadowUnlockTable)
        .where(eq(v2ForeshadowUnlockTable.conversationId, conversationId)),
    ).toHaveLength(1);

    expect(
      await lockConversationForeshadow(local.db, {
        userId: owner,
        conversationId,
        characterId,
        foreshadowId: foreshadow.id,
      }),
    ).toBe(true);
    // 取り消しの再送も最終状態が同じなので失敗にしない。
    expect(
      await lockConversationForeshadow(local.db, {
        userId: owner,
        conversationId,
        characterId,
        foreshadowId: foreshadow.id,
      }),
    ).toBe(true);
    const locked = await listConversationForeshadows(local.db, {
      userId: owner,
      conversationId,
      characterId,
    });
    expect(locked?.[0]).toMatchObject({ reveal: null, unlockedTurn: null, unlockedBy: null });
    const lockedPrompt = await readForeshadowPromptContext(local.db, {
      userId: owner,
      conversationId,
      beforeTurn: 5,
    });
    expect(lockedPrompt.revealed).toEqual([]);
    expect(lockedPrompt.candidates.map((row) => row.id)).toEqual([foreshadow.id]);

    // 他人の会話としては開放状態も操作も見せない。
    expect(
      await listConversationForeshadows(local.db, { userId: other, conversationId, characterId }),
    ).toBeNull();
    expect(
      await unlockConversationForeshadow(local.db, {
        userId: other,
        conversationId,
        characterId,
        foreshadowId: foreshadow.id,
      }),
    ).toBe(false);

    await local.db.delete(v2MessageTable).where(eq(v2MessageTable.conversationId, conversationId));
    await local.db.delete(v2ConversationTable).where(eq(v2ConversationTable.id, conversationId));
    await local.db.delete(v2ForeshadowTable).where(eq(v2ForeshadowTable.storyId, storyId));
  });

  it("巻き戻すと未来の解放は画面から外れ、今の位置で解放し直せる", async () => {
    const conversationId = `fs-rewind-conv-${suffix}`;
    const now = Date.now();
    await local.db.insert(v2ConversationTable).values({
      id: conversationId,
      userId: owner,
      characterId,
      threadId: conversationId,
      promptVersion: "test",
      storyId,
      createdAt: now,
      updatedAt: now,
    });
    const foreshadow = await addForeshadow(local.db, { scope, input: input("巻戻"), now });
    await local.db.insert(v2MessageTable).values(
      [1, 2, 3, 4].flatMap((turn) => [
        {
          id: `fs-rewind-u-${turn}-${suffix}`,
          conversationId,
          turn,
          role: "user" as const,
          content: `問${turn}`,
          createdAt: now + turn,
        },
        {
          id: `fs-rewind-a-${turn}-${suffix}`,
          conversationId,
          turn,
          role: "assistant" as const,
          content: `答${turn}`,
          createdAt: now + turn,
        },
      ]),
    );

    await unlockConversationForeshadow(local.db, {
      userId: owner,
      conversationId,
      characterId,
      foreshadowId: foreshadow.id,
      now,
    });
    expect(
      (
        await listConversationForeshadows(local.db, { userId: owner, conversationId, characterId })
      )?.[0],
    ).toMatchObject({ reveal: foreshadow.reveal, unlockedTurn: 4 });

    // turn 3 から戻すと、turn 4 で起きた解放は表示中の未来になる。
    await local.db
      .update(v2MessageTable)
      .set({ active: 0 })
      .where(and(eq(v2MessageTable.conversationId, conversationId), gte(v2MessageTable.turn, 3)));
    expect(
      (
        await listConversationForeshadows(local.db, { userId: owner, conversationId, characterId })
      )?.[0],
    ).toMatchObject({ reveal: null, unlockedTurn: null, unlockedBy: null });

    // 記録が残っていても、今の位置へ付け直せる。古い未来のターンのまま残さない。
    await unlockConversationForeshadow(local.db, {
      userId: owner,
      conversationId,
      characterId,
      foreshadowId: foreshadow.id,
      now: now + 1,
    });
    expect(
      (
        await listConversationForeshadows(local.db, { userId: owner, conversationId, characterId })
      )?.[0],
    ).toMatchObject({ reveal: foreshadow.reveal, unlockedTurn: 2, unlockedBy: "manual" });
    expect(
      await readForeshadowPromptContext(local.db, { userId: owner, conversationId, beforeTurn: 3 }),
    ).toMatchObject({ revealed: [{ id: foreshadow.id, reveal: foreshadow.reveal }] });

    await local.db.delete(v2MessageTable).where(eq(v2MessageTable.conversationId, conversationId));
    await local.db.delete(v2ConversationTable).where(eq(v2ConversationTable.id, conversationId));
    await local.db.delete(v2ForeshadowTable).where(eq(v2ForeshadowTable.storyId, storyId));
  });

  it("戻して画像を作った後は、消した場面の解放を未解放として扱い、解放し直せる", async () => {
    const conversationId = `fs-image-conv-${suffix}`;
    const now = Date.now();
    await local.db.insert(v2ConversationTable).values({
      id: conversationId,
      userId: owner,
      characterId,
      threadId: conversationId,
      promptVersion: "test",
      storyId,
      createdAt: now,
      updatedAt: now,
    });
    const foreshadow = await addForeshadow(local.db, { scope, input: input("画像"), now });
    const opener = await addForeshadow(local.db, { scope, input: input("冒頭"), now: now + 1 });
    const target = { userId: owner, conversationId, characterId };
    // 会話が始まる前の手での解放は turn 0 に付き、本文の行が無くても効き続ける。
    await unlockConversationForeshadow(local.db, { ...target, foreshadowId: opener.id, now });

    await local.db.insert(v2MessageTable).values(
      [1, 2, 3, 4].map((turn) => ({
        id: `fs-image-${turn}-${suffix}`,
        conversationId,
        turn,
        role: "user" as const,
        content: `問${turn}`,
        createdAt: now + turn,
      })),
    );
    await unlockConversationForeshadow(local.db, { ...target, foreshadowId: foreshadow.id, now });
    await truncateFromTurn(local.db, conversationId, 3);
    await local.db.insert(v2MessageTable).values({
      id: `fs-image-picture-${suffix}`,
      conversationId,
      turn: 5,
      role: "assistant",
      content: "（画像を生成した）",
      createdAt: now + 5,
    });

    const prompt = await readForeshadowPromptContext(local.db, {
      userId: owner,
      conversationId,
      beforeTurn: 6,
    });
    expect(prompt.revealed.map((row) => row.id)).toEqual([opener.id]);
    expect(prompt.candidates.map((row) => row.id)).toEqual([foreshadow.id]);
    const listed = await listConversationForeshadows(local.db, target);
    expect(listed?.map((row) => row.unlockedTurn)).toEqual([null, 0]);

    await unlockConversationForeshadow(local.db, { ...target, foreshadowId: foreshadow.id, now });
    const after = await readForeshadowPromptContext(local.db, {
      userId: owner,
      conversationId,
      beforeTurn: 6,
    });
    expect(after.revealed.map((row) => row.id)).toEqual([foreshadow.id, opener.id]);

    // 手での解放は画像の番号に付くことがある。画像を消しても解放は外れん。
    await local.db
      .delete(v2MessageTable)
      .where(eq(v2MessageTable.id, `fs-image-picture-${suffix}`));
    const afterDelete = await readForeshadowPromptContext(local.db, {
      userId: owner,
      conversationId,
      beforeTurn: 6,
    });
    expect(afterDelete.revealed.map((row) => row.id)).toEqual([foreshadow.id, opener.id]);

    await local.db.delete(v2MessageTable).where(eq(v2MessageTable.conversationId, conversationId));
    await local.db.delete(v2ConversationTable).where(eq(v2ConversationTable.id, conversationId));
    await local.db.delete(v2ForeshadowTable).where(eq(v2ForeshadowTable.storyId, storyId));
  });

  it("既に効いている解放を押し直しても、元の解放ターンを遅らせない", async () => {
    const conversationId = `fs-effective-conv-${suffix}`;
    const now = Date.now();
    await local.db.insert(v2ConversationTable).values({
      id: conversationId,
      userId: owner,
      characterId,
      threadId: conversationId,
      promptVersion: "test",
      storyId,
      createdAt: now,
      updatedAt: now,
    });
    const foreshadow = await addForeshadow(local.db, { scope, input: input("済み"), now });
    await local.db.insert(v2MessageTable).values(
      [1, 2, 3, 4].flatMap((turn) => [
        {
          id: `fs-effective-u-${turn}-${suffix}`,
          conversationId,
          turn,
          role: "user" as const,
          content: `問${turn}`,
          createdAt: now + turn,
        },
        {
          id: `fs-effective-a-${turn}-${suffix}`,
          conversationId,
          turn,
          role: "assistant" as const,
          content: `答${turn}`,
          createdAt: now + turn,
        },
      ]),
    );
    await local.db.insert(v2ForeshadowUnlockTable).values({
      conversationId,
      foreshadowId: foreshadow.id,
      unlockedTurn: 2,
      unlockedBy: "model",
      createdAt: now - 10,
    });

    await unlockConversationForeshadow(local.db, {
      userId: owner,
      conversationId,
      characterId,
      foreshadowId: foreshadow.id,
      now,
    });

    const [unlock] = await local.db
      .select()
      .from(v2ForeshadowUnlockTable)
      .where(
        and(
          eq(v2ForeshadowUnlockTable.conversationId, conversationId),
          eq(v2ForeshadowUnlockTable.foreshadowId, foreshadow.id),
        ),
      );
    expect(unlock).toMatchObject({
      unlockedTurn: 2,
      unlockedBy: "model",
      createdAt: now - 10,
    });
    expect(
      (
        await listConversationForeshadows(local.db, { userId: owner, conversationId, characterId })
      )?.[0],
    ).toMatchObject({ reveal: foreshadow.reveal, unlockedTurn: 2, unlockedBy: "model" });

    await local.db.delete(v2MessageTable).where(eq(v2MessageTable.conversationId, conversationId));
    await local.db.delete(v2ConversationTable).where(eq(v2ConversationTable.id, conversationId));
    await local.db.delete(v2ForeshadowTable).where(eq(v2ForeshadowTable.storyId, storyId));
  });

  it("同じターンに手で解放した伏線は、新しく解放した順に指示文へ入る", async () => {
    const conversationId = `fs-order-conv-${suffix}`;
    const now = Date.now();
    await local.db.insert(v2ConversationTable).values({
      id: conversationId,
      userId: owner,
      characterId,
      threadId: conversationId,
      promptVersion: "test",
      storyId,
      createdAt: now,
      updatedAt: now,
    });
    await local.db.insert(v2MessageTable).values({
      id: `fs-order-message-${suffix}`,
      conversationId,
      turn: 4,
      role: "user",
      content: "続きを聞かせて",
      createdAt: now,
    });
    const rows = [];
    for (let index = 0; index < 6; index += 1) {
      rows.push(await addForeshadow(local.db, { scope, input: input(`順${index}`), now }));
    }
    for (const row of rows) {
      await unlockConversationForeshadow(local.db, {
        userId: owner,
        conversationId,
        characterId,
        foreshadowId: row.id,
        // 同じミリ秒でも、押した順を挿入順から復元できる必要がある。
        now,
      });
    }

    const prompt = await readForeshadowPromptContext(local.db, {
      userId: owner,
      conversationId,
      beforeTurn: 5,
    });
    expect(prompt.revealed.map((row) => row.id)).toEqual(
      rows
        .slice(1)
        .reverse()
        .map((row) => row.id),
    );
    expect(prompt.revealed).toHaveLength(5);

    await local.db.delete(v2MessageTable).where(eq(v2MessageTable.conversationId, conversationId));
    await local.db.delete(v2ConversationTable).where(eq(v2ConversationTable.id, conversationId));
    await local.db.delete(v2ForeshadowTable).where(eq(v2ForeshadowTable.storyId, storyId));
  });

  it("空の返事を送り直すターンでも、直前に手で解放した伏線が指示文へ入る", async () => {
    const conversationId = `fs-dead-conv-${suffix}`;
    const now = Date.now();
    await local.db.insert(v2ConversationTable).values({
      id: conversationId,
      userId: owner,
      characterId,
      threadId: conversationId,
      promptVersion: "test",
      storyId,
      createdAt: now,
      updatedAt: now,
    });
    const foreshadow = await addForeshadow(local.db, { scope, input: input("失敗"), now });
    await local.db.insert(v2MessageTable).values([
      {
        id: `fs-dead-prev-${suffix}`,
        conversationId,
        turn: 3,
        role: "user" as const,
        content: "前の問い",
        createdAt: now,
      },
      {
        id: `fs-dead-u-${suffix}`,
        conversationId,
        turn: 4,
        role: "user" as const,
        content: "続きを聞かせて",
        createdAt: now,
      },
      {
        id: `fs-dead-a-${suffix}`,
        conversationId,
        turn: 4,
        role: "assistant" as const,
        content: "",
        createdAt: now,
      },
    ]);

    await unlockConversationForeshadow(local.db, {
      userId: owner,
      conversationId,
      characterId,
      foreshadowId: foreshadow.id,
      now,
    });
    expect(
      (
        await listConversationForeshadows(local.db, { userId: owner, conversationId, characterId })
      )?.[0],
    ).toMatchObject({ reveal: foreshadow.reveal, unlockedTurn: 3, unlockedBy: "manual" });
    expect(
      await readForeshadowPromptContext(local.db, { userId: owner, conversationId, beforeTurn: 4 }),
    ).toMatchObject({ revealed: [{ id: foreshadow.id, reveal: foreshadow.reveal }] });

    await local.db.delete(v2MessageTable).where(eq(v2MessageTable.conversationId, conversationId));
    await local.db.delete(v2ConversationTable).where(eq(v2ConversationTable.id, conversationId));
    await local.db.delete(v2ForeshadowTable).where(eq(v2ForeshadowTable.storyId, storyId));
  });

  it("削除が連動する: 伏線を消すと解放の記録も、ストーリーを消すと伏線も消える", async () => {
    const conversationId = `fs-conv-${suffix}`;
    const now = Date.now();
    await local.db.insert(v2ConversationTable).values({
      id: conversationId,
      userId: owner,
      characterId,
      threadId: conversationId,
      promptVersion: "test",
      createdAt: now,
      updatedAt: now,
    });
    const a = await addForeshadow(local.db, { scope, input: input("連動a") });
    const b = await addForeshadow(local.db, { scope, input: input("連動b") });
    await local.db.insert(v2ForeshadowUnlockTable).values([
      { conversationId, foreshadowId: a.id, unlockedTurn: 1, unlockedBy: "model", createdAt: now },
      { conversationId, foreshadowId: b.id, unlockedTurn: 2, unlockedBy: "manual", createdAt: now },
    ]);

    await deleteForeshadow(local.db, { scope, id: a.id });
    const afterOne = await local.db.select().from(v2ForeshadowUnlockTable);
    expect(afterOne.filter((row) => row.conversationId === conversationId)).toHaveLength(1);

    await local.db.delete(v2StoryTable).where(eq(v2StoryTable.id, storyId));
    expect(
      await local.db.select().from(v2ForeshadowTable).where(eq(v2ForeshadowTable.storyId, storyId)),
    ).toHaveLength(0);
    const afterStory = await local.db.select().from(v2ForeshadowUnlockTable);
    expect(afterStory.filter((row) => row.conversationId === conversationId)).toHaveLength(0);

    await local.db.delete(v2ConversationTable).where(eq(v2ConversationTable.id, conversationId));
  });
});
