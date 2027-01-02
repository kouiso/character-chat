// @vitest-environment node
// node:sqlite は jsdom 環境ではバンドルできないため、このファイルだけ node 環境で走らせる。
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  CLEARABLE_TABLES,
  PROTECTED_TABLES,
  assertDeleteSqlSafe,
  buildDeleteSql,
  buildPlan,
  memoryVectorId,
  parseArgs,
  run,
  type Deps,
  type Scope,
  type What,
} from "./clear-history";

import type { DatabaseSync } from "node:sqlite";

let DatabaseSyncCtor: typeof DatabaseSync | undefined;
try {
  DatabaseSyncCtor = (await import("node:sqlite")).DatabaseSync;
} catch {
  // この Node ビルドでは node:sqlite が無効化されている。
}
// 本物のスキーマで消す試験がこの PR の安全の要なので、CI で黙って skip させん。
if (process.env.CI && !DatabaseSyncCtor) {
  throw new Error("CI では node:sqlite が要る（--experimental-sqlite を付けて走らせる）");
}

const WHATS: What[] = ["history", "learning", "all"];
const SCOPES: Scope[] = [
  {},
  { userId: "u1" },
  { characterId: "c1" },
  { userId: "u1", characterId: "c1" },
];

describe("parseArgs", () => {
  it("--execute を付けん限り dry-run になる", () => {
    expect(parseArgs(["--env", "prod", "--all"]).execute).toBe(false);
    expect(parseArgs(["--env", "prod", "--all", "--what", "learning"]).execute).toBe(false);
    expect(parseArgs(["--env", "prod", "--all", "--execute"]).execute).toBe(true);
  });

  it("範囲を書き忘れたら全部にはせず止める", () => {
    expect(() => parseArgs(["--env", "local"])).toThrow(/範囲/);
    expect(() => parseArgs(["--env", "local", "--all", "--user", "u1"])).toThrow(/範囲/);
  });

  it("日本語を含むキャラ id は通す", () => {
    expect(parseArgs(["--env", "local", "--character", "import-charap-あっ"]).scope).toEqual({
      characterId: "import-charap-あっ",
    });
  });

  it("リポジトリに無い環境と、引用符を含む id を弾く", () => {
    expect(() => parseArgs(["--env", "dev", "--all"])).toThrow(/--env/);
    expect(() => parseArgs(["--env", "local", "--user", "x' OR 1=1 --"])).toThrow(/id の形/);
  });

  it("値の欠けた引数・不正な --what・知らん引数を弾く", () => {
    expect(() => parseArgs(["--env"])).toThrow(/値がありません/);
    expect(() => parseArgs(["--env", "local", "--all", "--confirm"])).toThrow(/値がありません/);
    expect(() => parseArgs(["--env", "local", "--all", "--confirm", "--execute"])).toThrow(
      /値がありません/,
    );
    expect(() => parseArgs(["--env", "local", "--all", "--what", "memory"])).toThrow(/--what/);
    expect(() => parseArgs(["--env", "local", "--all", "--yes"])).toThrow(/不明な引数/);
  });

  it("--user と --character は併用でき、--all とは併用できん", () => {
    expect(parseArgs(["--env", "local", "--user", "u1", "--character", "c1"]).scope).toEqual({
      userId: "u1",
      characterId: "c1",
    });
    expect(() => parseArgs(["--env", "local", "--all", "--character", "c1"])).toThrow(/範囲/);
  });

  it("--execute だけでは --confirm は空のまま（run 側で消さずに止まる）", () => {
    expect(parseArgs(["--env", "prod", "--all", "--execute"]).confirm).toBeNull();
  });
});

