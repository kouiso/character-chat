// 後続の ALTER TABLE も含め、適用済み D1 と drizzle 宣言を照合する。
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { getTableColumns, getTableName } from "drizzle-orm";
import { getTableConfig, SQLiteSyncDialect } from "drizzle-orm/sqlite-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { characterTable } from "../../../src/schema/character";
import { groupMessageTable } from "../../../src/schema/group";

import { FRESH_LOCAL_D1_TIMEOUT_MS, openLocalD1, type LocalD1 } from "./test/local-d1";
import {
  characterRevisionTable,
  characterVersionTable,
  v2CharacterKeepTable,
  v2ChunkTable,
  v2ConversationTable,
  v2ConversationTombstoneTable,
  v2GenerationTable,
  v2GenerationMemoryTable,
  v2LedgerTable,
  v2LegacyImportTable,
  v2ForeshadowTable,
  v2ForeshadowUnlockTable,
  v2LoreEntryTable,
  v2MemoryTable,
  v2MemoryJobTable,
  v2MemorySourceTable,
  v2MemoryUseTable,
  v2MessageTable,
  v2R2ObjectReservationTable,
  v2CharacterPreferenceTable,
  v2LearnedPreferenceTable,
  v2PostTable,
  v2DiaryTable,
  v2PostSeenTable,
  v2AnniversaryTable,
  v2CallScheduleTable,
} from "./v2-schema";

