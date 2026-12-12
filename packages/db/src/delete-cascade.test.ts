// #354: キャラ単位の解除カスケードの検証。会話・記憶・画像の木が全部消えること、
// 無関係なキャラの行が残ること、R2 キーが削除より先に集まることを確かめる。
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { characterTable } from "../../../src/schema/character";

import { createCharacterWithVersion } from "./character-version-store";
import { deleteAccountCascade, deleteCharacterCascade } from "./delete-cascade";
import { ensureLocalUser } from "./local-user";
import { FRESH_LOCAL_D1_TIMEOUT_MS, openLocalD1, type LocalD1 } from "./test/local-d1";
import {
  characterRevisionTable,
  characterVersionTable,
  v2ChapterTable,
  v2ChunkTable,
  v2ConversationTable,
  v2GenerationTable,
  v2ImageGenerationTable,
  v2MemoryTable,
  v2MessageTable,
  v2StoryTable,
  v2SummaryTable,
  v2UserSettingsTable,
} from "./v2-schema";
import { characterContentSchema } from "./character-version";

const content = (name: string) =>
  characterContentSchema.parse({
    name,
    personality: "穏やかで、好奇心旺盛。",
    speechStyle: "簡潔な日本語で話す。",
    greeting: "こんにちは。",
    privateNotes: "所有者だけが見る演出メモ。",
  });

