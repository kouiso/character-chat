// v2 リビルド用テーブル宣言。既存テーブル（character 等）は src/schema/* 側の宣言を再 export して使う。
// 列名・制約は drizzle/0070_v2_tables.sql と一致させる。
import { sql } from "drizzle-orm";
import {
  type AnySQLiteColumn,
  blob,
  check,
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

import { characterTable } from "../../../src/schema/character";

export const v2ConversationTable = sqliteTable(
  "v2_conversation",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    legacySourceUserId: text("legacy_source_user_id"),
    characterId: text("character_id")
      .notNull()
      .references(() => characterTable.id),
    title: text("title").notNull().default(""),
    // 利用者が決めた「ふたりの関係」（#305）。"" は決めていない。
    relation: text("relation").notNull().default(""),
    // どこから巻き戻したか（#311）。巻き戻していない会話は NULL。
    rewoundFrom: integer("rewound_from"),
    threadId: text("thread_id").notNull(),
    promptVersion: text("prompt_version").notNull(),
    // 会話開始時のキャラ版を固定する。旧会話は NULL のまま character 行を使う。
    characterVersionId: text("character_version_id"),
    // 会話とストーリーを結ぶ入口（#371）。既存会話は NULL のまま動かす。
    storyId: text("story_id").references((): AnySQLiteColumn => v2StoryTable.id, {
      onDelete: "set null",
    }),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [
    index("v2_conversation_user_updated_idx").on(table.userId, table.updatedAt),
    // 出会う一覧が利用者×キャラの最終会話時刻(MAX)を引くので 3 列の索引が要る
    index("v2_conversation_user_character_updated_idx").on(
      table.userId,
      table.characterId,
      table.updatedAt,
    ),
  ],
);

// 削除を始めた会話の墓標。本文や所有者を残さず、遅れて届く生成結果だけを止める。
// D1 の FK 連鎖に頼れないため、削除済み会話への再插入は migration の trigger が拒否する。
export const v2ConversationTombstoneTable = sqliteTable("v2_conversation_tombstone", {
  id: text("id").primaryKey(),
  createdAt: integer("created_at").notNull(),
});

// R2 へ置く前に予約するキー。DB 保存まで終わった行は消し、途中で失敗した分だけ
// 削除処理が拾えるように残す。本文ではなくランダムなキーだけを置く。
export const v2R2ObjectReservationTable = sqliteTable("v2_r2_object_reservation", {
  objectKey: text("object_key").primaryKey(),
  conversationId: text("conversation_id").notNull(),
  createdAt: integer("created_at").notNull(),
});

// キャラの版。content_json が正で、character 表の同名列は互換ミラー。
// 版は不変（INSERT専用）で、現在版は character.current_version_id の参照切替。
export const characterVersionTable = sqliteTable(
  "character_version",
  {
    id: text("id").primaryKey(),
    characterId: text("character_id")
      .notNull()
      .references(() => characterTable.id),
    ownerUserId: text("owner_user_id").notNull(),
    version: integer("version").notNull(),
    schemaVersion: integer("schema_version").notNull().default(1),
    contentJson: text("content_json").notNull(),
    // 同内容の再送で版を増やさんよう canonical contentJson の SHA-256 で一意にする。
    contentHash: text("content_hash").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("character_version_character_hash_unique").on(table.characterId, table.contentHash),
    uniqueIndex("character_version_character_version_unique").on(table.characterId, table.version),
    index("character_version_character_idx").on(table.characterId),
  ],
);

export const characterRevisionTable = sqliteTable(
  "character_revision",
  {
    characterId: text("character_id")
      .notNull()
      .references(() => characterTable.id),
    revision: integer("revision").notNull(),
    versionId: text("version_id")
      .notNull()
      .references(() => characterVersionTable.id),
    action: text("action", {
      enum: ["create", "update", "restore", "legacy"],
    }).notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.characterId, table.revision] }),
    index("character_revision_character_idx").on(table.characterId),
  ],
);

export const v2MessageTable = sqliteTable(
  "v2_message",
  {
    id: text("id").primaryKey(),
    conversationId: text("conversation_id")
      .notNull()
      .references(() => v2ConversationTable.id),
    turn: integer("turn").notNull(),
    role: text("role", { enum: ["user", "assistant"] }).notNull(),
    content: text("content").notNull(),
    action: text("action"),
    dialogue: text("dialogue"),
    inner: text("inner"),
    generationId: text("generation_id"),
    // 実行先（OpenRouter provider 名）と上流の生成 id。generation 表を持たん話しかけ・
    // 単発返事でも返事を作った実行先が残る（RIT-100）。
    provider: text("provider"),
    upstreamId: text("upstream_id"),
    // v2 で生成した画像メッセージの R2 キー。旧 message 表の image_key ではなく、
    // v2 メッセージへ直接持たせる（旧表は移行済み行だけが join で拾われる）。
    imageKey: text("image_key"),
    // RIT-202: 枝分かれ。同じ (conversation, turn, role) の代替系列は branch_no で
    // 区別し、表示対象は active=1 の1本だけ。戻る/進むは active の張り替えでやる
    // （消すと記憶の出処 cascade が消えるので行は残す）。
    // active の 2 = 戻した時の印。読み手は = 1 か <> 1 で見る。
    branchNo: integer("branch_no").notNull().default(0),
    active: integer("active").notNull().default(1),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    // 表示対象は (会話,ターン,役割) につき1本。代替系列は active=0 で眠らせる。
    uniqueIndex("v2_message_active_idx")
      .on(table.conversationId, table.turn, table.role)
      .where(sql`${table.active} = 1`),
    uniqueIndex("v2_message_branch_idx").on(
      table.conversationId,
      table.turn,
      table.role,
      table.branchNo,
    ),
    // エンジンの履歴窓は最新側から必要件数だけ読む。昇順 index を逆走すると turn 内の
    // 役割順が逆になるため、混合順を持つ index が無いと SQLite は全行を一時並べ替えへ入れる。
    index("v2_message_window_idx")
      .on(table.conversationId, sql`${table.turn} desc`, table.role)
      .where(sql`${table.active} = 1`),
    check("v2_message_role_check", sql`${table.role} in ('user','assistant')`),
  ],
);

