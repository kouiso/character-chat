// #354: キャラ単位の解除カスケードの検証。会話・記憶・画像の木が全部消えること、
// 無関係なキャラの行が残ること、R2 キーが削除より先に集まることを確かめる。
// 件数が D1 の束縛変数の上限（100）を超えても消えること、batch の途中失敗で
// 行が半分消えないこと、旧名義のキャラもアカウント削除で消えることを固定する。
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
import { userTable } from "../../../src/schema/user";

import { createCharacterWithVersion } from "./character-version-store";
import {
  deleteAccountCascade,
  deleteCharacterCascade,
  type CascadeDeletePayload,
} from "./delete-cascade";
import { ensureLocalUser } from "./local-user";
import { FRESH_LOCAL_D1_TIMEOUT_MS, openLocalD1, type LocalD1 } from "./test/local-d1";
import {
  v2CatalogCommentTable,
  v2CatalogLikeTable,
  v2ChapterTable,
  v2CharacterDocumentChunkTable,
  v2CharacterDocumentTable,
  v2CharacterKeepTable,
  v2CharacterPublishTable,
  v2CharacterVoiceTable,
  v2ChunkTable,
  v2ClipTable,
  v2ConversationTable,
  v2FollowTable,
  v2BoardPostTable,
  v2ForeshadowTable,
  v2ForeshadowUnlockTable,
  v2GenerationMemoryTable,
  v2GenerationTable,
  v2GroupMemberTable,
  v2GroupMemoryTable,
  v2GroupMessageTable,
  v2GroupTable,
  v2ImageGenerationTable,
  v2LedgerTable,
  v2LoreEntryTable,
  v2MemoryJobTable,
  v2MemorySourceTable,
  v2MemoryTable,
  v2MemoryTombstoneTable,
  v2MemoryUseTable,
  v2MessageMarkTable,
  v2MessageTable,
  v2PushSubscriptionTable,
  v2StoryTable,
  v2SummaryTable,
  v2UserSettingsTable,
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

// カスケードが消すと言っている表を全部数える。削除後に 0 であることの確認を
// 1 か所にまとめ、表の追加忘れが試験の穴にならないようにする
const countByCharacter = async (
  local: LocalD1,
  sql: string,
  ...values: string[]
): Promise<number> => {
  const row = await local.d1
    .prepare(sql)
    .bind(...values)
    .first<{ n: number }>();
  return Number(row?.n ?? 0);
};

const WORK_TABLES = ["v2_clip", "v2_story", "v2_chapter", "v2_foreshadow"];

const remainingForCharacter = async (
  local: LocalD1,
  characterId: string,
): Promise<Record<string, number>> => {
  const counts: Record<string, number> = {};
  const convSub = "SELECT id FROM v2_conversation WHERE character_id = ?";
  const msgSub = `SELECT id FROM v2_message WHERE conversation_id IN (${convSub})`;
  const genSub = `SELECT id FROM v2_generation WHERE conversation_id IN (${convSub})`;
  const memSub = `SELECT id FROM v2_memory WHERE conversation_id IN (${convSub})`;
  const storySub = "SELECT id FROM v2_story WHERE character_id = ?";
  const docSub = "SELECT id FROM v2_character_document WHERE character_id = ?";
  const queries: [string, string][] = [
    ["character", "SELECT COUNT(*) n FROM character WHERE id = ?"],
    ["character_version", "SELECT COUNT(*) n FROM character_version WHERE character_id = ?"],
    ["character_revision", "SELECT COUNT(*) n FROM character_revision WHERE character_id = ?"],
    ["v2_conversation", "SELECT COUNT(*) n FROM v2_conversation WHERE character_id = ?"],
    ["v2_message", `SELECT COUNT(*) n FROM v2_message WHERE conversation_id IN (${convSub})`],
    ["v2_chunk", `SELECT COUNT(*) n FROM v2_chunk WHERE message_id IN (${msgSub})`],
    ["v2_summary", `SELECT COUNT(*) n FROM v2_summary WHERE conversation_id IN (${convSub})`],
    ["v2_ledger", `SELECT COUNT(*) n FROM v2_ledger WHERE conversation_id IN (${convSub})`],
    ["v2_generation", `SELECT COUNT(*) n FROM v2_generation WHERE conversation_id IN (${convSub})`],
    ["v2_memory", `SELECT COUNT(*) n FROM v2_memory WHERE conversation_id IN (${convSub})`],
    [
      "v2_generation_memory",
      `SELECT COUNT(*) n FROM v2_generation_memory WHERE generation_id IN (${genSub}) OR memory_id IN (${memSub})`,
    ],
    ["v2_memory_use", `SELECT COUNT(*) n FROM v2_memory_use WHERE conversation_id IN (${convSub})`],
    ["v2_memory_job", "SELECT COUNT(*) n FROM v2_memory_job WHERE character_id = ?"],
    ["v2_memory_source", `SELECT COUNT(*) n FROM v2_memory_source WHERE memory_id IN (${memSub})`],
    [
      "v2_memory_tombstone",
      `SELECT COUNT(*) n FROM v2_memory_tombstone WHERE conversation_id IN (${convSub})`,
    ],
    ["v2_image_generation", "SELECT COUNT(*) n FROM v2_image_generation WHERE character_id = ?"],
    ["v2_video_generation", "SELECT COUNT(*) n FROM v2_video_generation WHERE character_id = ?"],
    ["v2_clip", "SELECT COUNT(*) n FROM v2_clip WHERE character_id = ?"],
    ["v2_lore_entry", "SELECT COUNT(*) n FROM v2_lore_entry WHERE character_id = ?"],
    ["v2_story", "SELECT COUNT(*) n FROM v2_story WHERE character_id = ?"],
    ["v2_chapter", `SELECT COUNT(*) n FROM v2_chapter WHERE story_id IN (${storySub})`],
    ["v2_foreshadow", `SELECT COUNT(*) n FROM v2_foreshadow WHERE story_id IN (${storySub})`],
    [
      "v2_foreshadow_unlock",
      `SELECT COUNT(*) n FROM v2_foreshadow_unlock WHERE conversation_id IN (${convSub})`,
    ],
    [
      "v2_character_document_chunk",
      `SELECT COUNT(*) n FROM v2_character_document_chunk WHERE document_id IN (${docSub})`,
    ],
    [
      "v2_character_document",
      "SELECT COUNT(*) n FROM v2_character_document WHERE character_id = ?",
    ],
    ["v2_character_voice", "SELECT COUNT(*) n FROM v2_character_voice WHERE character_id = ?"],
    ["v2_character_keep", "SELECT COUNT(*) n FROM v2_character_keep WHERE character_id = ?"],
    ["v2_character_publish", "SELECT COUNT(*) n FROM v2_character_publish WHERE character_id = ?"],
    ["v2_catalog_like", "SELECT COUNT(*) n FROM v2_catalog_like WHERE character_id = ?"],
    ["v2_catalog_comment", "SELECT COUNT(*) n FROM v2_catalog_comment WHERE character_id = ?"],
    ["v2_group_member", "SELECT COUNT(*) n FROM v2_group_member WHERE character_id = ?"],
    ["v2_group_memory", "SELECT COUNT(*) n FROM v2_group_memory WHERE character_id = ?"],
    [
      "v2_message_mark",
      `SELECT COUNT(*) n FROM v2_message_mark WHERE conversation_id IN (${convSub})`,
    ],
    ["legacy_conversation", "SELECT COUNT(*) n FROM conversation WHERE character_id = ?"],
    [
      "legacy_message",
      "SELECT COUNT(*) n FROM message WHERE conversation_id IN (SELECT id FROM conversation WHERE character_id = ?)",
    ],
    [
      "legacy_message_feedback",
      "SELECT COUNT(*) n FROM message_feedback WHERE conversation_id IN (SELECT id FROM conversation WHERE character_id = ?)",
    ],
    [
      "legacy_scene_state",
      "SELECT COUNT(*) n FROM conversation_scene_state WHERE conversation_id IN (SELECT id FROM conversation WHERE character_id = ?)",
    ],
    [
      "legacy_scene_body_fluid",
      "SELECT COUNT(*) n FROM conversation_scene_body_fluid WHERE conversation_id IN (SELECT id FROM conversation WHERE character_id = ?)",
    ],
    [
      "legacy_scene_bookmark",
      "SELECT COUNT(*) n FROM scene_bookmark WHERE conversation_id IN (SELECT id FROM conversation WHERE character_id = ?)",
    ],
    [
      "legacy_share",
      "SELECT COUNT(*) n FROM conversation_share WHERE conversation_id IN (SELECT id FROM conversation WHERE character_id = ?)",
    ],
    ["legacy_memory_note", "SELECT COUNT(*) n FROM memory_note WHERE character_id = ?"],
  ];
  for (const [label, sql] of queries) {
    // `?` はすべてキャラ id（会話 id は後続の個別確認で使う）
    const count = (sql.match(/\?/g) ?? []).length;
    counts[label] = await countByCharacter(
      local,
      sql,
      ...new Array<string>(count).fill(characterId),
    );
  }
  return counts;
};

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

  // カスケードが触る表へ1件ずつ行を入れる。試験が通っても触っていない表があれば
  // 消え残りに気づけないので、網羅すること自体を目的にする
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
      contentHash: "tombstone-hash",
      content: "消した記憶",
      createdAt: now,
    });
    await local.db.insert(v2MessageMarkTable).values({
      messageId: `msg-${conversationId}`,
      conversationId,
      kind: "keep",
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
    await local.db.insert(v2VideoGenerationTable).values({
      id: `vid-${characterId}`,
      conversationId,
      characterId,
      model: "test",
      prompt: "p",
      durationSeconds: 5,
      resolution: "480p",
      status: "ok",
      videoKey: `videos/${characterId}-gen.mp4`,
      createdAt: now,
    });
    await local.db.insert(v2ClipTable).values({
      id: `clip-${characterId}`,
      userId: "local",
      characterId,
      model: "test",
      prompt: "p",
      status: "ok",
      videoKey: `videos/${characterId}-clip.mp4`,
      createdAt: now,
    });
    await local.db.insert(v2LoreEntryTable).values({
      id: `lore-${characterId}`,
      userId: "local",
      characterId,
      keyword: "鍵",
      content: "資料",
      createdAt: now,
      updatedAt: now,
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
      comicKeys: JSON.stringify([`images/${characterId}-comic.png`]),
      videoKey: `videos/${characterId}-chapter.mp4`,
      createdAt: now,
      updatedAt: now,
    });
    await local.db.insert(v2ForeshadowTable).values({
      id: `foreshadow-${characterId}`,
      storyId: `story-${characterId}`,
      hint: "暗示",
      condition: "条件",
      reveal: "種明かし",
      ord: 1,
      createdAt: now,
      updatedAt: now,
    });
    await local.db.insert(v2ForeshadowUnlockTable).values({
      conversationId,
      foreshadowId: `foreshadow-${characterId}`,
      unlockedTurn: 1,
      unlockedBy: "model",
      createdAt: now,
    });
    await local.db.insert(v2CharacterDocumentTable).values({
      id: `doc-${characterId}`,
      userId: "local",
      characterId,
      title: "資料",
      r2Key: `docs/${characterId}.txt`,
      mime: "text/plain",
      byteSize: 10,
      createdAt: now,
    });
    await local.db.insert(v2CharacterDocumentChunkTable).values({
      id: `docchunk-${characterId}`,
      documentId: `doc-${characterId}`,
      seq: 0,
      content: "本文",
      vectorId: `vec-${characterId}`,
    });
    await local.db.insert(v2CharacterVoiceTable).values({
      characterId,
      engine: "voicevox",
      speakerId: "1",
      speed: 1,
      pitch: 0,
      intonation: 1,
      updatedAt: now,
    });
    await local.db.insert(v2CharacterKeepTable).values({
      characterId,
      userId: "local",
      keptAt: now,
    });
    await local.db.insert(v2CharacterPublishTable).values({
      characterId,
      userId: "local",
      summary: "紹介",
      publishedAt: now,
      createdAt: now,
    });
    await local.db.insert(v2CatalogLikeTable).values({
      characterId,
      userId: "local",
      createdAt: now,
    });
    await local.db.insert(v2CatalogCommentTable).values({
      id: `comment-${characterId}`,
      characterId,
      userId: "local",
      body: "コメント",
      createdAt: now,
    });
    // グループの所属と記憶（グループ本体は共有の履歴なので残る設計）
    await local.db.insert(v2GroupTable).values({
      id: `group-${characterId}`,
      userId: "local",
      title: "場",
      promptVersion: "test",
      createdAt: now,
      updatedAt: now,
    });
    await local.db.insert(v2GroupMemberTable).values({
      id: `gm-${characterId}`,
      groupId: `group-${characterId}`,
      characterId,
      position: 1,
      createdAt: now,
    });
    await local.db.insert(v2GroupMemoryTable).values({
      id: `gmem-${characterId}`,
      groupId: `group-${characterId}`,
      characterId,
      content: "場の記憶",
      createdAt: now,
    });
    await local.db.insert(v2GroupMessageTable).values({
      id: `gmsg-${characterId}`,
      groupId: `group-${characterId}`,
      turn: 1,
      speakerCharacterId: characterId,
      content: "場の発言",
      createdAt: now,
    });
    // v1 の旧会話木
    await local.db.insert(conversationTable).values({
      id: `legacy-conv-${characterId}`,
      userId: "local",
      characterId,
      title: "旧会話",
      createdAt: now,
      updatedAt: now,
    });
    await local.db.insert(messageTable).values({
      id: `legacy-msg-${characterId}`,
      userId: "local",
      conversationId: `legacy-conv-${characterId}`,
      characterId,
      role: "user",
      content: "旧本文",
      imageKey: `images/${characterId}-legacy.png`,
      createdAt: now,
    });
    await local.db.insert(messageFeedbackTable).values({
      messageId: `legacy-msg-${characterId}`,
      userId: "local",
      conversationId: `legacy-conv-${characterId}`,
      characterId,
      rating: "good",
      messageContent: "旧評価本文",
      createdAt: now,
      updatedAt: now,
    });
    await local.db.insert(conversationSceneStateTable).values({
      conversationId: `legacy-conv-${characterId}`,
      updatedAt: now,
    });
    await local.db.insert(conversationSceneBodyFluidTable).values({
      conversationId: `legacy-conv-${characterId}`,
      tag: "scene-tag",
    });
    await local.db.insert(sceneBookmarkTable).values({
      id: `legacy-bookmark-${characterId}`,
      userId: "local",
      conversationId: `legacy-conv-${characterId}`,
      messageId: `legacy-msg-${characterId}`,
      title: "旧ブックマーク",
      snippet: "旧抜粋",
      characterName: "キャラ",
      createdAt: now,
    });
    await local.db.insert(conversationShareTable).values({
      id: `legacy-share-${characterId}`,
      conversationId: `legacy-conv-${characterId}`,
      userId: "local",
      payload: '{"messages":[]}',
      createdAt: now,
    });
    await local.db.insert(memoryNoteTable).values({
      id: `legacy-note-${characterId}`,
      userId: "local",
      characterId,
      content: "旧記憶",
      sourceMessageId: `legacy-msg-${characterId}`,
      createdAt: now,
    });
  };

  it("会話・記憶・画像は消え、ストーリー・クリップと無関係なキャラは残る", async () => {
    const target = await createCharacterWithVersion(local.db, "local", content("消すキャラ"));
    const other = await createCharacterWithVersion(local.db, "local", content("残るキャラ"));
    await seedCharacterTree(target.id, `conv-${target.id}`);
    await seedCharacterTree(other.id, `conv-${other.id}`);

    const seeded = await remainingForCharacter(local, target.id);
    // シードが全表へ行き渡っていること自体を固定する（0 の表があれば試験の穴）
    const emptyTables = Object.entries(seeded)
      .filter(([, n]) => n === 0)
      .map(([label]) => label);
    expect(emptyTables).toEqual([]);

    const result = await deleteCharacterCascade(local.d1, target.id, "local");
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.r2Keys).toContain(`images/${target.id}-msg.png`);
      expect(result.r2Keys).toContain(`images/${target.id}-gen.png`);
      expect(result.r2Keys).not.toContain(`images/${target.id}-chapter.png`);
      expect(result.r2Keys).not.toContain(`images/${target.id}-comic.png`);
      expect(result.r2Keys).not.toContain(`videos/${target.id}-chapter.mp4`);
      expect(result.r2Keys).toContain(`videos/${target.id}-gen.mp4`);
      expect(result.r2Keys).not.toContain(`videos/${target.id}-clip.mp4`);
      expect(result.r2Keys).toContain(`docs/${target.id}.txt`);
      expect(result.r2Keys).toContain(`images/${target.id}-legacy.png`);
      // 無関係なキャラのキーは集めない
      expect(result.r2Keys).not.toContain(`images/${other.id}-msg.png`);
    }

    const remaining = await remainingForCharacter(local, target.id);
    for (const [label, n] of Object.entries(remaining)) {
      // 自分の作品は残す。行の数は消す前と同じ
      if (WORK_TABLES.includes(label)) expect(n, `${label} が減った`).toBe(seeded[label]);
      else expect(n, `${label} が残っている`).toBe(0);
    }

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
    // グループ本体は共有の履歴なので残る設計
    expect(
      await countByCharacter(
        local,
        "SELECT COUNT(*) n FROM v2_group WHERE id = ?",
        `group-${target.id}`,
      ),
    ).toBe(1);
  });

  it("メッセージ・記憶・generation が 100 件を超えるキャラも全部消える", async () => {
    // D1 の束縛変数は 1 文あたり 100 個まで。id を集めて inArray に渡す形だと
    // この件数で削除が失敗する（#198・#199・#201 で経験済み）。
    // `IN (SELECT ...)` の形なら件数に関係なくキャラ id だけを束縛する。
    const target = await createCharacterWithVersion(local.db, "local", content("大量のキャラ"));
    const conversationId = `conv-bulk-${target.id}`;
    const now = Date.now();
    await local.db.insert(v2ConversationTable).values({
      id: conversationId,
      userId: "local",
      characterId: target.id,
      threadId: conversationId,
      promptVersion: "test",
      createdAt: now,
      updatedAt: now,
    });
    const ROWS = 105;
    for (let i = 0; i < ROWS; i += 1) {
      await local.db.insert(v2MessageTable).values({
        id: `bulk-msg-${target.id}-${i}`,
        conversationId,
        turn: i + 1,
        role: "user",
        content: `本文${i}`,
        createdAt: now,
      });
      await local.db.insert(v2GenerationTable).values({
        id: `bulk-gen-${target.id}-${i}`,
        conversationId,
        turn: i + 1,
        model: "test-model",
        promptVersion: "test",
        systemPrompt: "sys",
        requestJson: "{}",
        status: "ok",
        createdAt: now,
      });
      await local.db.insert(v2MemoryTable).values({
        id: `bulk-mem-${target.id}-${i}`,
        conversationId,
        kind: "fact",
        content: `記憶${i}`,
        createdAt: now,
      });
    }

    const result = await deleteCharacterCascade(local.d1, target.id, "local");
    expect(result.ok).toBe(true);
    expect(
      await countByCharacter(
        local,
        "SELECT COUNT(*) n FROM v2_message WHERE conversation_id = ?",
        conversationId,
      ),
    ).toBe(0);
    expect(
      await countByCharacter(
        local,
        "SELECT COUNT(*) n FROM v2_generation WHERE conversation_id = ?",
        conversationId,
      ),
    ).toBe(0);
    expect(
      await countByCharacter(
        local,
        "SELECT COUNT(*) n FROM v2_memory WHERE conversation_id = ?",
        conversationId,
      ),
    ).toBe(0);
    expect(
      await countByCharacter(local, "SELECT COUNT(*) n FROM character WHERE id = ?", target.id),
    ).toBe(0);
  });

  it("batch が失敗した時は行が1件も消えず、再実行できる", async () => {
    // 逐次の削除だと途中失敗で木が半分消え、R2 キーだけが失われて実体が孤児になる。
    // 削除が batch 1 回にまとまっていることを、失敗を差し込んで固定する。
    const target = await createCharacterWithVersion(local.db, "local", content("失敗するキャラ"));
    await seedCharacterTree(target.id, `conv-${target.id}`);

    let batchCalls = 0;
    const failingD1 = {
      prepare: local.d1.prepare.bind(local.d1),
      batch: async () => {
        batchCalls += 1;
        throw new Error("forced batch failure");
      },
    } as unknown as D1Database;

    await expect(deleteCharacterCascade(failingD1, target.id, "local")).rejects.toThrow(
      "forced batch failure",
    );
    expect(batchCalls).toBe(1);

    // 1 件も消えていない（逐次の削除に退行すると、ここで残数が減って落ちる）
    const remaining = await remainingForCharacter(local, target.id);
    for (const [label, n] of Object.entries(remaining)) {
      expect(n, `${label} が途中で消えている`).toBeGreaterThan(0);
    }

    // 失敗のあとそのまま再実行して全部消える
    const retry = await deleteCharacterCascade(local.d1, target.id, "local");
    expect(retry.ok).toBe(true);
    const after = await remainingForCharacter(local, target.id);
    for (const [label, n] of Object.entries(after)) {
      if (!WORK_TABLES.includes(label)) expect(n, `${label} が残っている`).toBe(0);
    }
  });

  it("外部実体の削除に失敗した時は D1 を残し、再実行できる", async () => {
    const target = await createCharacterWithVersion(local.db, "local", content("外部失敗キャラ"));
    await seedCharacterTree(target.id, `conv-${target.id}`);

    const payloads: CascadeDeletePayload[] = [];
    await expect(
      deleteCharacterCascade(local.d1, target.id, "local", async (payload) => {
        payloads.push(payload);
        throw new Error("forced external failure");
      }),
    ).rejects.toThrow("forced external failure");

    expect(payloads).toHaveLength(1);
    expect(payloads[0]?.r2Keys).toContain(`images/${target.id}-msg.png`);
    expect(payloads[0]?.memories).toEqual([
      expect.objectContaining({ id: `mem-conv-${target.id}`, content: "記憶" }),
    ]);

    // 外部削除で止まった時は D1 の batch へ進まない。鍵と記憶本文が残るので retry できる。
    const remaining = await remainingForCharacter(local, target.id);
    for (const [label, n] of Object.entries(remaining)) {
      expect(n, `${label} が途中で消えている`).toBeGreaterThan(0);
    }

    const retry = await deleteCharacterCascade(local.d1, target.id, "local");
    expect(retry.ok).toBe(true);
    const after = await remainingForCharacter(local, target.id);
    for (const [label, n] of Object.entries(after)) {
      if (!WORK_TABLES.includes(label)) expect(n, `${label} が残っている`).toBe(0);
    }
  });

  it("持ち主でないユーザーの削除は拒否する", async () => {
    const created = await createCharacterWithVersion(local.db, "local", content("他人のキャラ"));
    const result = await deleteCharacterCascade(local.d1, created.id, "someone-else");
    expect(result).toEqual({ ok: false, reason: "not-owner" });
    expect(
      await local.db.select().from(characterTable).where(eq(characterTable.id, created.id)).all(),
    ).toHaveLength(1);
  });

  it("存在しないキャラは not-found", async () => {
    const result = await deleteCharacterCascade(local.d1, "no-such-id", "local");
    expect(result).toEqual({ ok: false, reason: "not-found" });
  });

  it("deleteAccountCascade はユーザーのキャラと設定・グループを全部消す", async () => {
    const created = await createCharacterWithVersion(local.db, "local", content("アカウント削除"));
    await seedCharacterTree(created.id, `conv-${created.id}`);
    await local.db
      .insert(v2UserSettingsTable)
      .values({
        userId: "local",
        updatedAt: Date.now(),
      })
      .onConflictDoNothing();
    const now = Date.now();
    await local.db.insert(v2PushSubscriptionTable).values({
      id: `push-${created.id}`,
      userId: "local",
      endpoint: `https://example.invalid/${created.id}`,
      p256dh: "x",
      auth: "y",
      createdAt: now,
    });
    await local.db.insert(v2FollowTable).values({
      userId: "local",
      kind: "character",
      targetId: created.id,
      createdAt: now,
    });
    await local.db.insert(v2BoardPostTable).values({
      id: `board-${created.id}`,
      userId: "local",
      body: "投稿",
      createdAt: now,
    });

    const result = await deleteAccountCascade(local.d1, ["local"]);
    expect(result.r2Keys).toContain(`videos/${created.id}-clip.mp4`);
    for (const label of WORK_TABLES) {
      expect((await remainingForCharacter(local, created.id))[label], label).toBe(0);
    }
    expect(result.memories).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: `mem-conv-${created.id}`, content: "記憶" }),
      ]),
    );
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
    // グループは本体も中身も消える（アカウント削除では共有の履歴ごと消す）
    expect(
      await countByCharacter(
        local,
        "SELECT COUNT(*) n FROM v2_group WHERE id = ?",
        `group-${created.id}`,
      ),
    ).toBe(0);
    expect(
      await countByCharacter(
        local,
        "SELECT COUNT(*) n FROM v2_group_member WHERE group_id = ?",
        `group-${created.id}`,
      ),
    ).toBe(0);
    expect(
      await countByCharacter(
        local,
        "SELECT COUNT(*) n FROM v2_group_memory WHERE group_id = ?",
        `group-${created.id}`,
      ),
    ).toBe(0);
    expect(
      await countByCharacter(
        local,
        "SELECT COUNT(*) n FROM v2_group_message WHERE group_id = ?",
        `group-${created.id}`,
      ),
    ).toBe(0);
    expect(
      await countByCharacter(
        local,
        "SELECT COUNT(*) n FROM v2_push_subscription WHERE user_id = ?",
        "local",
      ),
    ).toBe(0);
    expect(
      await countByCharacter(
        local,
        "SELECT COUNT(*) n FROM v2_board_post WHERE user_id = ?",
        "local",
      ),
    ).toBe(0);
  });

  it("deleteAccountCascade は、先に消したキャラの残った作品も全部消す", async () => {
    const created = await createCharacterWithVersion(local.db, "local", content("先に消すキャラ"));
    await seedCharacterTree(created.id, `conv-${created.id}`);
    await deleteCharacterCascade(local.d1, created.id, "local");

    const result = await deleteAccountCascade(local.d1, ["local"]);
    expect(result.r2Keys).toEqual(
      expect.arrayContaining([
        `videos/${created.id}-clip.mp4`,
        `images/${created.id}-chapter.png`,
        `images/${created.id}-comic.png`,
        `videos/${created.id}-chapter.mp4`,
      ]),
    );
    const remaining = await remainingForCharacter(local, created.id);
    for (const label of WORK_TABLES) expect(remaining[label], label).toBe(0);
  });

  it("deleteAccountCascade も外部削除の失敗ではキャラを消さない", async () => {
    const created = await createCharacterWithVersion(
      local.db,
      "local",
      content("外部失敗アカウント"),
    );
    await seedCharacterTree(created.id, `conv-${created.id}`);

    await expect(
      deleteAccountCascade(local.d1, ["local"], async () => {
        throw new Error("forced account external failure");
      }),
    ).rejects.toThrow("forced account external failure");
    expect(
      await local.db.select().from(characterTable).where(eq(characterTable.id, created.id)).all(),
    ).toHaveLength(1);
  });

  it("deleteAccountCascade は旧名義のキャラと行も全部消す", async () => {
    // 移行で残った旧名義のキャラはマイ画面に本人の物として並ぶ。
    // local だけを消すと旧名義の木が残り、再ログインで再び見えてしまう。
    const legacyUserId = "legacy-user-1";
    await local.db
      .insert(userTable)
      .values({ id: legacyUserId, email: "legacy@example.invalid", createdAt: Date.now() })
      .onConflictDoNothing();
    const legacyChar = await createCharacterWithVersion(
      local.db,
      legacyUserId,
      content("旧名義のキャラ"),
    );
    // 旧名義のキャラの木（シードは user 固定なので、旧名義で個別に最低限を入れる）
    const now = Date.now();
    const convId = `conv-${legacyChar.id}`;
    await local.db.insert(v2ConversationTable).values({
      id: convId,
      userId: legacyUserId,
      characterId: legacyChar.id,
      threadId: convId,
      promptVersion: "test",
      createdAt: now,
      updatedAt: now,
    });
    await local.db.insert(v2MessageTable).values({
      id: `msg-${convId}`,
      conversationId: convId,
      turn: 1,
      role: "user",
      content: "旧名義の本文",
      imageKey: `images/${legacyChar.id}-legacy-owned.png`,
      createdAt: now,
    });

    const result = await deleteAccountCascade(local.d1, ["local", legacyUserId]);
    expect(result.r2Keys).toContain(`images/${legacyChar.id}-legacy-owned.png`);
    expect(
      await local.db
        .select()
        .from(characterTable)
        .where(eq(characterTable.id, legacyChar.id))
        .all(),
    ).toHaveLength(0);
    expect(
      await local.db
        .select()
        .from(v2ConversationTable)
        .where(eq(v2ConversationTable.characterId, legacyChar.id))
        .all(),
    ).toHaveLength(0);
    expect(
      await countByCharacter(
        local,
        "SELECT COUNT(*) n FROM v2_message WHERE conversation_id = ?",
        convId,
      ),
    ).toBe(0);
  });

  describe("公式キャラと話した人のアカウント削除", () => {
    const ownerId = "legacy-official-owner";
    const otherUserId = "other-user";

    // 公式キャラの行は、取り込んだ時の名義（本人の旧名義に入る事がある）で持たれている
    const seedOfficial = async (name: string) => {
      const now = Date.now();
      await local.db
        .insert(userTable)
        .values([
          { id: ownerId, email: "owner@example.invalid", createdAt: now },
          { id: otherUserId, email: "other@example.invalid", createdAt: now },
        ])
        .onConflictDoNothing();
      const official = await createCharacterWithVersion(local.db, ownerId, content(name));
      await local.db
        .update(characterTable)
        .set({ isOfficial: true })
        .where(eq(characterTable.id, official.id));
      const conversationId = `conv-${official.id}`;
      await seedCharacterTree(official.id, conversationId);
      // 出どころの発言を持たない旧記憶は、会話からは辿れない
      await local.db.insert(memoryNoteTable).values({
        id: `loose-note-${official.id}`,
        userId: "local",
        characterId: official.id,
        content: "出どころの無い旧記憶",
        createdAt: now,
      });
      return { id: official.id, conversationId };
    };

    // 同じ公式キャラと話した別の人の行。v2 と旧表の両方に置く
    const seedOtherUser = async (characterId: string) => {
      const now = Date.now();
      const conversationId = `other-${characterId}`;
      const owned = { characterId, userId: otherUserId, createdAt: now };
      await local.db.insert(v2ConversationTable).values({
        ...owned,
        id: conversationId,
        threadId: conversationId,
        promptVersion: "test",
        updatedAt: now,
      });
      await local.db.insert(v2MessageTable).values({
        id: `msg-${conversationId}`,
        conversationId,
        turn: 1,
        role: "user",
        content: "別の人の本文",
        imageKey: `images/${conversationId}.png`,
        createdAt: now,
      });
      await local.db.insert(v2MemoryTable).values({
        id: `mem-${conversationId}`,
        conversationId,
        kind: "fact",
        content: "別の人の記憶",
        createdAt: now,
      });
      await local.db
        .insert(v2CharacterKeepTable)
        .values({ characterId, userId: otherUserId, keptAt: now });
      await local.db
        .insert(conversationTable)
        .values({ ...owned, id: `legacy-${conversationId}`, title: "別の人", updatedAt: now });
      await local.db.insert(messageTable).values({
        ...owned,
        id: `legacy-msg-${conversationId}`,
        conversationId: `legacy-${conversationId}`,
        role: "user",
        content: "別の人の旧本文",
        imageKey: `images/legacy-${conversationId}.png`,
      });
      await local.db
        .insert(memoryNoteTable)
        .values({ ...owned, id: `note-${conversationId}`, content: "別の人の旧記憶" });
      return conversationId;
    };

    // 会話と記憶にぶら下がる表。公式キャラの持ち物（版・資料・声・公開）は入れない
    const TALK_TABLES = [
      "v2_conversation",
      "v2_message",
      "v2_chunk",
      "v2_summary",
      "v2_ledger",
      "v2_generation",
      "v2_memory",
      "v2_generation_memory",
      "v2_memory_use",
      "v2_memory_job",
      "v2_memory_source",
      "v2_memory_tombstone",
      "v2_image_generation",
      "v2_video_generation",
      "v2_foreshadow_unlock",
      "v2_message_mark",
      "v2_character_keep",
      "legacy_conversation",
      "legacy_message",
      "legacy_message_feedback",
      "legacy_scene_state",
      "legacy_scene_body_fluid",
      "legacy_scene_bookmark",
      "legacy_share",
      "legacy_memory_note",
    ];

    it("本人の会話・記憶・とっておくは v2 も旧表も消え、R2 の鍵と記憶も渡す", async () => {
      const { id, conversationId } = await seedOfficial("公式の子");
      const seeded = await remainingForCharacter(local, id);
      for (const label of TALK_TABLES) expect(seeded[label], label).toBeGreaterThan(0);

      const payloads: CascadeDeletePayload[] = [];
      const result = await deleteAccountCascade(local.d1, ["local"], async (payload) => {
        payloads.push(payload);
      });

      const after = await remainingForCharacter(local, id);
      for (const label of TALK_TABLES) expect(after[label], `${label} が残っている`).toBe(0);
      // 子から親を辿る数え方では、親が消えた後の消し残りが見えないので、会話の id でも数える
      for (const table of ["v2_message", "v2_memory", "v2_summary", "v2_generation", "v2_ledger"]) {
        const sql = `SELECT COUNT(*) n FROM ${table} WHERE conversation_id = ?`;
        expect(await countByCharacter(local, sql, conversationId), table).toBe(0);
      }
      const sent = payloads.flatMap((payload) => payload.r2Keys);
      for (const keys of [sent, result.r2Keys]) {
        expect(keys).toEqual(
          expect.arrayContaining([
            `images/${id}-msg.png`,
            `images/${id}-gen.png`,
            `videos/${id}-gen.mp4`,
            `images/${id}-legacy.png`,
          ]),
        );
      }
      expect(payloads.flatMap((payload) => payload.memories)).toContainEqual({
        id: `mem-${conversationId}`,
        content: "記憶",
      });
    });

    it("公式キャラその物・ほかの利用者の行・公式の資料の R2 は消さない", async () => {
      const { id } = await seedOfficial("残る公式の子");
      const otherConversationId = await seedOtherUser(id);

      const result = await deleteAccountCascade(local.d1, ["local", ownerId]);

      const after = await remainingForCharacter(local, id);
      for (const label of ["character", "character_version", "character_revision"]) {
        expect(after[label], label).toBe(1);
      }
      for (const label of ["v2_character_document", "v2_character_voice", "v2_character_publish"]) {
        expect(after[label], label).toBe(1);
      }
      // 本人の分が消えて、別の人の分だけが残る
      for (const label of [
        "v2_conversation",
        "v2_message",
        "v2_memory",
        "v2_character_keep",
        "legacy_conversation",
        "legacy_message",
        "legacy_memory_note",
      ]) {
        expect(after[label], label).toBe(1);
      }
      expect(result.r2Keys).not.toContain(`docs/${id}.txt`);
      expect(result.r2Keys).not.toContain(`images/${otherConversationId}.png`);
      expect(result.r2Keys).not.toContain(`images/legacy-${otherConversationId}.png`);
    });

    it("外部の実体を消せない時は会話を残し、書ける状態に戻して、やり直しで消える", async () => {
      const { id, conversationId } = await seedOfficial("外部で失敗する公式の子");
      await expect(
        deleteAccountCascade(local.d1, ["local"], async (payload) => {
          if (payload.r2Keys.includes(`images/${id}-msg.png`)) throw new Error("r2 failure");
        }),
      ).rejects.toThrow("r2 failure");

      const held = await remainingForCharacter(local, id);
      for (const label of TALK_TABLES) expect(held[label], label).toBeGreaterThan(0);
      const tombstones = "SELECT COUNT(*) n FROM v2_conversation_tombstone WHERE id = ?";
      expect(await countByCharacter(local, tombstones, conversationId)).toBe(0);

      await deleteAccountCascade(local.d1, ["local"]);
      const after = await remainingForCharacter(local, id);
      for (const label of TALK_TABLES) expect(after[label], label).toBe(0);
      expect(await countByCharacter(local, tombstones, conversationId)).toBe(1);
    });

    it("鍵と記憶が多くても、外部の削除へは 100 件ずつ渡す", async () => {
      const { conversationId } = await seedOfficial("記憶の多い公式の子");
      await local.db.batch([
        local.db.insert(v2MemoryTable).values({
          id: `many-${conversationId}`,
          conversationId,
          kind: "fact",
          content: "多い記憶",
          createdAt: 1,
        }),
        ...Array.from({ length: 120 }, (_, index) =>
          local.db.insert(v2MemoryTable).values({
            id: `many-${conversationId}-${index}`,
            conversationId,
            kind: "fact",
            content: `多い記憶${index}`,
            createdAt: 1,
          }),
        ),
      ]);
      const sizes: number[] = [];
      const ids = new Set<string>();
      await deleteAccountCascade(local.d1, ["local"], async (payload) => {
        sizes.push(payload.memories.length, payload.r2Keys.length);
        for (const memory of payload.memories) ids.add(memory.id);
      });
      expect(Math.max(...sizes)).toBeLessThanOrEqual(100);
      // seed の 1 件と、ここで足した 121 件
      expect(ids.size).toBe(122);
    });
  });
});