describe("deleteCharacterCascade", () => {
  let local: LocalD1;
  let persistRoot: string;

  beforeAll(async () => {
    persistRoot = await mkdtemp(join(tmpdir(), "delete-cascade-test-"));
    local = await openLocalD1({ persistRoot });
    await ensureLocalUser(local.db);
  }, FRESH_LOCAL_D1_TIMEOUT_MS);

  afterAll(async () => {
    await local?.dispose();
    await rm(persistRoot, { recursive: true, force: true });
  });

  const seedCharacterTree = async (characterId: string, conversationId: string) => {
    const now = Date.now();
    await local.db.insert(v2ConversationTable).values({
      id: conversationId,
      userId: "local",
      characterId,
      threadId: conversationId,
      promptVersion: "test",
      createdAt: now,
      updatedAt: now,
    });
    await local.db.insert(v2MessageTable).values({
      id: `msg-${conversationId}`,
      conversationId,
      turn: 1,
      role: "user",
      content: "こんにちは",
      imageKey: `images/${characterId}-msg.png`,
      createdAt: now,
    });
    await local.db.insert(v2ChunkTable).values({
      id: `chunk-${conversationId}`,
      messageId: `msg-${conversationId}`,
      seq: 0,
      text: "こんにちは",
      judgeJson: "{}",
      createdAt: now,
    });
    await local.db.insert(v2SummaryTable).values({
      id: `sum-${conversationId}`,
      conversationId,
      level: 0,
      coveredTo: 1,
      text: "要約",
      createdAt: now,
    });
    await local.db.insert(v2GenerationTable).values({
      id: `gen-${conversationId}`,
      conversationId,
      turn: 1,
      model: "test-model",
      promptVersion: "test",
      systemPrompt: "sys",
      requestJson: "{}",
      status: "ok",
      createdAt: now,
    });
    await local.db.insert(v2MemoryTable).values({
      id: `mem-${conversationId}`,
      conversationId,
      kind: "fact",
      content: "記憶",
      createdAt: now,
    });
    await local.db.insert(v2ImageGenerationTable).values({
      id: `img-${characterId}`,
      conversationId,
      characterId,
      model: "test",
      prompt: "p",
      status: "ok",
      imageKey: `images/${characterId}-gen.png`,
      createdAt: now,
    });
    await local.db.insert(v2StoryTable).values({
      id: `story-${characterId}`,
      userId: "local",
      characterId,
      title: "物語",
      createdAt: now,
      updatedAt: now,
    });
    await local.db.insert(v2ChapterTable).values({
      id: `chapter-${characterId}`,
      storyId: `story-${characterId}`,
      ord: 1,
      imageKey: `images/${characterId}-chapter.png`,
      createdAt: now,
      updatedAt: now,
    });
  };

  it("会話・記憶・画像・物語の木が全部消え、無関係なキャラは残る", async () => {
    const target = await createCharacterWithVersion(local.db, "local", content("消すキャラ"));
    const other = await createCharacterWithVersion(local.db, "local", content("残るキャラ"));
    await seedCharacterTree(target.id, `conv-${target.id}`);
    await seedCharacterTree(other.id, `conv-${other.id}`);

    const result = await deleteCharacterCascade(local.db, target.id, "local");
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.r2Keys).toContain(`images/${target.id}-msg.png`);
      expect(result.r2Keys).toContain(`images/${target.id}-gen.png`);
      expect(result.r2Keys).toContain(`images/${target.id}-chapter.png`);
      // 無関係なキャラのキーは集めない
      expect(result.r2Keys).not.toContain(`images/${other.id}-msg.png`);
    }

    // 本体も木も全部消える
    expect(
      await local.db.select().from(characterTable).where(eq(characterTable.id, target.id)).all(),
    ).toHaveLength(0);
    expect(
      await local.db
        .select()
        .from(characterVersionTable)
        .where(eq(characterVersionTable.characterId, target.id))
        .all(),
    ).toHaveLength(0);
    expect(
      await local.db
        .select()
        .from(characterRevisionTable)
        .where(eq(characterRevisionTable.characterId, target.id))
        .all(),
    ).toHaveLength(0);
    expect(
      await local.db
        .select()
        .from(v2ConversationTable)
        .where(eq(v2ConversationTable.characterId, target.id))
        .all(),
    ).toHaveLength(0);
    expect(
      await local.db
        .select()
        .from(v2MessageTable)
        .where(eq(v2MessageTable.conversationId, `conv-${target.id}`))
        .all(),
    ).toHaveLength(0);
    expect(
      await local.db
        .select()
        .from(v2ChunkTable)
        .where(eq(v2ChunkTable.messageId, `msg-conv-${target.id}`))
        .all(),
    ).toHaveLength(0);
    expect(
      await local.db
        .select()
        .from(v2SummaryTable)
        .where(eq(v2SummaryTable.conversationId, `conv-${target.id}`))
        .all(),
    ).toHaveLength(0);
    expect(
      await local.db
        .select()
        .from(v2GenerationTable)
        .where(eq(v2GenerationTable.conversationId, `conv-${target.id}`))
        .all(),
    ).toHaveLength(0);
    expect(
      await local.db
        .select()
        .from(v2MemoryTable)
        .where(eq(v2MemoryTable.conversationId, `conv-${target.id}`))
        .all(),
    ).toHaveLength(0);
    expect(
      await local.db
        .select()
        .from(v2ImageGenerationTable)
        .where(eq(v2ImageGenerationTable.characterId, target.id))
        .all(),
    ).toHaveLength(0);
    expect(
      await local.db
        .select()
        .from(v2StoryTable)
        .where(eq(v2StoryTable.characterId, target.id))
        .all(),
    ).toHaveLength(0);
    expect(
      await local.db
        .select()
        .from(v2ChapterTable)
        .where(eq(v2ChapterTable.storyId, `story-${target.id}`))
        .all(),
    ).toHaveLength(0);

    // 無関係なキャラは全部残る
    expect(
      await local.db.select().from(characterTable).where(eq(characterTable.id, other.id)).all(),
    ).toHaveLength(1);
    expect(
      await local.db
        .select()
        .from(v2ConversationTable)
        .where(eq(v2ConversationTable.characterId, other.id))
        .all(),
    ).toHaveLength(1);
    expect(
      await local.db
        .select()
        .from(v2MessageTable)
        .where(eq(v2MessageTable.conversationId, `conv-${other.id}`))
        .all(),
    ).toHaveLength(1);
  });

  it("持ち主でないユーザーの削除は拒否する", async () => {
    const created = await createCharacterWithVersion(local.db, "local", content("他人のキャラ"));
    const result = await deleteCharacterCascade(local.db, created.id, "someone-else");
    expect(result).toEqual({ ok: false, reason: "not-owner" });
    // 行は残る
    expect(
      await local.db.select().from(characterTable).where(eq(characterTable.id, created.id)).all(),
    ).toHaveLength(1);
  });

  it("存在しないキャラは not-found", async () => {
    const result = await deleteCharacterCascade(local.db, "no-such-id", "local");
    expect(result).toEqual({ ok: false, reason: "not-found" });
  });

  it("deleteAccountCascade はユーザーのキャラと設定を全部消す", async () => {
    const created = await createCharacterWithVersion(local.db, "local", content("アカウント削除"));
    await seedCharacterTree(created.id, `conv-${created.id}`);
    await local.db
      .insert(v2UserSettingsTable)
      .values({
        userId: "local",
        updatedAt: Date.now(),
      })
      .onConflictDoNothing();

    const result = await deleteAccountCascade(local.db, "local");
    expect(result.r2Keys.length).toBeGreaterThan(0);
    expect(
      await local.db.select().from(characterTable).where(eq(characterTable.id, created.id)).all(),
    ).toHaveLength(0);
    expect(
      await local.db
        .select()
        .from(v2UserSettingsTable)
        .where(eq(v2UserSettingsTable.userId, "local"))
        .all(),
    ).toHaveLength(0);
  });
});