describe("消す SQL", () => {
  it("どの組み合わせでも守る表に触らず、柵を通る", () => {
    for (const what of WHATS) {
      for (const scope of SCOPES) {
        const sql = buildDeleteSql(buildPlan(what, scope).steps);
        expect(() => assertDeleteSqlSafe(sql)).not.toThrow();
        for (const table of PROTECTED_TABLES) {
          expect(sql).not.toMatch(new RegExp(`(?<![A-Za-z0-9_])${table}(?![A-Za-z0-9_])`));
        }
        expect(sql).not.toMatch(/\b(DROP|ALTER|UPDATE|INSERT|CREATE)\b/i);
      }
    }
  });

  it("学習だけなら会話の表は計画に入らん", () => {
    const tables = buildPlan("learning", {}).steps.map((s) => s.table);
    expect(tables).toContain("v2_memory");
    expect(tables).toContain("memory_note");
    expect(tables).not.toContain("v2_message");
    expect(tables).not.toContain("message");
  });

  it("この子との画像の設定は守る表", () => {
    expect(() =>
      assertDeleteSqlSafe(
        "DELETE FROM v2_memory WHERE id IN (SELECT id FROM v2_character_preference);",
      ),
    ).toThrow(/守る表 v2_character_preference/);
  });

  it("柵はキャラの表への DELETE・DROP・副問い合わせを止める", () => {
    expect(() => assertDeleteSqlSafe("DELETE FROM character WHERE 1=1;")).toThrow();
    expect(() => assertDeleteSqlSafe("DROP TABLE v2_message;")).toThrow();
    expect(() =>
      assertDeleteSqlSafe("DELETE FROM v2_message WHERE id IN (SELECT id FROM character);"),
    ).toThrow(/character/);
    expect(() => assertDeleteSqlSafe("DELETE FROM character_visual WHERE 1=1;")).toThrow();
    // 二重引用符付きの表名・character 以外の守る表の副問い合わせも止める。
    expect(() =>
      assertDeleteSqlSafe(
        'DELETE FROM v2_message WHERE id IN (SELECT id FROM "character_visual");',
      ),
    ).toThrow(/character_visual/);
    expect(() =>
      assertDeleteSqlSafe("DELETE FROM v2_memory WHERE id IN (SELECT id FROM v2_lore_entry);"),
    ).toThrow(/v2_lore_entry/);
    // 消してよい表の一覧に無い表（課金・ストーリー等）への DELETE も止める。
    expect(() => assertDeleteSqlSafe("DELETE FROM v2_story WHERE 1=1;")).toThrow(/消してよい表/);
    // 値に表名（user）や SQL の語（update）が入っていても誤検知はせん。
    expect(() =>
      assertDeleteSqlSafe("DELETE FROM v2_conversation WHERE user_id = 'update@example.com';"),
    ).not.toThrow();
  });
});

type Call = string[];
type FakeOptions = {
  /** 削除後の character の件数。既定は前と同じ 3。 */
  characterAfter?: number;
  /** 削除後に消える側の表が返す件数。既定は 0（消し残りなし）。 */
  leftover?: number;
  /** v2_memory の対象行の数（ベクトル id の元）。 */
  memoryCount?: number;
};
const memoryRows = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ id: `m${i}`, content: `覚えた事${i}` }));
// 件数の問い合わせに答える偽の wrangler。削除（--file）の前は 3 件、後は消える側 leftover 件を返す。
// wrangler の実出力と同じく、JSON の前に案内行を混ぜて返す。
const fakeDeps = (calls: Call[], options: FakeOptions = {}): Deps => {
  const { characterAfter = 3, leftover = 0, memoryCount = 1 } = options;
  let deleted = false;
  const reply = (results: unknown[]) => `▲ [WARNING] 案内行\n${JSON.stringify([{ results }])}`;
  return {
    wrangler: (args) => {
      calls.push(args);
      if (args.includes("--file")) deleted = true;
      if (!args.includes("--command")) return "";
      const sql = args[args.indexOf("--command") + 1];
      if (sql.startsWith("SELECT id, content FROM v2_memory"))
        return reply(memoryRows(memoryCount));
      const columns = [...sql.matchAll(/AS "([a-z0-9_]+)"/g)].map((m) => m[1]);
      const isProtected = sql.includes('FROM "character"');
      const value = (c: string) =>
        !deleted ? 3 : isProtected ? (c === "character" ? characterAfter : 3) : leftover;
      return reply([Object.fromEntries(columns.map((c) => [c, value(c)]))]);
    },
    log: () => {},
    now: () => new Date("2026-12-05T00:00:00Z"),
    mkdir: () => {},
    writeFile: () => {},
    copyDir: () => {},
  };
};

