// RIT-219: migration が作る伏線表と、伏線/会話削除時の cascade を実 D1 で確かめる。
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";

import { characterTable } from "../../../src/schema/character";
import { userTable } from "../../../src/schema/user";

import { loadUnlockedForeshadowPromptEntries } from "./foreshadow-prompt";
import { openLocalD1, type LocalD1 } from "./test/local-d1";
import {
  v2ConversationTable,
  v2ForeshadowTable,
  v2ForeshadowUnlockTable,
  v2StoryTable,
} from "./v2-schema";

let local: LocalD1 | undefined;

describe("v2_foreshadow migration", () => {
  it("伏線削除と会話削除で解放記録が cascade される", async () => {
    local = await openLocalD1({ persistRoot: mkdtempSync(path.join(tmpdir(), "cc372-d1-")) });
    const suffix = `${Date.now()}`;
    const userId = `user-${suffix}`;
    const characterId = `char-${suffix}`;
    const storyId = `story-${suffix}`;
    const conversationId = `conv-${suffix}`;
    const foreshadowId = `foreshadow-${suffix}`;
    await local.db
      .insert(userTable)
      .values({ id: userId, email: `${userId}@example.test`, createdAt: 1 });
    await local.db.insert(characterTable).values({
      id: characterId,
      userId,
      name: "試験",
      systemPrompt: "prompt",
      greeting: "hello",
      tags: [],
      createdAt: 1,
    });
    await local.db.insert(v2StoryTable).values({
      id: storyId,
      userId,
      characterId,
      title: "物語",
      worldview: "",
      createdAt: 1,
      updatedAt: 1,
    });
    await local.db.insert(v2ConversationTable).values({
      id: conversationId,
      userId,
      characterId,
      title: "",
      threadId: `thread-${suffix}`,
      promptVersion: "test",
      createdAt: 1,
      updatedAt: 1,
    });
    await local.db.insert(v2ForeshadowTable).values({
      id: foreshadowId,
      storyId,
      hint: "h",
      condition: "c",
      reveal: "r",
      ord: 0,
      createdAt: 1,
      updatedAt: 1,
    });
    await local.db.insert(v2ForeshadowUnlockTable).values({
      conversationId,
      foreshadowId,
      unlockedTurn: 1,
      unlockedBy: "manual",
      createdAt: 1,
    });
    expect(await loadUnlockedForeshadowPromptEntries(local.db, conversationId)).toEqual([
      { id: `foreshadow:${foreshadowId}`, content: "【解放済み伏線】h: r" },
    ]);
    expect(await loadUnlockedForeshadowPromptEntries(local.db, `${conversationId}-other`)).toEqual(
      [],
    );

    await local.db.delete(v2ForeshadowTable).where(eq(v2ForeshadowTable.id, foreshadowId));
    const afterForeshadowDelete = await local.db
      .select()
      .from(v2ForeshadowUnlockTable)
      .where(eq(v2ForeshadowUnlockTable.conversationId, conversationId));
    expect(afterForeshadowDelete).toEqual([]);

    await local.db.insert(v2ForeshadowTable).values({
      id: `${foreshadowId}-2`,
      storyId,
      hint: "h",
      condition: "c",
      reveal: "r",
      ord: 1,
      createdAt: 1,
      updatedAt: 1,
    });
    await local.db.insert(v2ForeshadowUnlockTable).values({
      conversationId,
      foreshadowId: `${foreshadowId}-2`,
      unlockedTurn: 2,
      unlockedBy: "model",
      createdAt: 1,
    });
    await local.db.delete(v2ConversationTable).where(eq(v2ConversationTable.id, conversationId));
    const afterConversationDelete = await local.db
      .select()
      .from(v2ForeshadowUnlockTable)
      .where(eq(v2ForeshadowUnlockTable.foreshadowId, `${foreshadowId}-2`));
    expect(afterConversationDelete).toEqual([]);
  }, 300_000);
});

afterAll(async () => {
  await local?.dispose();
});