export const v2ChunkTable = sqliteTable(
  "v2_chunk",
  {
    id: text("id").primaryKey(),
    messageId: text("message_id")
      .notNull()
      .references(() => v2MessageTable.id),
    seq: integer("seq").notNull(),
    text: text("text").notNull(),
    judgeJson: text("judge_json").notNull(),
    attempt: integer("attempt").notNull().default(1),
    // 塊を画面へ出す予定時刻。既存行は NULL（出し分け側は created_at へ倒す）。
    sendAt: integer("send_at"),
    // 1 = 判定で落ちて配らんかった塊。理由は judge_json に残す（RIT-70）。
    dropped: integer("dropped").notNull().default(0),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [uniqueIndex("v2_chunk_message_seq_idx").on(table.messageId, table.seq)],
);

// 窓から押し出された履歴の巻き取り要約（RIT-72）。level 1 = 押し出し分の要約、
// level 2 = レベル 1 がたまった分のまとめ直し。from_turn/to_turn は要約が覆うターン
// 番号の範囲（両端を含む）。covered_to は旧来の「履歴先頭から何件を吸収したか」で、
// not null のまま残すので新しい行には to_turn と同じ値を入れるが、新しいコードは読まん。
// 行は消さず、置き換えで無効になったら invalidated_at に時刻を入れる。
export const v2SummaryTable = sqliteTable(
  "v2_summary",
  {
    id: text("id").primaryKey(),
    conversationId: text("conversation_id")
      .notNull()
      .references(() => v2ConversationTable.id),
    level: integer("level").notNull(),
    coveredTo: integer("covered_to").notNull(),
    // 要約が覆うターンの範囲（両端を含む）。旧行は null で、新しい読み方（listActive）から外れる。
    fromTurn: integer("from_turn"),
    toTurn: integer("to_turn"),
    text: text("text").notNull(),
    // 要約の元にした会話（ターン番号・役割・本文の並び）の SHA-256。取りこぼした無効化を
    // 拾う網（FR-8）。要約の係だけが確かめ、compose は見ん。
    sourceHash: text("source_hash"),
    // ターン N 以降が置き換わった時に立つ時刻。行は消さず、指示文にも画面にも使わん。
    invalidatedAt: integer("invalidated_at"),
    // 記憶の削除・書き換えで触れた文が残っとる可能性があるので、伏せ直しが済むまで
    // 指示文から外す印（RIT-94）。1 = 伏せ直し待ち。
    redactPending: integer("redact_pending").notNull().default(0),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    index("v2_summary_conversation_idx").on(table.conversationId, table.level, table.coveredTo),
    index("v2_summary_active_idx").on(
      table.conversationId,
      table.invalidatedAt,
      table.level,
      table.toTurn,
    ),
    // 同じ範囲・同じ元の要約を二度作らんための冪等キー（FR-6）。
    uniqueIndex("v2_summary_range_uq").on(
      table.conversationId,
      table.level,
      table.fromTurn,
      table.toTurn,
      table.sourceHash,
    ),
  ],
);

export const v2LedgerTable = sqliteTable(
  "v2_ledger",
  {
    conversationId: text("conversation_id")
      .notNull()
      .references(() => v2ConversationTable.id),
    turn: integer("turn").notNull(),
    ledgerJson: text("ledger_json").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [primaryKey({ columns: [table.conversationId, table.turn] })],
);

export const v2GenerationTable = sqliteTable(
  "v2_generation",
  {
    id: text("id").primaryKey(),
    conversationId: text("conversation_id")
      .notNull()
      .references(() => v2ConversationTable.id),
    turn: integer("turn").notNull(),
    model: text("model").notNull(),
    // 実行先（OpenRouter provider 名）と上流の生成 id。規約確認・課金照合に使う（RIT-100）。
    provider: text("provider"),
    upstreamId: text("upstream_id"),
    promptVersion: text("prompt_version").notNull(),
    systemPrompt: text("system_prompt").notNull(),
    requestJson: text("request_json").notNull(),
    rawOutput: text("raw_output"),
    usageJson: text("usage_json"),
    latencyMs: integer("latency_ms"),
    status: text("status", { enum: ["ok", "error", "aborted"] }).notNull(),
    error: text("error"),
    // RIT-102: 逃げ道チェーンの試行履歴（JSON 配列）と、掛けた締切 ms。
    attemptsJson: text("attempts_json"),
    timeoutMs: integer("timeout_ms"),
    // 層ごとの使用字数と窓の境目（RIT-71）。旧行は NULL。request_json は変えん。
    contextUsageJson: text("context_usage_json"),
    // 記憶の取り出しがどういう条件で走ったか（RIT-84）。検査は zod 側（既存行は NULL）。
    memoryRetrieval: text("memory_retrieval"),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    index("v2_generation_conv_turn_idx").on(table.conversationId, table.turn),
    check("v2_generation_status_check", sql`${table.status} in ('ok','error','aborted')`),
  ],
);

export const v2MemoryTable = sqliteTable(
  "v2_memory",
  {
    id: text("id").primaryKey(),
    conversationId: text("conversation_id")
      .notNull()
      .references(() => v2ConversationTable.id),
    kind: text("kind", { enum: ["fact", "summary", "preference"] }).notNull(),
    content: text("content").notNull(),
    // 手で固定した記憶は類似度に負けても指示文へ入る（RIT-92）。手で足した記憶は 1 が既定。
    pinned: integer("pinned").notNull().default(0),
    sourceTurn: integer("source_turn"),
    // bge-m3 1024 次元 float32 の生バイト（script/rag/ingest.ts の rag_chunk と同形式）。M0 は NULL のまま。
    embedding: blob("embedding", { mode: "buffer" }),
    createdAt: integer("created_at").notNull(),
    // 抽出が付ける主題ラベル。同じ主題の新しい記憶に置き換わった印が supersededBy（RIT-86）。
    subject: text("subject").notNull().default(""),
    supersededBy: text("superseded_by"),
    // 論理削除（RIT-94）。30 秒の復元窓が過ぎたら物理削除する。読む道は全部
    // deleted_at is null で除くので、窓の中でも指示文には入らん。
    deletedAt: integer("deleted_at"),
    // 手直しの世代。論理削除・復元・書き換えで +1（楽観排他・並び替えの拠り所）。
    revision: integer("revision").notNull().default(1),
    // 記憶の置き場（RIT-92）。画面の4節と同じ区分。自動抽出が付け、手では入力時に選ぶ。
    // 既存行・抽出が分類を返さんかった行は 'long' へ倒す。
    category: text("category", { enum: ["long", "recent", "relation", "future"] })
      .notNull()
      .default("long"),
    // 出どころ（RIT-92）。'extracted' = 自動抽出、'manual' = 手で足した・旧来の手動行。
    // 手動行の id は `jobId:index` 形ではないので移行は id の形で仕分ける。
    origin: text("origin", { enum: ["extracted", "manual"] })
      .notNull()
      .default("extracted"),
    // 手で内容を直した時刻。NULL = まだ一度も直していない（バッジの拠り所）。
    editedAt: integer("edited_at"),
  },
  (table) => [
    index("v2_memory_conv_kind_idx").on(table.conversationId, table.kind),
    index("v2_memory_conv_active_idx").on(table.conversationId, table.deletedAt, table.category),
    // category/origin は ALTER TABLE で足したので既存の v2_memory には CHECK を
    // 宣言できん（SQLite は ALTER で CHECK を足せない）。値の検査は API の zod と
    // 抽出契約側が担う。enum 宣言は TS 側の型だけに効く。
    check("v2_memory_kind_check", sql`${table.kind} in ('fact','summary','preference')`),
  ],
);

// RIT-84: ある生成で指示文へ実際に入った記憶。入った順（rank）と入った経由
// （pinned=手で固定 / search=束ねの検索）を残して「キャラが忘れた」を辿れるようにする。
export const v2GenerationMemoryTable = sqliteTable(
  "v2_generation_memory",
  {
    generationId: text("generation_id")
      .notNull()
      .references(() => v2GenerationTable.id),
    memoryId: text("memory_id")
      .notNull()
      .references(() => v2MemoryTable.id, { onDelete: "cascade" }),
    rank: integer("rank").notNull(),
    via: text("via").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.generationId, table.memoryId] }),
    index("v2_generation_memory_memory_idx").on(table.memoryId),
    check("v2_generation_memory_via_check", sql`${table.via} in ('pinned','search')`),
  ],
);