describe("run", () => {
  it("既定の dry-run は数えるだけで、控えも削除も走らせん", () => {
    const calls: Call[] = [];
    expect(run(["--env", "prod", "--all"], fakeDeps(calls))).toBe(0);
    expect(calls.length).toBeGreaterThan(0);
    for (const args of calls) {
      expect(args).not.toContain("--file");
      expect(args).not.toContain("export");
      expect(args.join(" ")).not.toMatch(/DELETE/);
    }
  });

  it("--confirm に同じ環境名が無ければ消さん", () => {
    const calls: Call[] = [];
    expect(run(["--env", "prod", "--all", "--execute", "--confirm", "stg"], fakeDeps(calls))).toBe(
      2,
    );
    expect(calls.some((args) => args.includes("--file"))).toBe(false);
  });

  it("本番は控えを取ってから消し、D1 が通った後にベクトルを消す", () => {
    const calls: Call[] = [];
    expect(run(["--env", "prod", "--all", "--execute", "--confirm", "prod"], fakeDeps(calls))).toBe(
      0,
    );
    const at = (pred: (a: Call) => boolean) => calls.findIndex(pred);
    const exportAt = at((a) => a.includes("export"));
    const deleteAt = at((a) => a.includes("--file"));
    const vectorAt = at((a) => a.includes("delete-vectors"));
    expect(exportAt).toBeGreaterThanOrEqual(0);
    expect(exportAt).toBeLessThan(deleteAt);
    expect(deleteAt).toBeLessThan(vectorAt);
  });

  it("ベクトルの削除が落ちたら、D1 は消し済みで控えの場所を出して止まる", () => {
    const calls: Call[] = [];
    const lines: string[] = [];
    const base = fakeDeps(calls);
    const deps: Deps = {
      ...base,
      log: (line) => lines.push(line),
      wrangler: (args) => {
        if (args.includes("delete-vectors")) throw new Error("network");
        return base.wrangler(args);
      },
    };
    expect(run(["--env", "prod", "--all", "--execute", "--confirm", "prod"], deps)).toBe(1);
    const out = lines.join("\n");
    expect(out).toMatch(/D1 は突き合わせ済み/);
    expect(out).toMatch(/vector-ids\.txt/);
    expect(out).toMatch(/Vectorize は未実行/);
  });

  it("101 件の 2 回目でベクトルの削除が落ちたら、100 件まで受理済みと出す", () => {
    const calls: Call[] = [];
    const lines: string[] = [];
    const base = fakeDeps(calls, { memoryCount: 101 });
    let batches = 0;
    const deps: Deps = {
      ...base,
      log: (line) => lines.push(line),
      wrangler: (args) => {
        if (args.includes("delete-vectors") && ++batches === 2) throw new Error("network");
        return base.wrangler(args);
      },
    };
    expect(run(["--env", "prod", "--all", "--execute", "--confirm", "prod"], deps)).toBe(1);
    const out = lines.join("\n");
    expect(out).toMatch(/101 件中 100 件まで受理済みで、残りは未実行/);
    expect(out).not.toMatch(/Vectorize は未実行/);
    expect(out).toMatch(/ベクトルを消し直す/);
  });

  it("消した後の件数が取れんかったら、ベクトルは消さず dry-run で見直す手順を出す", () => {
    const calls: Call[] = [];
    const lines: string[] = [];
    const base = fakeDeps(calls);
    let deleted = false;
    const deps: Deps = {
      ...base,
      log: (line) => lines.push(line),
      wrangler: (args) => {
        if (args.includes("--file")) deleted = true;
        else if (deleted && args.includes("--command")) throw new Error("timeout");
        return base.wrangler(args);
      },
    };
    expect(run(["--env", "prod", "--all", "--execute", "--confirm", "prod"], deps)).toBe(1);
    const out = lines.join("\n");
    expect(out).toMatch(/件数が取れなかった/);
    expect(out).toMatch(/dry-run/);
    // ベクトルを消してよいのは、守る表の件数が前と同じで消える行が 0 件の時だけと案内する。
    expect(out).toMatch(/前と違えば、ベクトルは消さず/);
    expect(out).toMatch(/前と同じで「消える行」が 0 件なら、ベクトルを消す/);
    expect(out).toMatch(/d1-full\.sql/);
    expect(calls.some((a) => a.includes("delete-vectors"))).toBe(false);
  });

  it("消した後にキャラの件数がずれたら失敗で止まり、ベクトルは消さん", () => {
    const calls: Call[] = [];
    const lines: string[] = [];
    const deps = {
      ...fakeDeps(calls, { characterAfter: 2 }),
      log: (line: string) => lines.push(line),
    };
    expect(run(["--env", "prod", "--all", "--execute", "--confirm", "prod"], deps)).toBe(1);
    expect(lines.join("\n")).toMatch(/突き合わせが合わんかった/);
    expect(lines.join("\n")).toMatch(/dry-run/);
    expect(lines.join("\n")).toMatch(/前と違えば、ベクトルは消さず/);
    expect(lines.join("\n")).toMatch(/前と同じで「消える行」が 0 件なら、ベクトルを消す/);
    expect(calls.some((a) => a.includes("delete-vectors"))).toBe(false);
  });

  it("消し残りがあれば終了コード 1 で止まり、ベクトルは消さん", () => {
    const calls: Call[] = [];
    const lines: string[] = [];
    const deps = { ...fakeDeps(calls, { leftover: 1 }), log: (line: string) => lines.push(line) };
    expect(run(["--env", "prod", "--all", "--execute", "--confirm", "prod"], deps)).toBe(1);
    expect(lines.join("\n")).toMatch(/消し残り/);
    expect(calls.some((a) => a.includes("delete-vectors"))).toBe(false);
  });

  it("控えの export が落ちたら DELETE を流さん", () => {
    const calls: Call[] = [];
    const base = fakeDeps(calls);
    const deps: Deps = {
      ...base,
      wrangler: (args) => {
        if (args.includes("export")) throw new Error("export failed");
        return base.wrangler(args);
      },
    };
    expect(() => run(["--env", "prod", "--all", "--execute", "--confirm", "prod"], deps)).toThrow(
      /export failed/,
    );
    expect(calls.some((a) => a.includes("--file"))).toBe(false);
  });

  it("DELETE が落ちたらベクトルを消さん", () => {
    const calls: Call[] = [];
    const base = fakeDeps(calls);
    const deps: Deps = {
      ...base,
      wrangler: (args) => {
        if (args.includes("--file")) throw new Error("delete failed");
        return base.wrangler(args);
      },
    };
    expect(() => run(["--env", "prod", "--all", "--execute", "--confirm", "prod"], deps)).toThrow(
      /delete failed/,
    );
    expect(calls.some((a) => a.includes("delete-vectors"))).toBe(false);
  });

  it("local は d1 export もベクトル削除も呼ばず、miniflare の置き場を写してから消す", () => {
    const calls: Call[] = [];
    const order: string[] = [];
    const base = fakeDeps(calls);
    const deps: Deps = {
      ...base,
      wrangler: (args) => {
        if (args.includes("--file")) order.push("delete");
        return base.wrangler(args);
      },
      copyDir: (from, to) => order.push(`copy ${from} -> ${to}`),
    };
    expect(run(["--env", "local", "--all", "--execute", "--confirm", "local"], deps)).toBe(0);
    expect(order).toHaveLength(2);
    expect(order[0]).toMatch(/^copy \.wrangler\/state\/v3\/d1 -> .*local-d1$/);
    expect(order[1]).toBe("delete");
    expect(calls.some((a) => a.includes("export"))).toBe(false);
    expect(calls.some((a) => a.includes("delete-vectors"))).toBe(false);
    for (const args of calls) {
      expect(args).toContain("--local");
      expect(args).toContain("--persist-to");
    }
  });

  it("stg は試しの D1 と Vectorize へ --env staging で繋ぐ", () => {
    const calls: Call[] = [];
    expect(run(["--env", "stg", "--all", "--execute", "--confirm", "stg"], fakeDeps(calls))).toBe(
      0,
    );
    for (const args of calls) {
      expect(args).toContain("--env");
      expect(args[args.indexOf("--env") + 1]).toBe("staging");
    }
    expect(calls.find((a) => a.includes("export"))).toContain("character-chat-v2-staging");
    expect(calls.find((a) => a.includes("delete-vectors"))).toContain("character-chat-v2-staging");
  });

  it.each([
    [0, []],
    [100, [100]],
    [101, [100, 1]],
  ])("記憶 %i 件のベクトルは %o 件ずつ、記憶の id から作った値で消す", (n, batches) => {
    const calls: Call[] = [];
    expect(
      run(
        ["--env", "prod", "--all", "--execute", "--confirm", "prod"],
        fakeDeps(calls, { memoryCount: n }),
      ),
    ).toBe(0);
    const vectorCalls = calls.filter((a) => a.includes("delete-vectors"));
    expect(vectorCalls.map((a) => a.length - a.indexOf("--ids") - 1)).toEqual(batches);
    const ids = vectorCalls.flatMap((a) => a.slice(a.indexOf("--ids") + 1));
    expect(ids).toEqual(memoryRows(n).map((r) => memoryVectorId(r.id, r.content)));
  });
});

