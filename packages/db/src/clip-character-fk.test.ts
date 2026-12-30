// #309: v2_clip の character への外部キーを外す表の作り直し。
// 行と列が 1 つも減らん事を、行を入れた古い DB に当てて確かめる。
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const DRIZZLE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../drizzle");
const TARGET = "20261223100335_v2_clip_drop_character_fk.sql";

const applyFile = (db: DatabaseSync, name: string) => {
  const sql = readFileSync(path.join(DRIZZLE_DIR, name), "utf8");
  for (const statement of sql.split("--> statement-breakpoint")) {
    if (statement.trim()) db.exec(statement);
  }
};

const openBeforeTarget = () => {
  const db = new DatabaseSync(":memory:");
  const files = readdirSync(DRIZZLE_DIR)
    .filter((name) => name.endsWith(".sql") && name < TARGET)
    .sort();
  for (const name of files) applyFile(db, name);
  return db;
};

const rows = (db: DatabaseSync, sql: string) => db.prepare(sql).all();

const snapshot = (db: DatabaseSync) => ({
  clips: rows(db, "SELECT * FROM v2_clip ORDER BY id"),
  columns: rows(db, "PRAGMA table_info(v2_clip)"),
  indexes: rows(
    db,
    "SELECT name, sql FROM sqlite_master WHERE tbl_name = 'v2_clip' AND type = 'index' ORDER BY name",
  ),
});

const tablesReferencing = (db: DatabaseSync, parent: string) =>
  rows(db, "SELECT name FROM sqlite_master WHERE type = 'table'").flatMap((table) =>
    rows(db, `PRAGMA foreign_key_list("${String(table.name)}")`)
      .filter((key) => key.table === parent)
      .map(() => table.name),
  );

describe("v2_clip の character への外部キーを外す migration", () => {
  it("行・列・索引を保ったまま、キャラを消してもクリップが残せる形になる", () => {
    const db = openBeforeTarget();
    // D1 は migration 中も外部キーを切れないので、有効のまま 1 つの取引で当てる
    db.exec("PRAGMA foreign_keys = ON");
    db.exec("INSERT INTO user (id, email, created_at) VALUES ('u1', 'u1@example.test', 1)");
    db.exec(
      "INSERT INTO character (id, user_id, name, system_prompt, greeting, tags, created_at) VALUES ('c1', 'u1', '子', 'p', 'g', '[]', 1)",
    );
    db.exec(
      "INSERT INTO v2_clip (id, user_id, character_id, source_generation_id, task_id, model, prompt, status, failure_reason, video_key, play_count, created_at, finished_at) VALUES " +
        "('k1', 'u1', 'c1', 'g1', 't1', 'm', '朝の散歩', 'ok', NULL, 'videos/k1.mp4', 3, 10, 20), " +
        "('k2', 'u1', 'c1', NULL, NULL, 'm', '夕方の窓', 'failed', '失敗', NULL, 0, 11, NULL)",
    );
    const before = snapshot(db);
    expect(tablesReferencing(db, "v2_clip")).toEqual([]);

    db.exec("BEGIN");
    applyFile(db, TARGET);
    db.exec("COMMIT");

    expect(snapshot(db)).toEqual(before);
    expect(rows(db, "PRAGMA foreign_key_list(v2_clip)")).toEqual([]);
    expect(rows(db, "PRAGMA foreign_key_check")).toEqual([]);
    db.exec("DELETE FROM character WHERE id = 'c1'");
    expect(snapshot(db).clips).toEqual(before.clips);
    expect(() => db.exec("UPDATE v2_clip SET status = 'x' WHERE id = 'k1'")).toThrow();
  });
});