// 最新の返事の指示文へ入った記憶（RIT-92）。「さっきの返事で使った」バッジの正本。
// memory_id に外部キーは張らん: 記憶は論理削除→物理削除で行ごと消えるので、
// 参照を張ると掃除ごと消える・残るのどちらでも不自然になる。読む側は常に
// v2_memory と突き合わせるので、孤立行は単に無視される。
// RIT-84 で v2_generation_memory に一本化したので新規書き込みはせん（読みだけ残す）。
export const v2MemoryUseTable = sqliteTable(
  "v2_memory_use",
  {
    conversationId: text("conversation_id")
      .notNull()
      .references(() => v2ConversationTable.id, { onDelete: "cascade" }),
    turn: integer("turn").notNull(),
    memoryId: text("memory_id").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [primaryKey({ columns: [table.conversationId, table.turn, table.memoryId] })],
);

export const v2MemoryJobTable = sqliteTable(
  "v2_memory_job",
  {
    id: text("id").primaryKey(),
    conversationId: text("conversation_id")
      .notNull()
      .references(() => v2ConversationTable.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull(),
    characterId: text("character_id").notNull(),
    sourceMessageId: text("source_message_id")
      .notNull()
      .references(() => v2MessageTable.id, { onDelete: "cascade" }),
    sourceTurn: integer("source_turn").notNull(),
    state: text("state", { enum: ["pending", "queued", "completed", "failed"] })
      .notNull()
      .default("pending"),
    publishAttempts: integer("publish_attempts").notNull().default(0),
    // 索引（埋め込み→upsert→D1 保存）の失敗回数（RIT-74）。5 に届くと error_code='index_failed'。
    indexAttempts: integer("index_attempts").notNull().default(0),
    errorCode: text("error_code"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [index("v2_memory_job_pending").on(table.conversationId, table.state)],
);

export const v2MemorySourceTable = sqliteTable("v2_memory_source", {
  memoryId: text("memory_id")
    .primaryKey()
    .references(() => v2MemoryTable.id, { onDelete: "cascade" }),
  sourceMessageId: text("source_message_id")
    .notNull()
    .references(() => v2MessageTable.id, { onDelete: "cascade" }),
  sourceContentHash: text("source_content_hash").notNull(),
  importance: integer("importance").notNull(),
  validFrom: text("valid_from"),
  validUntil: text("valid_until"),
});

// グループ会話（同じ場）。1場=1行。メンバーは v2_group_member。
export const v2GroupTable = sqliteTable("v2_group", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  title: text("title").notNull(),
  // 場面と進め方（#329・#330）。古い行は空の場面・おまかせになる。
  scene: text("scene").notNull().default(""),
  userRole: text("user_role").notNull().default(""),
  lead: text("lead", { enum: ["auto", "user", "member"] })
    .notNull()
    .default("auto"),
  replyCount: integer("reply_count").notNull().default(2),
  showInner: integer("show_inner").notNull().default(1),
  promptVersion: text("prompt_version").notNull(),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

export const v2GroupMemberTable = sqliteTable(
  "v2_group_member",
  {
    id: text("id").primaryKey(),
    groupId: text("group_id")
      .notNull()
      .references(() => v2GroupTable.id, { onDelete: "cascade" }),
    characterId: text("character_id").notNull(),
    position: integer("position").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("v2_group_member_unique").on(table.groupId, table.characterId),
    index("v2_group_member_group_idx").on(table.groupId, table.position),
  ],
);

// 場の発言。speaker_character_id が NULL ならユーザー。turn は場内の連番。
export const v2GroupMessageTable = sqliteTable(
  "v2_group_message",
  {
    id: text("id").primaryKey(),
    groupId: text("group_id")
      .notNull()
      .references(() => v2GroupTable.id, { onDelete: "cascade" }),
    turn: integer("turn").notNull(),
    speakerCharacterId: text("speaker_character_id"),
    content: text("content").notNull(),
    // 声混ざり検査の記録（RIT-112）。NULL は未検査。
    voiceMismatch: integer("voice_mismatch"),
    generationId: text("generation_id"),
    // 実行先（OpenRouter provider 名）。照合は generation_id の上流 id で（RIT-100）。
    provider: text("provider"),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("v2_group_message_turn_unique").on(table.groupId, table.turn),
    index("v2_group_message_speaker_idx").on(table.groupId, table.speakerCharacterId),
  ],
);

// 場での出来事は場にいたキャラだけの記憶へ（RIT-111: その場にいなかったキャラは知らん）。
export const v2GroupMemoryTable = sqliteTable(
  "v2_group_memory",
  {
    id: text("id").primaryKey(),
    groupId: text("group_id")
      .notNull()
      .references(() => v2GroupTable.id, { onDelete: "cascade" }),
    characterId: text("character_id").notNull(),
    content: text("content").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [index("v2_group_memory_character_idx").on(table.characterId, table.groupId)],
);

// #348: 資料（ロアブック）。語を登録し、その語が会話に出た時だけ生成へ渡す。
// 利用者×キャラ単位で持つ。他の人の資料の利用は範囲外なので共有の列は持たん。
export const v2LoreEntryTable = sqliteTable(
  "v2_lore_entry",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    characterId: text("character_id")
      .notNull()
      .references(() => characterTable.id, { onDelete: "cascade" }),
    keyword: text("keyword").notNull(),
    content: text("content").notNull(),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [
    // 同じ語を二重に登録させん。完全一致で引く以上、重複は渡す資料の二重化になる。
    // 先頭を character_id にして、キャラ削除の cascade が子行を索引で引けるようにする。
    uniqueIndex("v2_lore_entry_keyword_uq").on(table.characterId, table.userId, table.keyword),
  ],
);

// #372: ストーリーに仕込む伏線の定義。会話をまたいで同じ定義を使う。
// reveal は解放するまで生成へ渡さん。持ち主はストーリー側（v2_story.user_id）で決まるので列を重ねて持たん。
export const v2ForeshadowTable = sqliteTable(
  "v2_foreshadow",
  {
    id: text("id").primaryKey(),
    storyId: text("story_id")
      .notNull()
      .references(() => v2StoryTable.id, { onDelete: "cascade" }),
    hint: text("hint").notNull(),
    condition: text("condition").notNull(),
    reveal: text("reveal").notNull(),
    ord: integer("ord").notNull(),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [index("idx_v2_foreshadow_story").on(table.storyId, table.ord)],
);

// #372: 会話ごとの解放の記録。伏線か会話のどちらが消えても、この行は残さん。
export const v2ForeshadowUnlockTable = sqliteTable(
  "v2_foreshadow_unlock",
  {
    conversationId: text("conversation_id")
      .notNull()
      .references(() => v2ConversationTable.id, { onDelete: "cascade" }),
    foreshadowId: text("foreshadow_id")
      .notNull()
      .references(() => v2ForeshadowTable.id, { onDelete: "cascade" }),
    unlockedTurn: integer("unlocked_turn").notNull(),
    unlockedBy: text("unlocked_by", { enum: ["model", "manual"] }).notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.conversationId, table.foreshadowId] }),
    // 伏線の削除が子行を索引で引けるようにする（主キーの先頭は会話側）。
    index("idx_v2_foreshadow_unlock_foreshadow").on(table.foreshadowId),
  ],
);

// Web Push の購読。端末ごとに1行。話しかけの着信に使う。
export const v2PushSubscriptionTable = sqliteTable(
  "v2_push_subscription",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    endpoint: text("endpoint").notNull(),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("v2_push_subscription_endpoint_idx").on(table.endpoint),
    index("v2_push_subscription_user_idx").on(table.userId),
  ],
);

// 会話起点の画像生成記録（RIT-182）。成功・失敗ともに1回の起動で1行残し、
// 失敗理由は画面へ見せる根拠と後続の返却連動 SBI の参照元にする。
export const v2ImageGenerationTable = sqliteTable(
  "v2_image_generation",
  {
    id: text("id").primaryKey(),
    conversationId: text("conversation_id")
      .notNull()
      .references(() => v2ConversationTable.id, { onDelete: "cascade" }),
    characterId: text("character_id")
      .notNull()
      .references(() => characterTable.id),
    // 成功時に書いた v2_message。失敗行は NULL。
    messageId: text("message_id"),
    // Novita の非同期タスク id。起動失敗（init が 4xx/5xx）は NULL。
    taskId: text("task_id"),
    model: text("model").notNull(),
    prompt: text("prompt").notNull(),
    negativePrompt: text("negative_prompt"),
    seed: integer("seed"),
    // 生成時に確定したパラメータ（RIT-183: 同じ条件で再生成できるよう全て残す）。
    // 既存行は NULL のまま。width/height/steps/guidance はレシピ既定値へ倒した最終値。
    width: integer("width"),
    height: integer("height"),
    steps: integer("steps"),
    guidanceScale: real("guidance_scale"),
    // img2img 専用（後続 SBI）。txt2img 経路では指定されても上流へ送らん。
    strength: real("strength"),
    // img2img の参照元となった生成行（RIT-184）。どの画像から派生したか辿るためのもの。
    sourceGenerationId: text("source_generation_id"),
    // 4コマ漫画など1回の起動で複数枚を出す依頼の束（RIT-189）。同じ起動の行は同じ値を持ち、
    // 単発生成は NULL。コマ内の並び順は panel_index（0始まり）。
    groupId: text("group_id"),
    panelIndex: integer("panel_index"),
    status: text("status", { enum: ["ok", "failed"] }).notNull(),
    failureReason: text("failure_reason"),
    imageKey: text("image_key"),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    index("v2_image_generation_conv_idx").on(table.conversationId, table.createdAt),
    check("v2_image_generation_status_check", sql`${table.status} in ('ok','failed')`),
  ],
);

// 画像→動画変換の生成記録（RIT-190）。v2_image_generation と同じ「記録は監査・実体は v2_message
// の image_key→R2」構成。動画は非同期なので queued/processing を経て ok/failed へ落ちる。
export const v2VideoGenerationTable = sqliteTable(
  "v2_video_generation",
  {
    id: text("id").primaryKey(),
    conversationId: text("conversation_id")
      .notNull()
      .references(() => v2ConversationTable.id, { onDelete: "cascade" }),
    characterId: text("character_id")
      .notNull()
      .references(() => characterTable.id),
    // 成功時に書いた v2_message（image_key に videos/*.mp4 を持つ）。未完了・失敗行は NULL。
    messageId: text("message_id"),
    // first-frame にした元画像の v2_message。どの画像から動かしたか辿るためのもの。
    sourceMessageId: text("source_message_id"),
    // Runware の非同期タスク id。起動失敗（init が 4xx/5xx）は NULL。
    taskId: text("task_id"),
    model: text("model").notNull(),
    prompt: text("prompt").notNull(),
    durationSeconds: integer("duration_seconds").notNull(),
    resolution: text("resolution").notNull(),
    // queued=依頼受付 / processing=上流で生成中。ポーリング経路で ok/failed へ終端化する。
    status: text("status", { enum: ["queued", "processing", "ok", "failed"] }).notNull(),
    failureReason: text("failure_reason"),
    videoKey: text("video_key"),
    // 上流が返した実績コスト（上流の利用料と突き合わせる基）。
    costUsd: real("cost_usd"),
    createdAt: integer("created_at").notNull(),
    finishedAt: integer("finished_at"),
  },
  (table) => [
    index("v2_video_generation_conv_idx").on(table.conversationId, table.createdAt),
    check(
      "v2_video_generation_status_check",
      sql`${table.status} in ('queued','processing','ok','failed')`,
    ),
  ],
);

// クリップ（RIT-30 ギャップ: Saylo のショート動画フィード）。会話に紐付かん
// 単発の画像→動画生成と、その再生数。動画実体は R2 の videos/*.mp4。
export const v2ClipTable = sqliteTable(
  "v2_clip",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    // キャラを消してもクリップは残すので FK は付けない（#309）。居ない子は「削除された子」と出す
    characterId: text("character_id").notNull(),
    // first-frame にした v2_image_generation 行。元画像・プロンプトはそっちが正本。
    sourceGenerationId: text("source_generation_id"),
    taskId: text("task_id"),
    model: text("model").notNull(),
    prompt: text("prompt").notNull(),
    // v2_video_generation と同じ遷移。queued=依頼受付 / processing=上流生成中。
    status: text("status", { enum: ["queued", "processing", "ok", "failed"] }).notNull(),
    failureReason: text("failure_reason"),
    videoKey: text("video_key"),
    playCount: integer("play_count").notNull().default(0),
    createdAt: integer("created_at").notNull(),
    finishedAt: integer("finished_at"),
    // 中止と「閉じる」は status に値を足さず印で持つ（CHECK を変えると表の作り直しになる）
    canceledAt: integer("canceled_at"),
    dismissedAt: integer("dismissed_at"),
    // 利用者が入れた動きの指定。prompt は英語の語を足した後なので画面に出せない
    instruction: text("instruction"),
  },
  (table) => [
    index("v2_clip_character_idx").on(table.characterId, table.createdAt),
    index("v2_clip_user_idx").on(table.userId, table.createdAt),
    check("v2_clip_status_check", sql`${table.status} in ('queued','processing','ok','failed')`),
  ],
);

// 会話を消したあとに遅れて書かれる記憶 vector を回収するための台帳。
// 本文は残さず、vector id の計算に必要な記憶 id と内容ハッシュだけを置く。
// 会話・記憶の行を消したあとに使うので FK は付けない。
export const v2MemoryVectorCleanupTable = sqliteTable(
  "v2_memory_vector_cleanup",
  {
    memoryId: text("memory_id").primaryKey(),
    conversationId: text("conversation_id").notNull(),
    contentHash: text("content_hash").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [index("v2_memory_vector_cleanup_conv_idx").on(table.conversationId)],
);

// 手で消した記憶の内容ハッシュ。抽出の再実行で同じ内容が蘇らんようにする（RIT-94）。
// 会話ごとの帳簿なので、別会話で同じ内容を覚えるのは妨げない。
export const v2MemoryTombstoneTable = sqliteTable(
  "v2_memory_tombstone",
  {
    conversationId: text("conversation_id")
      .notNull()
      .references(() => v2ConversationTable.id),
    contentHash: text("content_hash").notNull(),
    // 消した本文。伏せ直し・新しい要約の「書かない事柄」として渡す（RIT-94）。
    // 本文を持たん旧行は null。Queue の体には入れず D1 にだけ置く（NFR-2）。
    content: text("content"),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [primaryKey({ columns: [table.conversationId, table.contentHash] })],
);

// RIT-115: キャラの設定資料。原本は R2、切り分けた断片は D1 に残して検索箱（Vectorize）
// への載せ替え・無効化・削除を全部 D1 経由にする（R2 の一覧は走らん）。
export const v2CharacterDocumentTable = sqliteTable(
  "v2_character_document",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    characterId: text("character_id").notNull(),
    title: text("title").notNull(),
    r2Key: text("r2_key").notNull(),
    mime: text("mime").notNull(),
    byteSize: integer("byte_size").notNull(),
    status: text("status", { enum: ["active", "disabled"] })
      .notNull()
      .default("active"),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [index("v2_character_document_char_idx").on(table.characterId, table.status)],
);

export const v2CharacterDocumentChunkTable = sqliteTable(
  "v2_character_document_chunk",
  {
    id: text("id").primaryKey(),
    documentId: text("document_id")
      .notNull()
      .references(() => v2CharacterDocumentTable.id, { onDelete: "cascade" }),
    seq: integer("seq").notNull(),
    content: text("content").notNull(),
    vectorId: text("vector_id").notNull(),
  },
  (table) => [index("v2_character_document_chunk_doc_idx").on(table.documentId, table.seq)],
);

// RIT-199: ユーザー単位のアプリ設定。safe_mode=1 はアダルト応答を返さん
// モデルチェーンへ切り替えるセーフモード（zeta のセーフ/アンリミテッド相当）。
export const v2UserSettingsTable = sqliteTable("v2_user_settings", {
  userId: text("user_id").primaryKey(),
  // いつもの子（#308）。NULL は決めていない。
  pinnedCharacterId: text("pinned_character_id"),
  safeMode: integer("safe_mode").notNull().default(0),
  // RIT-205: チャットモード。quality/standard/light。モデルチェーンと長さ上限の切替軸。
  chatMode: text("chat_mode").notNull().default("standard"),
  // RIT-203: 文体スタイル。balanced/prose/dialogue。出力形式の配分だけ変える。
  style: text("style").notNull().default("balanced"),
  // #347: 語りの視点。first/second/third。first は従来どおり（キャラ本人の一人称）。
  narrationPov: text("narration_pov").notNull().default("first"),
  // #408: 返答スタイル。normal/choices/burst。choices=返事のあとに物語の分かれ道を並べる（表示は #409）、burst=短い吹き出しを複数返す連続（生成への効かせ方は #436）。次に言う文の候補チップ（suggestOn）とは別。
  replyStyle: text("reply_style").notNull().default("normal"),
  // RIT-211: 応答音声の自動再生。ON でもブラウザの自動再生制限は別途かかる。
  voiceAutoplay: integer("voice_autoplay").notNull().default(0),
  // RIT-30 ギャップ: 「AIから見たユーザー」の人物像。空文字は未設定と同じ扱い。
  userPersona: text("user_persona"),
  // 燈デザイン「持つ手」。right/left。左はトークの送信と「＋」の並びを左右入れ替える。
  handedness: text("handedness").notNull().default("right"),
  // 燈デザイン「通知の設定」。master は許可フローを通るまで 0 のまま。
  notifyEnabled: integer("notify_enabled").notNull().default(0),
  // 届くもの（話しかけ/つぶやき・日記/電話の約束/おぼえている日）。選んだものだけ届く。
  notifyProactive: integer("notify_proactive").notNull().default(1),
  notifyFeed: integer("notify_feed").notNull().default(1),
  notifyCall: integer("notify_call").notNull().default(1),
  notifyAnniversary: integer("notify_anniversary").notNull().default(1),
  // 「通知の文を隠す」。既定は隠す（ロック画面に名前とセリフを出さない）。
  notifyHideText: integer("notify_hide_text").notNull().default(1),
  updatedAt: integer("updated_at").notNull(),
});

// RIT-206: キャラの公開状態。character は v1 共有表なので公開は別テーブルに持つ。
export const v2CharacterPublishTable = sqliteTable(
  "v2_character_publish",
  {
    characterId: text("character_id").primaryKey(),
    userId: text("user_id").notNull(),
    summary: text("summary"),
    publishedAt: integer("published_at").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [index("idx_v2_character_publish_published").on(table.publishedAt)],
);

// RIT-204: メッセージへの印。kind=bookmark は有無だけ、kind=feedback は value=1/-1。
// 行は消さず「押した時に付け・同じ値で再押しで外す」冪等トグルにする。
export const v2MessageMarkTable = sqliteTable(
  "v2_message_mark",
  {
    messageId: text("message_id").notNull(),
    conversationId: text("conversation_id").notNull(),
    kind: text("kind").notNull(),
    value: integer("value").notNull().default(1),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.messageId, table.kind] }),
    index("idx_v2_message_mark_conversation").on(table.conversationId),
  ],
);

// RIT-207: 公開キャラへのリアクション。user_id 列を持たせて多ユーザー移行を阻まない。
// kind=character はキャラ、kind=creator は作者（target_id=user_id）へのフォロー。
export const v2CatalogLikeTable = sqliteTable(
  "v2_catalog_like",
  {
    characterId: text("character_id").notNull(),
    userId: text("user_id").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [primaryKey({ columns: [table.characterId, table.userId] })],
);

export const v2CatalogCommentTable = sqliteTable(
  "v2_catalog_comment",
  {
    id: text("id").primaryKey(),
    characterId: text("character_id").notNull(),
    userId: text("user_id").notNull(),
    body: text("body").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [index("idx_v2_catalog_comment_character").on(table.characterId)],
);

export const v2FollowTable = sqliteTable(
  "v2_follow",
  {
    userId: text("user_id").notNull(),
    kind: text("kind").notNull(),
    targetId: text("target_id").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.kind, table.targetId] }),
    index("idx_v2_follow_target").on(table.kind, table.targetId),
  ],
);

// RIT-209: 雑談広場の投稿。公開ボードなので会話・キャラとは独立した表。
// created_at 降順のカーソルページングを索引で支える。
export const v2BoardPostTable = sqliteTable(
  "v2_board_post",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    body: text("body").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [index("idx_v2_board_post_created").on(table.createdAt)],
);

// RIT-214: 章構成ストーリー。story はキャラ＋世界観設定を持つ入れ物、
// chapter は順序・本文・ナレーションを持つ1章。ord は story 内の連番。
export const v2StoryTable = sqliteTable(
  "v2_story",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    characterId: text("character_id").notNull(),
    title: text("title").notNull(),
    worldview: text("worldview").notNull().default(""),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [index("idx_v2_story_user").on(table.userId)],
);

export const v2ChapterTable = sqliteTable(
  "v2_chapter",
  {
    id: text("id").primaryKey(),
    storyId: text("story_id")
      .notNull()
      .references(() => v2StoryTable.id, { onDelete: "cascade" }),
    ord: integer("ord").notNull(),
    title: text("title").notNull().default(""),
    body: text("body").notNull().default(""),
    narration: text("narration").notNull().default(""),
    // RIT-215: 章挿絵の R2 キー（images/*.png）。未生成は NULL。
    imageKey: text("image_key"),
    // RIT-217: 4コマの R2 キー配列（JSON）。動画は video_key + 処理中の task id。
    comicKeys: text("comic_keys"),
    videoKey: text("video_key"),
    videoTaskId: text("video_task_id"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [index("idx_v2_chapter_story").on(table.storyId, table.ord)],
);

// RIT-77 台帳: 旧表のどの行を、どの v2 の行へ、いつ写したかを 1 行ずつ残す。
// v2 の行が消えても台帳が残る事で「v2 で消した」と「まだ移していない」を見分けるため、
// v2_conversation / v2_message への外部キーは付けない（消す側も台帳は残す約束）。
export const v2LegacyImportTable = sqliteTable(
  "v2_legacy_import",
  {
    // 写した元の表。memory_note は RIT-78 が使う枠。
    legacyTable: text("legacy_table", {
      enum: ["conversation", "message", "memory_note"],
    }).notNull(),
    legacyId: text("legacy_id").notNull(),
    // 写した先の v2 の行の id（会話と発言は旧と同じ id）。
    v2Id: text("v2_id").notNull(),
    // 写した先の行が属する v2_conversation.id（検索用。外部キーではない）。
    conversationId: text("conversation_id").notNull(),
    sourceUserId: text("source_user_id").notNull(),
    targetUserId: text("target_user_id").notNull(),
    // 会話は [character_id, created_at]、発言は [role, created_at, content] の SHA-256。
    contentHash: text("content_hash").notNull(),
    importedAt: integer("imported_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.legacyTable, table.legacyId] }),
    index("v2_legacy_import_conversation_idx").on(table.conversationId, table.legacyTable),
    check(
      "v2_legacy_import_table_check",
      sql`${table.legacyTable} in ('conversation','message','memory_note')`,
    ),
  ],
);

// RIT-210: キャラ別ボイス設定。engine は TTS 実装の識別子（VOICEVOX 等）、
// speaker_id はエンジン側の話者番号。未設定行は既定値へ倒す。
export const v2CharacterVoiceTable = sqliteTable("v2_character_voice", {
  characterId: text("character_id").primaryKey(),
  engine: text("engine").notNull(),
  speakerId: text("speaker_id").notNull(),
  speed: real("speed").notNull(),
  pitch: real("pitch").notNull(),
  intonation: real("intonation").notNull(),
  updatedAt: integer("updated_at").notNull(),
  // RIT-210: 5 つの声の種類と 5 段のつまみ。voice_type が NULL の行は「まだ決めていない」。
  // 上の古い列は NOT NULL なので残し、段から決まる値を書き続ける（読む側は使わない）。
  voiceType: text("voice_type"),
  speedStep: integer("speed_step").notNull().default(3),
  pitchStep: integer("pitch_step").notNull().default(3),
  intonationStep: integer("intonation_step").notNull().default(3),
});

// 出会うの「とっておく」。板 Meet の右送り（とっておく）が残す印。
// メッセージの bookmark（v2_message_mark）は発言への印なので別表にする。
export const v2CharacterKeepTable = sqliteTable(
  "v2_character_keep",
  {
    // キャラが消えたら「とっておく」の印も残さん（孤立行を出さんための cascade）
    characterId: text("character_id")
      .notNull()
      .references(() => characterTable.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull(),
    keptAt: integer("kept_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.characterId, table.userId] }),
    index("v2_character_keep_user_idx").on(table.userId),
  ],
);

// キャラごとの画像の好み（#319）
export const v2CharacterPreferenceTable = sqliteTable(
  "v2_character_preference",
  {
    userId: text("user_id").notNull(),
    characterId: text("character_id").notNull(),
    imageMix: integer("image_mix").notNull().default(1),
    imageFrequency: text("image_frequency", { enum: ["low", "normal", "high"] })
      .notNull()
      .default("normal"),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.characterId] })],
);

// 会話などから覚えた利用者の好み（#332）
export const v2LearnedPreferenceTable = sqliteTable(
  "v2_learned_preference",
  {
    userId: text("user_id").notNull(),
    key: text("key", {
      enum: ["callName", "persona", "likedTags", "avoidedTags", "scenes", "voice"],
    }).notNull(),
    value: text("value").notNull(),
    source: text("source", { enum: ["talk", "meet", "manual"] }).notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.key] })],
);