// ── 本物のスキーマ（drizzle/ の migration を全部当てた SQLite）で消してみる ──

const MIGRATION_DIR = path.resolve(import.meta.dirname, "../drizzle");

const migratedDb = (): DatabaseSync => {
  if (!DatabaseSyncCtor) throw new Error("node:sqlite is not available");
  const db = new DatabaseSyncCtor(":memory:");
  // wrangler d1 migrations apply と同じ、ファイル名の順。
  for (const file of readdirSync(MIGRATION_DIR)
    .filter((f) => f.endsWith(".sql"))
    .sort()) {
    db.exec(readFileSync(path.join(MIGRATION_DIR, file), "utf-8"));
  }
  db.exec("PRAGMA foreign_keys = ON");
  return db;
};

type ColumnInfo = { name: string; type: string; notnull: number; dflt_value: unknown; pk: number };

// 必須列を型に合わせた仮の値で埋めて 1 行入れる（試験に関係ない列まで書かんで済む）。
const insert = (db: DatabaseSync, table: string, values: Record<string, unknown>) => {
  const columns = db.prepare(`PRAGMA table_info("${table}")`).all() as unknown as ColumnInfo[];
  const row: Record<string, unknown> = {};
  for (const col of columns) {
    if (col.name in values) row[col.name] = values[col.name];
    // INTEGER PRIMARY KEY は SQLite が採番する。
    else if (col.pk && /INT/i.test(col.type)) continue;
    else if ((col.notnull || col.pk) && col.dflt_value === null) {
      row[col.name] = /INT|REAL|NUM/i.test(col.type) ? 0 : `${table}-${col.name}`;
    }
  }
  const names = Object.keys(row);
  db.prepare(
    `INSERT INTO "${table}" (${names.map((n) => `"${n}"`).join(",")}) VALUES (${names.map(() => "?").join(",")})`,
  ).run(...(Object.values(row) as never[]));
};

