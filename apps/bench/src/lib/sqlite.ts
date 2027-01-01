import { readFileSync } from "node:fs";

import { DatabaseSync } from "node:sqlite";

// node:sqlite の import はここ1箇所に閉じ込める。Node の版で扱いが変わる組み込みなので、
// 呼び出し側へ散らすと版の差の影響が広がるからや。

/** ダンプ(.sql)をメモリ上の DB に流し込む。FK 順に並んどらんので制約は切る */
export function openDumpDatabase(sqlPath: string): DatabaseSync {
  const db = new DatabaseSync(":memory:", {
    enableForeignKeyConstraints: false,
  });
  db.exec(readFileSync(sqlPath, "utf8"));
  return db;
}

export type { DatabaseSync };