// キャラのつぶやき・日記と、読んだ印（#335）
export const v2PostTable = sqliteTable(
  "v2_post",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    characterId: text("character_id").notNull(),
    body: text("body").notNull(),
    imageKey: text("image_key"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [index("v2_post_character_idx").on(t.characterId, t.createdAt)],
);
export const v2DiaryTable = sqliteTable(
  "v2_diary",
  {
    userId: text("user_id").notNull(),
    characterId: text("character_id").notNull(),
    day: text("day").notNull(),
    body: text("body").notNull(),
    inner: text("inner").notNull().default(""),
    conversationId: text("conversation_id"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.characterId, t.day] })],
);
export const v2PostSeenTable = sqliteTable(
  "v2_post_seen",
  {
    userId: text("user_id").notNull(),
    postId: text("post_id").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.postId] })],
);

// おぼえている日（#337）
export const v2AnniversaryTable = sqliteTable(
  "v2_anniversary",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    characterId: text("character_id").notNull(),
    name: text("name").notNull(),
    date: text("date").notNull(),
    kind: text("kind", { enum: ["first", "talk", "manual", "edited"] }).notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [index("v2_anniversary_character_idx").on(t.userId, t.characterId)],
);

// 電話の約束（#336）。minute は 1 日の中の分、days は曜日のビット
export const v2CallScheduleTable = sqliteTable(
  "v2_call_schedule",
  {
    userId: text("user_id").notNull(),
    characterId: text("character_id").notNull(),
    kind: text("kind", { enum: ["wake", "sleep"] }).notNull(),
    minute: integer("minute").notNull(),
    days: integer("days").notNull().default(127),
    once: integer("once").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.userId, t.characterId, t.kind] })],
);