const count = (db: DatabaseSync, table: string, where = "1=1") =>
  Number(
    (db.prepare(`SELECT count(*) AS n FROM "${table}" WHERE ${where}`).get() as { n: number }).n,
  );

// 利用者 u1/u2 とキャラ c1/c2 の組ごとに、旧・新の会話と学習を一揃い入れる。
const seed = (db: DatabaseSync) => {
  for (const u of ["u1", "u2"]) insert(db, "user", { id: u, email: `${u}@example.com` });
  for (const c of ["c1", "c2"]) {
    insert(db, "character", { id: c, user_id: "u1" });
    insert(db, "character_visual", { character_id: c });
    insert(db, "character_sub_image", { character_id: c });
    insert(db, "wardrobe_outfit", { id: `${c}-wo`, character_id: c });
    insert(db, "character_version", { id: `${c}-v1`, character_id: c, version: 1 });
    insert(db, "character_revision", {
      character_id: c,
      revision: 1,
      version_id: `${c}-v1`,
      action: "create",
    });
    insert(db, "v2_lore_entry", { id: `${c}-lore`, user_id: "u1", character_id: c, keyword: "k" });
    insert(db, "character_scene_default", { character_id: c });
    insert(db, "v2_character_publish", { character_id: c, user_id: "u1" });
    insert(db, "v2_character_voice", { character_id: c });
    insert(db, "v2_character_keep", { character_id: c, user_id: "u1" });
    insert(db, "v2_character_document", { id: `${c}-doc`, user_id: "u1", character_id: c });
    insert(db, "v2_character_document_chunk", { id: `${c}-chunk`, document_id: `${c}-doc` });
    insert(db, "rag_chunk", { id: `${c}-rag`, character_id: c, type: "exemplar" });
  }
  for (const u of ["u1", "u2"]) {
    for (const c of ["c1", "c2"]) {
      const k = `${u}-${c}`;
      // 旧（v1）
      insert(db, "conversation", { id: `conv-${k}`, user_id: u, character_id: c });
      insert(db, "message", {
        id: `msg-${k}`,
        user_id: u,
        conversation_id: `conv-${k}`,
        character_id: c,
        role: "user",
      });
      insert(db, "conversation", {
        id: `branch-${k}`,
        user_id: u,
        character_id: c,
        parent_conversation_id: `conv-${k}`,
        branched_from_message_id: `msg-${k}`,
      });
      insert(db, "memory_note", {
        id: `note-src-${k}`,
        user_id: u,
        character_id: c,
        source_message_id: `msg-${k}`,
      });
      insert(db, "memory_note", {
        id: `note-${k}`,
        user_id: u,
        character_id: c,
        source_message_id: null,
      });
      insert(db, "message_feedback", {
        id: `fb-${k}`,
        message_id: `msg-${k}`,
        user_id: u,
        conversation_id: `conv-${k}`,
        character_id: c,
      });
      insert(db, "scene_bookmark", {
        id: `bm-${k}`,
        user_id: u,
        conversation_id: `conv-${k}`,
        message_id: `msg-${k}`,
        character_id: c,
      });
      insert(db, "comic", {
        id: `comic-${k}`,
        user_id: u,
        conversation_id: `conv-${k}`,
        character_id: c,
      });
      insert(db, "conversation_scene_state", { conversation_id: `conv-${k}` });
      // 新（v2）
      insert(db, "v2_conversation", { id: `v2c-${k}`, user_id: u, character_id: c });
      insert(db, "v2_message", {
        id: `v2m-${k}`,
        conversation_id: `v2c-${k}`,
        turn: 1,
        role: "user",
      });
      insert(db, "v2_chunk", { id: `v2ch-${k}`, message_id: `v2m-${k}`, seq: 0 });
      insert(db, "v2_generation", {
        id: `gen-${k}`,
        conversation_id: `v2c-${k}`,
        turn: 1,
        status: "ok",
      });
      insert(db, "v2_ledger", { conversation_id: `v2c-${k}`, turn: 1 });
      insert(db, "v2_memory", {
        id: `mem-${k}`,
        conversation_id: `v2c-${k}`,
        kind: "fact",
        content: "覚えた事",
      });
      insert(db, "v2_memory_source", { memory_id: `mem-${k}`, source_message_id: `v2m-${k}` });
      insert(db, "v2_generation_memory", {
        generation_id: `gen-${k}`,
        memory_id: `mem-${k}`,
        rank: 1,
        via: "search",
      });
      insert(db, "v2_memory_job", {
        id: `job-${k}`,
        conversation_id: `v2c-${k}`,
        source_message_id: `v2m-${k}`,
        state: "completed",
      });
      insert(db, "v2_memory_tombstone", { conversation_id: `v2c-${k}`, content_hash: "h" });
      insert(db, "v2_summary", { id: `sum-${k}`, conversation_id: `v2c-${k}`, level: 1 });
      insert(db, "v2_image_generation", {
        id: `img-${k}`,
        conversation_id: `v2c-${k}`,
        character_id: c,
        status: "ok",
      });
    }
    insert(db, "v2_group", { id: `grp-${u}`, user_id: u });
    insert(db, "v2_group_member", {
      id: `gm-${u}`,
      group_id: `grp-${u}`,
      character_id: "c1",
      position: 0,
    });
    insert(db, "v2_group_message", { id: `gmsg-${u}`, group_id: `grp-${u}`, turn: 1 });
    insert(db, "v2_group_memory", { id: `gmem-${u}`, group_id: `grp-${u}`, character_id: "c1" });
    insert(db, "v2_group_memory", { id: `gmem2-${u}`, group_id: `grp-${u}`, character_id: "c2" });
    // 消さない表にも行を入れて、消す側の DELETE が外部キーで止まらんことを実データの形で見る。
    insert(db, "usage_log", { id: `usage-${u}`, user_id: u, conversation_id: `conv-${u}-c1` });
    insert(db, "v2_story", { id: `story-${u}`, user_id: u, character_id: "c1" });
    insert(db, "v2_clip", { id: `clip-${u}`, user_id: u, character_id: "c1", status: "ok" });
    insert(db, "v2_user_settings", { user_id: u });
    insert(db, "v2_learned_preference", {
      user_id: u,
      key: "callName",
      value: "ユウ",
      source: "talk",
    });
    insert(db, "v2_character_preference", { user_id: u, character_id: "c1", updated_at: 1 });
  }
};

