// 声の API の試験用に、本物の SQL を node:sqlite で動かす D1 の代わり（試験だけが読む）。
// 表は drizzle の migration の SQL をそのまま流すので、列の足し忘れや SQL の誤りで落ちる。
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

type SqlValue = string | number | null;

const MIGRATIONS = [
  "20261110060000_rit210_character_voice.sql",
  "20261220092536_hesitant_ben_urich.sql",
];

export const createVoiceTestDb = () => {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(
    "CREATE TABLE character (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, is_official INTEGER DEFAULT 0)",
  );
  sqlite.exec("CREATE TABLE v2_conversation (legacy_source_user_id TEXT)");
  for (const name of MIGRATIONS) {
    const sql = readFileSync(new URL(`../../../../drizzle/${name}`, import.meta.url), "utf8");
    for (const statement of sql.split("--> statement-breakpoint")) {
      if (statement.trim()) sqlite.exec(statement);
    }
  }
  const prepare = (query: string) => {
    let bindings: SqlValue[] = [];
    const statement = {
      bind: (...values: SqlValue[]) => {
        bindings = values;
        return statement;
      },
      first: async <T>() => (sqlite.prepare(query).get(...bindings) as T | undefined) ?? null,
      run: async () => {
        sqlite.prepare(query).run(...bindings);
        return { success: true };
      },
      all: async <T>() => ({ results: sqlite.prepare(query).all(...bindings) as T[] }),
    };
    return statement;
  };
  return { sqlite, db: { prepare } };
};
