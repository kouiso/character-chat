// #171/#189: 会話単位の削除が、同じキャラの別会話・キャラ本体・物語を残したまま、
// 会話に紐づく行と R2 キーだけを消すことを固定する。
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { characterTable } from "../../../src/schema/character";
import { conversationTable } from "../../../src/schema/conversation";
import { memoryNoteTable } from "../../../src/schema/memory-note";
import { messageTable } from "../../../src/schema/message";
import { messageFeedbackTable } from "../../../src/schema/message-feedback";
import { sceneBookmarkTable } from "../../../src/schema/scene-bookmark";
import {
  conversationSceneBodyFluidTable,
  conversationSceneStateTable,
} from "../../../src/schema/scene-state";
import { conversationShareTable } from "../../../src/schema/conversation-share";

import { createCharacterWithVersion } from "./character-version-store";
import { hashMemorySource } from "./memory-extraction-store";
import { deleteConversationCascade } from "./delete-cascade";
import { ensureLocalUser } from "./local-user";
import { FRESH_LOCAL_D1_TIMEOUT_MS, openLocalD1, type LocalD1 } from "./test/local-d1";
import {
  v2ChapterTable,
  v2ChunkTable,
  v2ClipTable,
  v2ConversationTable,
  v2ForeshadowTable,
  v2ForeshadowUnlockTable,
  v2GenerationMemoryTable,
  v2GenerationTable,
  v2ImageGenerationTable,
  v2LedgerTable,
  v2MemoryJobTable,
  v2MemorySourceTable,
  v2MemoryTable,
  v2MemoryTombstoneTable,
  v2MemoryUseTable,
  v2MessageMarkTable,
  v2MessageTable,
  v2R2ObjectReservationTable,
  v2StoryTable,
  v2SummaryTable,
  v2VideoGenerationTable,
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

const count = async (local: LocalD1, sql: string, ...values: string[]): Promise<number> => {
  const row = await local.d1
    .prepare(sql)
    .bind(...values)
    .first<{ n: number }>();
  return Number(row?.n ?? 0);
};

const remainingForConversation = async (
  local: LocalD1,
  conversationId: string,
): Promise<Record<string, number>> => {
  const counts: Record<string, number> = {};
  const msgSub = "SELECT id FROM v2_message WHERE conversation_id = ?";
  const genSub = "SELECT id FROM v2_generation WHERE conversation_id = ?";
  const memSub = "SELECT id FROM v2_memory WHERE conversation_id = ?";
  const queries: [string, string][] = [
    ["v2_conversation", "SELECT COUNT(*) n FROM v2_conversation WHERE id = ?"],
    ["v2_message", "SELECT COUNT(*) n FROM v2_message WHERE conversation_id = ?"],
    ["v2_chunk", `SELECT COUNT(*) n FROM v2_chunk WHERE message_id IN (${msgSub})`],
    ["v2_summary", "SELECT COUNT(*) n FROM v2_summary WHERE conversation_id = ?"],
    ["v2_ledger", "SELECT COUNT(*) n FROM v2_ledger WHERE conversation_id = ?"],
    ["v2_generation", "SELECT COUNT(*) n FROM v2_generation WHERE conversation_id = ?"],
    ["v2_memory", "SELECT COUNT(*) n FROM v2_memory WHERE conversation_id = ?"],
    [
      "v2_generation_memory",
      `SELECT COUNT(*) n FROM v2_generation_memory WHERE generation_id IN (${genSub}) OR memory_id IN (${memSub})`,
    ],
    ["v2_memory_use", "SELECT COUNT(*) n FROM v2_memory_use WHERE conversation_id = ?"],
    ["v2_memory_job", "SELECT COUNT(*) n FROM v2_memory_job WHERE conversation_id = ?"],
    ["v2_memory_source", `SELECT COUNT(*) n FROM v2_memory_source WHERE memory_id IN (${memSub})`],
    ["v2_memory_tombstone", "SELECT COUNT(*) n FROM v2_memory_tombstone WHERE conversation_id = ?"],
    [
      "v2_foreshadow_unlock",
      "SELECT COUNT(*) n FROM v2_foreshadow_unlock WHERE conversation_id = ?",
    ],
    ["v2_message_mark", "SELECT COUNT(*) n FROM v2_message_mark WHERE conversation_id = ?"],
    ["v2_image_generation", "SELECT COUNT(*) n FROM v2_image_generation WHERE conversation_id = ?"],
    ["v2_video_generation", "SELECT COUNT(*) n FROM v2_video_generation WHERE conversation_id = ?"],
    [
      "v2_r2_object_reservation",
      "SELECT COUNT(*) n FROM v2_r2_object_reservation WHERE conversation_id = ?",
    ],
    ["legacy_message", "SELECT COUNT(*) n FROM message WHERE conversation_id = ?"],
    ["legacy_conversation", "SELECT COUNT(*) n FROM conversation WHERE id = ?"],
    [
      "legacy_message_feedback",
      "SELECT COUNT(*) n FROM message_feedback WHERE conversation_id = ?",
    ],
    [
      "legacy_scene_state",
      "SELECT COUNT(*) n FROM conversation_scene_state WHERE conversation_id = ?",
    ],
    [
      "legacy_scene_body_fluid",
      "SELECT COUNT(*) n FROM conversation_scene_body_fluid WHERE conversation_id = ?",
    ],
    ["legacy_scene_bookmark", "SELECT COUNT(*) n FROM scene_bookmark WHERE conversation_id = ?"],
    ["legacy_share", "SELECT COUNT(*) n FROM conversation_share WHERE conversation_id = ?"],
    [
      "legacy_memory_note",
      "SELECT COUNT(*) n FROM memory_note WHERE source_message_id IN (SELECT id FROM message WHERE conversation_id = ?)",
    ],
  ];
  for (const [label, sql] of queries) {
    const placeholders = (sql.match(/\?/g) ?? []).length;
    counts[label] = await count(
      local,
      sql,
      ...new Array<string>(placeholders).fill(conversationId),
    );
  }
  return counts;
};

describe("deleteConversationCascade", () => {
  let local: LocalD1;
  let persistRoot: string;

  beforeAll(async () => {
    persistRoot = await mkdtemp(join(tmpdir(), "delete-conversation-test-"));
    local = await openLocalD1({ persistRoot });
    await ensureLocalUser(local.db);
  }, FRESH_LOCAL_D1_TIMEOUT_MS);

  afterAll(async () => {
    await local?.dispose();
    await rm(persistRoot, { recursive: true, force: true });
  });

  const seedConversationTree = async (
    characterId: string,
    conversationId: string,
    storyId: string,
    foreshadowId: string,
  ) => {
    const now = Date.now();
    await local.db.insert(v2ConversationTable).values({
      id: conversationId,
      userId: "local",
      characterId,
      threadId: conversationId,
      promptVersion: "test",
      storyId,
      createdAt: now,
      updatedAt: now,
    });
    // 移行済み会話は旧表にも同じ id の原本が残る。v2 側だけ消して原本の本文・画像を
    // 残すと、会話削除にならない。
    await local.db.insert(conversationTable).values({
      id: conversationId,
      userId: "local",
      characterId,
      title: "移行元の会話",
      createdAt: now,
      updatedAt: now,
    });
    await local.db.insert(v2MessageTable).values({
      id: `msg-${conversationId}`,
      conversationId,
      turn: 1,
      role: "user",
      content: "こんにちは",
      imageKey: `images/${conversationId}-msg.png`,
      createdAt: now,
    });
    await local.db.insert(messageTable).values({
      id: `msg-${conversationId}`,
      userId: "local",
      conversationId,
      characterId,
      role: "user",
      content: "移行元の本文",
      imageKey: `images/${conversationId}-legacy.png`,
      createdAt: now,
    });
    await local.db.insert(messageFeedbackTable).values({
      messageId: `msg-${conversationId}`,
      userId: "local",
      conversationId,
      characterId,
      rating: "good",
      messageContent: "評価した本文",
      createdAt: now,
      updatedAt: now,
    });
    await local.db.insert(conversationSceneStateTable).values({
      conversationId,
      updatedAt: now,
    });
    await local.db.insert(conversationSceneBodyFluidTable).values({
      conversationId,
      tag: "scene-tag",
    });
    await local.db.insert(sceneBookmarkTable).values({
      id: `bookmark-${conversationId}`,
      userId: "local",
      conversationId,
      messageId: `msg-${conversationId}`,
      title: "ブックマーク",
      snippet: "保存した抜粋",
      characterName: "キャラ",
      createdAt: now,
    });
    await local.db.insert(conversationShareTable).values({
      id: `share-${conversationId}`,
      conversationId,
      userId: "local",
      payload: '{"messages":[]}',
      createdAt: now,
    });
    await local.db.insert(memoryNoteTable).values({
      id: `note-${conversationId}`,
      userId: "local",
      characterId,
      content: "旧記憶",
      sourceMessageId: `msg-${conversationId}`,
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
    await local.db.insert(v2LedgerTable).values({
      conversationId,
      turn: 1,
      ledgerJson: "{}",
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
    await local.db.insert(v2GenerationMemoryTable).values({
      generationId: `gen-${conversationId}`,
      memoryId: `mem-${conversationId}`,
      rank: 1,
      via: "search",
    });
    await local.db.insert(v2MemoryUseTable).values({
      conversationId,
      turn: 1,
      memoryId: `mem-${conversationId}`,
      createdAt: now,
    });
    await local.db.insert(v2MemoryJobTable).values({
      id: `job-${conversationId}`,
      conversationId,
      userId: "local",
      characterId,
      sourceMessageId: `msg-${conversationId}`,
      sourceTurn: 1,
      createdAt: now,
      updatedAt: now,
    });
    await local.db.insert(v2MemorySourceTable).values({
      memoryId: `mem-${conversationId}`,
      sourceMessageId: `msg-${conversationId}`,
      sourceContentHash: "hash",
      importance: 1,
    });
    await local.db.insert(v2MemoryTombstoneTable).values({
      conversationId,
      contentHash: `tombstone-${conversationId}`,
      content: "消した記憶",
      createdAt: now,
    });
    await local.db.insert(v2ForeshadowUnlockTable).values({
      conversationId,
      foreshadowId,
      unlockedTurn: 1,
      unlockedBy: "model",
      createdAt: now,
    });
    await local.db.insert(v2MessageMarkTable).values({
      messageId: `msg-${conversationId}`,
      conversationId,
      kind: "keep",
      createdAt: now,
    });
    await local.db.insert(v2ImageGenerationTable).values({
      id: `img-${conversationId}`,
      conversationId,
      characterId,
      model: "test",
      prompt: "p",
      status: "ok",
      imageKey: `images/${conversationId}-gen.png`,
      createdAt: now,
    });
    await local.db.insert(v2VideoGenerationTable).values({
      id: `vid-${conversationId}`,
      conversationId,
      characterId,
      model: "test",
      prompt: "p",
      durationSeconds: 5,
      resolution: "480p",
      status: "ok",
      videoKey: `videos/${conversationId}-gen.mp4`,
      createdAt: now,
    });
    await local.db.insert(v2R2ObjectReservationTable).values({
      objectKey: `images/${conversationId}-reserved.png`,
      conversationId,
      createdAt: now,
    });
  };

  it("会話に紐づく行だけを消し、別会話・キャラ・物語・クリップは残す", async () => {
    const character = await createCharacterWithVersion(local.db, "local", content("残るキャラ"));
    const now = Date.now();
    const target = `conv-target-${character.id}`;
    const other = `conv-other-${character.id}`;
    const storyId = `story-${character.id}`;
    const foreshadowId = `foreshadow-${character.id}`;
    await local.db.insert(v2StoryTable).values({
      id: storyId,
      userId: "local",
      characterId: character.id,
      title: "物語",
      createdAt: now,
      updatedAt: now,
    });
    await local.db.insert(v2ChapterTable).values({
      id: `chapter-${character.id}`,
      storyId,
      ord: 1,
      imageKey: `images/${character.id}-chapter.png`,
      createdAt: now,
      updatedAt: now,
    });
    await local.db.insert(v2ForeshadowTable).values({
      id: foreshadowId,
      storyId,
      hint: "暗示",
      condition: "条件",
      reveal: "種明かし",
      ord: 1,
      createdAt: now,
      updatedAt: now,
    });
    await local.db.insert(v2ClipTable).values({
      id: `clip-${character.id}`,
      userId: "local",
      characterId: character.id,
      model: "test",
      prompt: "p",
      status: "ok",
      videoKey: `videos/${character.id}-clip.mp4`,
      createdAt: now,
    });
    await seedConversationTree(character.id, target, storyId, foreshadowId);
    await seedConversationTree(character.id, other, storyId, foreshadowId);

    const seeded = await remainingForConversation(local, target);
    expect(Object.entries(seeded).filter(([, n]) => n === 0)).toEqual([]);

    const result = await deleteConversationCascade(local.d1, target, character.id, "local");
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.memories).toEqual([{ id: `mem-${target}`, content: "記憶" }]);
      expect(result.r2Keys).toContain(`images/${target}-msg.png`);
      expect(result.r2Keys).toContain(`images/${target}-legacy.png`);
      expect(result.r2Keys).toContain(`images/${target}-gen.png`);
      expect(result.r2Keys).toContain(`videos/${target}-gen.mp4`);
      expect(result.r2Keys).toContain(`images/${target}-reserved.png`);
      expect(result.r2Keys).not.toContain(`images/${other}-msg.png`);
      expect(result.r2Keys).not.toContain(`images/${other}-legacy.png`);
      expect(result.r2Keys).not.toContain(`videos/${character.id}-clip.mp4`);
    }

    const remaining = await remainingForConversation(local, target);
    for (const [label, n] of Object.entries(remaining)) {
      if (label === "v2_r2_object_reservation") {
        expect(n, "途中生成を追う予約だけは残す").toBe(1);
      } else {
        expect(n, `${label} が残っている`).toBe(0);
      }
    }
    const otherRemaining = await remainingForConversation(local, other);
    for (const [label, n] of Object.entries(otherRemaining)) {
      expect(n, `別会話の ${label} が消えている`).toBeGreaterThan(0);
    }
    expect(
      await local.db.select().from(characterTable).where(eq(characterTable.id, character.id)).all(),
    ).toHaveLength(1);
    expect(
      await local.db.select().from(v2StoryTable).where(eq(v2StoryTable.id, storyId)).all(),
    ).toHaveLength(1);
    expect(
      await local.db
        .select()
        .from(v2ClipTable)
        .where(eq(v2ClipTable.id, `clip-${character.id}`))
        .all(),
    ).toHaveLength(1);
  });

  it("削除開始の tombstone を外部削除より先に置き、消した会話への再插入を止める", async () => {
    const character = await createCharacterWithVersion(
      local.db,
      "local",
      content("削除競合のキャラ"),
    );
    const now = Date.now();
    const conversationId = `conv-tombstone-${character.id}`;
    await local.db.insert(v2ConversationTable).values({
      id: conversationId,
      userId: "local",
      characterId: character.id,
      threadId: conversationId,
      promptVersion: "test",
      createdAt: now,
      updatedAt: now,
    });

    let tombstonesBeforeExternal = 0;
    await expect(
      deleteConversationCascade(local.d1, conversationId, character.id, "local", async () => {
        const row = await local.d1
          .prepare("SELECT COUNT(*) n FROM v2_conversation_tombstone WHERE id = ?")
          .bind(conversationId)
          .first<{ n: number }>();
        tombstonesBeforeExternal = Number(row?.n ?? 0);
        throw new Error("forced external failure");
      }),
    ).rejects.toThrow("forced external failure");
    expect(tombstonesBeforeExternal).toBe(1);

    // 外部削除で止まった時は削除をやめたのと同じ状態へ戻す。残った会話へはまた書ける。
    await local.db.insert(v2MessageTable).values({
      id: `late-msg-${conversationId}`,
      conversationId,
      turn: 1,
      role: "assistant",
      content: "遅れて届いた返事",
      createdAt: now,
    });
    expect(
      await count(
        local,
        "SELECT COUNT(*) n FROM v2_conversation_tombstone WHERE id = ?",
        conversationId,
      ),
    ).toBe(0);

    const retry = await deleteConversationCascade(local.d1, conversationId, character.id, "local");
    expect(retry.ok).toBe(true);
    expect(
      await count(local, "SELECT COUNT(*) n FROM v2_conversation WHERE id = ?", conversationId),
    ).toBe(0);
    expect(
      await count(
        local,
        "SELECT COUNT(*) n FROM v2_conversation_tombstone WHERE id = ?",
        conversationId,
      ),
    ).toBe(1);

    const blockedWrites = [
      local.db.insert(v2MessageTable).values({
        id: `late-msg-2-${conversationId}`,
        conversationId,
        turn: 1,
        role: "assistant",
        content: "遅れて届いた返事",
        createdAt: now,
      }),
      local.db.insert(v2R2ObjectReservationTable).values({
        objectKey: `images/${conversationId}-late-reserved.png`,
        conversationId,
        createdAt: now,
      }),
      local.db.insert(conversationTable).values({
        id: conversationId,
        userId: "local",
        characterId: character.id,
        title: "蘇った旧会話",
        createdAt: now,
        updatedAt: now,
      }),
      local.db.insert(messageTable).values({
        id: `late-legacy-msg-${conversationId}`,
        userId: "local",
        conversationId,
        characterId: character.id,
        role: "assistant",
        content: "遅れて届いた旧本文",
        createdAt: now,
      }),
      local.db.insert(v2GenerationTable).values({
        id: `late-gen-${conversationId}`,
        conversationId,
        turn: 1,
        model: "test-model",
        promptVersion: "test",
        systemPrompt: "sys",
        requestJson: "{}",
        status: "ok",
        createdAt: now,
      }),
      local.db.insert(v2MemoryTable).values({
        id: `late-mem-${conversationId}`,
        conversationId,
        kind: "fact",
        content: "遅れて抽出された記憶",
        createdAt: now,
      }),
      local.db.insert(v2ImageGenerationTable).values({
        id: `late-img-${conversationId}`,
        conversationId,
        characterId: character.id,
        model: "test",
        prompt: "p",
        status: "ok",
        imageKey: `images/${conversationId}-late.png`,
        createdAt: now,
      }),
      local.db.insert(v2VideoGenerationTable).values({
        id: `late-vid-${conversationId}`,
        conversationId,
        characterId: character.id,
        model: "test",
        prompt: "p",
        durationSeconds: 5,
        resolution: "480p",
        status: "ok",
        videoKey: `videos/${conversationId}-late.mp4`,
        createdAt: now,
      }),
    ];
    for (const write of blockedWrites) {
      await expect(write).rejects.toThrow();
    }
  });

  it("D1 だけ消えたやり直しでも、残った予約キーと未索引記憶の掃除対象を返す", async () => {
    const character = await createCharacterWithVersion(
      local.db,
      "local",
      content("やり直しのキャラ"),
    );
    const target = `conv-retry-${character.id}`;
    const storyId = `story-retry-${character.id}`;
    const foreshadowId = `foreshadow-retry-${character.id}`;
    const now = Date.now();
    await local.db.insert(v2StoryTable).values({
      id: storyId,
      userId: "local",
      characterId: character.id,
      title: "物語",
      createdAt: now,
      updatedAt: now,
    });
    await local.db.insert(v2ForeshadowTable).values({
      id: foreshadowId,
      storyId,
      hint: "暗示",
      condition: "条件",
      reveal: "種明かし",
      ord: 1,
      createdAt: now,
      updatedAt: now,
    });
    await seedConversationTree(character.id, target, storyId, foreshadowId);

    const first = await deleteConversationCascade(local.d1, target, character.id, "local");
    expect(first.ok).toBe(true);
    expect(
      await count(
        local,
        "SELECT COUNT(*) n FROM v2_memory_vector_cleanup WHERE conversation_id = ?",
        target,
      ),
    ).toBe(1);

    const retry = await deleteConversationCascade(local.d1, target, character.id, "local");
    expect(retry.ok).toBe(true);
    if (retry.ok) {
      expect(retry.r2Keys).toContain(`images/${target}-reserved.png`);
      expect(retry.memories).toEqual([
        { id: `mem-${target}`, contentHash: await hashMemorySource("記憶") },
      ]);
    }
  });

  it("他のキャラの会話と存在しない会話を拒否する", async () => {
    const owner = await createCharacterWithVersion(local.db, "local", content("持ち主のキャラ"));
    const otherCharacter = await createCharacterWithVersion(local.db, "local", content("別キャラ"));
    const now = Date.now();
    const conversationId = `conv-owner-${owner.id}`;
    await local.db.insert(v2ConversationTable).values({
      id: conversationId,
      userId: "local",
      characterId: owner.id,
      threadId: conversationId,
      promptVersion: "test",
      createdAt: now,
      updatedAt: now,
    });

    await expect(
      deleteConversationCascade(local.d1, conversationId, otherCharacter.id, "local"),
    ).resolves.toEqual({ ok: false, reason: "not-owner" });
    await expect(
      deleteConversationCascade(local.d1, "missing", owner.id, "local"),
    ).resolves.toEqual({ ok: false, reason: "not-found" });
  });
});