const protectedCounts = (db: DatabaseSync) =>
  Object.fromEntries(PROTECTED_TABLES.map((t) => [t, count(db, t)]));

const apply = (db: DatabaseSync, what: What, scope: Scope) => {
  const sql = buildDeleteSql(buildPlan(what, scope).steps);
  assertDeleteSqlSafe(sql);
  // D1 は --file を 1 つの取引で流すので、ここでも取引に包んで defer_foreign_keys を効かせる。
  db.exec(`BEGIN;\n${sql}COMMIT;`);
};

describe("ベクトル id", () => {
  it("apps/v2 の memoryVectorId(id, hashMemorySource(content)) と同じ値になる", async () => {
    // engine・db は Workers の型（Ai・VectorizeIndex）を前提にするので、root の tsc に読ませんよう
    // 実行時だけ読み込む。値の突き合わせは本物の関数で行う。
    const enginePath = "../packages/engine/src/memory-vector";
    const dbPath = "../packages/db/src/memory-extraction-store";
    const { memoryVectorId: appMemoryVectorId } = (await import(/* @vite-ignore */ enginePath)) as {
      memoryVectorId: (id: string, hash: string) => Promise<string>;
    };
    const { hashMemorySource } = (await import(/* @vite-ignore */ dbPath)) as {
      hashMemorySource: (content: string) => Promise<string>;
    };
    for (const content of ["覚えた事", "", "絵文字 😀 と改行\nを含む"]) {
      expect(memoryVectorId("m1", content)).toBe(
        await appMemoryVectorId("m1", await hashMemorySource(content)),
      );
    }
    // 実行時の動的 import は vite が drizzle 等の依存ごと transform するため、
    // 負荷のある共有機では既定の 5 秒を超える。計測が目的ではないので timeout を広げる
  }, 30_000);
});