describe("v2_ tables: SQL DDL と drizzle 宣言の一致", () => {
  let local: LocalD1;
  let persistRoot: string | undefined;

  beforeAll(async () => {
    // 他branchで適用済みのmigrationを混ぜず、このcheckoutのDDLを照合する。
    persistRoot = await mkdtemp(join(tmpdir(), "v2-schema-"));
    local = await openLocalD1({ persistRoot });
  }, FRESH_LOCAL_D1_TIMEOUT_MS);

  afterAll(async () => {
    await local?.dispose();
    if (persistRoot) await rm(persistRoot, { recursive: true, force: true });
  });

  const drizzleTables = [
    v2ConversationTable,
    v2ConversationTombstoneTable,
    v2MessageTable,
    v2R2ObjectReservationTable,
    v2ChunkTable,
    v2LedgerTable,
    v2GenerationTable,
    v2GenerationMemoryTable,
    v2MemoryTable,
    v2MemoryUseTable,
    characterVersionTable,
    characterRevisionTable,
    v2MemoryJobTable,
    v2MemorySourceTable,
    v2LegacyImportTable,
    v2CharacterKeepTable,
    v2LoreEntryTable,
    v2ForeshadowTable,
    v2ForeshadowUnlockTable,
    v2CharacterPreferenceTable,
    v2LearnedPreferenceTable,
    v2PostTable,
    v2DiaryTable,
    v2PostSeenTable,
    v2AnniversaryTable,
    v2CallScheduleTable,
  ];

  it("SQL 側にすべての v2_ テーブルが存在する", async () => {
    const { results } = await local.d1
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name GLOB 'v2_*'")
      .all<{ name: string }>();
    expect(results.map((table) => table.name).sort()).toEqual(
      [
        "v2_anniversary",
        "v2_board_post",
        "v2_call_schedule",
        "v2_catalog_comment",
        "v2_catalog_like",
        "v2_chapter",
        "v2_character_document",
        "v2_character_document_chunk",
        "v2_character_keep",
        "v2_character_preference",
        "v2_character_publish",
        "v2_character_voice",
        "v2_chunk",
        "v2_clip",
        "v2_conversation",
        "v2_conversation_tombstone",
        "v2_diary",
        "v2_follow",
        "v2_foreshadow",
        "v2_foreshadow_unlock",
        "v2_generation",
        "v2_generation_memory",
        "v2_group",
        "v2_group_member",
        "v2_group_memory",
        "v2_group_message",
        "v2_image_generation",
        "v2_learned_preference",
        "v2_ledger",
        "v2_legacy_import",
        "v2_lore_entry",
        "v2_memory",
        "v2_memory_job",
        "v2_memory_source",
        "v2_memory_tombstone",
        "v2_memory_use",
        "v2_memory_vector_cleanup",
        "v2_message",
        "v2_message_mark",
        "v2_post",
        "v2_post_seen",
        "v2_push_subscription",
        "v2_r2_object_reservation",
        "v2_story",
        "v2_summary",
        "v2_user_settings",
        "v2_video_generation",
      ].sort(),
    );
  });

  const cases = [...drizzleTables, characterTable, groupMessageTable].map(
    (table) => [getTableName(table), table] as const,
  );

  it("解放の記録の外部キーは、会話と伏線のどちらを消しても連動して消える", async () => {
    const { results } = await local.d1
      .prepare("PRAGMA foreign_key_list(v2_foreshadow_unlock)")
      .all<{ table: string; from: string; on_delete: string }>();
    const found = results.map((fk) => [fk.from, fk.table, fk.on_delete]).sort();
    expect(found).toEqual([
      ["conversation_id", "v2_conversation", "CASCADE"],
      ["foreshadow_id", "v2_foreshadow", "CASCADE"],
    ]);
  });

  it("character slug uses the historical unique index", () => {
    expect(getTableColumns(characterTable).slug.isUnique).toBe(false);
  });

  it.each(cases)("%s", async (tableName, table) => {
    const { results } = await local.d1
      .prepare(`PRAGMA table_info(${tableName})`)
      .all<{ name: string }>();
    expect(results.length, `drizzle テーブル ${tableName} が SQL に無い`).toBeGreaterThan(0);

    const drizzleColumns = Object.values(getTableColumns(table))
      .map((column) => column.name)
      .sort();
    const sqlColumns = results.map((column) => column.name).sort();

    expect(drizzleColumns).toEqual(sqlColumns);

    const config = getTableConfig(table);
    const dialect = new SQLiteSyncDialect();
    const { results: indexes } = await local.d1
      .prepare(`PRAGMA index_list(${tableName})`)
      .all<{ name: string; unique: number; origin: string }>();
    expect(
      indexes
        .filter((index) => index.origin !== "pk")
        .map((index) => index.name)
        .sort(),
    ).toEqual(config.indexes.map((index) => index.config.name).sort());
    for (const index of config.indexes) {
      const actual = indexes.find((candidate) => candidate.name === index.config.name);
      expect(actual?.unique).toBe(index.config.unique ? 1 : 0);
      // index_info には降順が出ないので、混合順 index は xinfo で照合する。
      // 末尾の補助列（rowid）は key=0 なので除く。
      const { results: columns } = await local.d1
        .prepare(`PRAGMA index_xinfo(${index.config.name})`)
        .all<{ name: string | null; desc: number; key: number }>();
      expect(
        columns
          .filter((column) => column.key === 1)
          .map((column) => ({ name: column.name, desc: column.desc })),
      ).toEqual(
        index.config.columns.map((column) => {
          if ("name" in column) return { name: column.name, desc: 0 };
          const expression = dialect.sqlToQuery(column).sql;
          const descendingColumn = /\.?"?([A-Za-z_]\w*)"?\s+desc$/i.exec(expression);
          return descendingColumn
            ? { name: descendingColumn[1], desc: 1 }
            : { name: "expression", desc: 0 };
        }),
      );
    }

    const definition = await local.d1
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?")
      .bind(tableName)
      .first<{ sql: string }>();
    const normalize = (sql: string) =>
      sql
        .replace(/["`]/g, "")
        .replace(/\b(?:v2_\w+|character|group_message)\./g, "")
        .replace(/\s+/g, "")
        .toLowerCase();
    const normalizedDefinition = normalize(definition?.sql ?? "");
    expect(normalizedDefinition.match(/check\(/g)?.length ?? 0).toBe(config.checks.length);
    for (const constraint of config.checks) {
      const expression = dialect.sqlToQuery(constraint.value).sql;
      expect(normalizedDefinition).toContain(`check(${normalize(expression)})`);
    }
  });
});
