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

  it("柵はキャラの表への DELETE・DROP・副問い合わせを止める", () => {
    expect(() => assertDeleteSqlSafe("DELETE FROM character WHERE 1=1;")).toThrow();
    expect(() => assertDeleteSqlSafe("DROP TABLE v2_message;")).toThrow();
    expect(() =>
      assertDeleteSqlSafe("DELETE FROM v2_message WHERE id IN (SELECT id FROM character);"),
    ).toThrow(/character/);
    expect(() => assertDeleteSqlSafe("DELETE FROM character_visual WHERE 1=1;")).toThrow();
    // 値に表名や SQL の語が入っていても誤検知はせん。
    expect(() =>
      assertDeleteSqlSafe("DELETE FROM v2_conversation WHERE user_id = 'update@example.com';"),
    ).not.toThrow();
    // 値に表名が入っていても誤検知はせん。
    expect(() =>
      assertDeleteSqlSafe("DELETE FROM v2_conversation WHERE user_id = 'user@example.com';"),
    ).not.toThrow();
  });
});

type Call = string[];
// 件数の問い合わせに答える偽の wrangler。削除（--file）の前は 3 件、後は消える側 0 件を返す。
// characterAfter を渡すと、削除後の character の件数をずらせる。
const fakeDeps = (calls: Call[], characterAfter = 3): Deps => {
  let deleted = false;
  return {
    wrangler: (args) => {
      calls.push(args);
      if (args.includes("--file")) deleted = true;
      if (!args.includes("--command")) return "";
      const sql = args[args.indexOf("--command") + 1];
      if (sql.startsWith("SELECT id, content FROM v2_memory")) {
        return JSON.stringify([{ results: [{ id: "m1", content: "覚えた事" }] }]);
      }
      const columns = [...sql.matchAll(/AS "([a-z0-9_]+)"/g)].map((m) => m[1]);
      const isProtected = sql.includes('FROM "character"');
      const value = (c: string) =>
        !deleted ? 3 : isProtected ? (c === "character" ? characterAfter : 3) : 0;
      return JSON.stringify([{ results: [Object.fromEntries(columns.map((c) => [c, value(c)]))] }]);
    },
    log: () => {},
    now: () => new Date("2026-12-05T00:00:00Z"),
    mkdir: () => {},
    writeFile: () => {},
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
    expect(out).toMatch(/d1-full\.sql/);
    expect(calls.some((a) => a.includes("delete-vectors"))).toBe(false);
  });

  it("消した後にキャラの件数がずれたら失敗で止まり、ベクトルは消さん", () => {
    const calls: Call[] = [];
    const lines: string[] = [];
    const deps = { ...fakeDeps(calls, 2), log: (line: string) => lines.push(line) };
    expect(run(["--env", "prod", "--all", "--execute", "--confirm", "prod"], deps)).toBe(1);
    expect(lines.join("\n")).toMatch(/突き合わせが合わんかった/);
    expect(lines.join("\n")).toMatch(/dry-run/);
    expect(calls.some((a) => a.includes("delete-vectors"))).toBe(false);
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

describe.skipIf(!DatabaseSyncCtor)("本物のスキーマで消す", () => {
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
});