describe.skipIf(!DatabaseSyncCtor)("本物のスキーマで消す", () => {
  it("消さない表から消す表へ張った外部キーが無い（消すと実データで止まる）", () => {
    const db = migratedDb();
    const clearable = new Set(CLEARABLE_TABLES.map((s) => s.table));
    const tables = (
      db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]
    ).map((r) => r.name);
    const offenders: string[] = [];
    for (const table of tables) {
      if (clearable.has(table)) continue;
      const fks = db.prepare(`PRAGMA foreign_key_list("${table}")`).all() as { table: string }[];
      for (const fk of fks) if (clearable.has(fk.table)) offenders.push(`${table} -> ${fk.table}`);
    }
    expect(offenders).toEqual([]);
  });

  it("履歴だけなら会話にぶら下がる学習も消え、出どころの無いメモとキャラ単位のグループ記憶は残る", () => {
    const db = migratedDb();
    seed(db);
    apply(db, "history", { characterId: "c1" });
    expect(count(db, "v2_conversation", "character_id = 'c1'")).toBe(0);
    expect(count(db, "v2_memory", "conversation_id LIKE 'v2c-%-c1'")).toBe(0);
    expect(count(db, "v2_summary", "conversation_id LIKE 'v2c-%-c1'")).toBe(0);
    expect(count(db, "memory_note", "character_id = 'c1' AND source_message_id IS NOT NULL")).toBe(
      0,
    );
    expect(count(db, "memory_note", "character_id = 'c1' AND source_message_id IS NULL")).toBe(2);
    expect(count(db, "v2_group_memory", "character_id = 'c1'")).toBe(2);
    expect(count(db, "v2_memory", "conversation_id LIKE 'v2c-%-c2'")).toBe(2);
  });

  it("履歴だけ・全部なら、グループごと場の記憶も消える", () => {
    const db = migratedDb();
    seed(db);
    apply(db, "history", {});
    expect(count(db, "v2_group")).toBe(0);
    expect(count(db, "v2_group_memory")).toBe(0);
  });

  it("計画に出る表は全部 migration に存在する", () => {
    const db = migratedDb();
    const tables = new Set(
      (
        db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]
      ).map((r) => r.name),
    );
    for (const t of [...CLEARABLE_TABLES.map((s) => s.table), ...PROTECTED_TABLES]) {
      expect(tables, t).toContain(t);
    }
  });

  it.each(WHATS.flatMap((what) => SCOPES.map((scope) => [what, scope] as const)))(
    "%s %o でもキャラの表の件数は変わらん",
    (what, scope) => {
      const db = migratedDb();
      seed(db);
      const before = protectedCounts(db);
      apply(db, what, scope);
      expect(protectedCounts(db)).toEqual(before);
      expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    },
  );

  it("全部・両方なら会話と学習は 0 になり、キャラは残る", () => {
    const db = migratedDb();
    seed(db);
    // migration 自体が公式キャラを入れるので、件数は前と比べる。
    const characters = count(db, "character");
    apply(db, "all", {});
    for (const step of buildPlan("all", {}).steps)
      expect(count(db, step.table), step.table).toBe(0);
    expect(count(db, "character")).toBe(characters);
  });

  it("キャラ単位なら他のキャラの会話とグループの場は残り、そのキャラのグループ記憶だけ消える", () => {
    const db = migratedDb();
    seed(db);
    apply(db, "all", { characterId: "c1" });
    expect(count(db, "v2_conversation", "character_id = 'c1'")).toBe(0);
    expect(count(db, "v2_conversation", "character_id = 'c2'")).toBe(2);
    expect(count(db, "conversation", "character_id = 'c1'")).toBe(0);
    expect(count(db, "message", "character_id = 'c2'")).toBe(2);
    expect(count(db, "memory_note", "character_id = 'c1'")).toBe(0);
    expect(count(db, "v2_group")).toBe(2);
    expect(count(db, "v2_group_memory", "character_id = 'c1'")).toBe(0);
    expect(count(db, "v2_group_memory", "character_id = 'c2'")).toBe(2);
  });

  it("学習だけなら発言は残し、記憶と要約だけ消す", () => {
    const db = migratedDb();
    seed(db);
    apply(db, "learning", { userId: "u1" });
    expect(count(db, "v2_memory", "conversation_id LIKE 'v2c-u1-%'")).toBe(0);
    expect(count(db, "v2_summary", "conversation_id LIKE 'v2c-u1-%'")).toBe(0);
    expect(count(db, "memory_note", "user_id = 'u1'")).toBe(0);
    expect(count(db, "v2_message", "conversation_id LIKE 'v2c-u1-%'")).toBe(2);
    expect(count(db, "message", "user_id = 'u1'")).toBe(2);
    expect(count(db, "v2_memory", "conversation_id LIKE 'v2c-u2-%'")).toBe(2);
  });

  it("おぼえた好みは利用者の行なので、学習を利用者単位か全部で消す時だけ消える", () => {
    const left = (what: What, scope: Scope) => {
      const db = migratedDb();
      seed(db);
      apply(db, what, scope);
      return count(db, "v2_learned_preference");
    };
    expect(left("learning", { userId: "u1" })).toBe(1);
    expect(left("all", {})).toBe(0);
    expect(left("history", {})).toBe(2);
    expect(left("all", { characterId: "c1" })).toBe(2);
    expect(left("learning", { userId: "u1", characterId: "c1" })).toBe(2);
  });
});
