#!/usr/bin/env tsx
/**
 * 会話の履歴と学習した内容（記憶・要約）を手で消す。skill `clear-history` から呼ぶ。
 *
 *   tsx script/clear-history.ts --env local --all                       # dry-run（既定）
 *   tsx script/clear-history.ts --env prod --character <id> --what learning
 *   tsx script/clear-history.ts --env prod --all --execute --confirm prod # 実際に消す
 *
 * キャラの表（設定・版・見た目・画像・衣装・資料）には一切触らん。消すのは
 * CLEARABLE_TABLES に並べた表の行だけで、DROP や作り直しはせん。
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

export type EnvName = "local" | "stg" | "prod";
export type What = "history" | "learning" | "all";
export type Kind = "history" | "learning";

type EnvConfig = {
  dbName: string;
  // 本番・試しの束ねは apps/v2 の wrangler.jsonc にしか無いので v2 側の設定を正にする。
  config: string;
  wranglerEnv: string | null;
  remote: boolean;
  // ローカルは v2 の vite dev と同じ置き場を見る（apps/v2/vite.config.ts の persistState）。
  persistTo: string | null;
  vectorIndex: string | null;
};

export const ENVIRONMENTS: Record<EnvName, EnvConfig> = {
  local: {
    dbName: "adult-ai-db",
    config: "apps/v2/wrangler.jsonc",
    wranglerEnv: null,
    remote: false,
    persistTo: ".wrangler/state",
    // ローカルは V2_RAG_ENABLED=0 で Vectorize に繋がん。
    vectorIndex: null,
  },
  stg: {
    dbName: "character-chat-v2-staging",
    config: "apps/v2/wrangler.jsonc",
    wranglerEnv: "staging",
    remote: true,
    persistTo: null,
    vectorIndex: "character-chat-v2-staging",
  },
  prod: {
    dbName: "adult-ai-db",
    config: "apps/v2/wrangler.jsonc",
    wranglerEnv: "rag",
    remote: true,
    persistTo: null,
    vectorIndex: "adult-ai-v2-memory",
  },
};

/**
 * 消したら困る表。前後で件数を数えて 1 件でもずれたら失敗にする。
 * キャラ本体とその子、キャラに付く資料、利用者の行。
 */
export const PROTECTED_TABLES = [
  "user",
  "character",
  "character_version",
  "character_revision",
  "character_visual",
  "character_distinctive_mark",
  "character_default_outfit_tag",
  "character_undress_progression",
  "character_sub_image",
  "character_scene_default",
  "wardrobe_outfit",
  "wardrobe_outfit_tag",
  "wardrobe_outfit_occasion",
  "v2_character_publish",
  "v2_character_voice",
  "v2_character_keep",
  "v2_character_preference",
  "v2_character_document",
  "v2_character_document_chunk",
  "v2_lore_entry",
  "v2_foreshadow",
  "rag_chunk",
] as const;

export type Scope = { userId?: string; characterId?: string };

type Ctx = {
  what: What;
  scope: Scope;
  /** v2_conversation の対象 id を返す副問い合わせ。 */
  c2: string;
  /** 旧 conversation の対象 id を返す副問い合わせ。 */
  c1: string;
  /** v2_group の対象 id。キャラ単位では null（複数キャラの場なので切らん）。 */
  g2: string | null;
  g1: string | null;
  mem: string;
  gen: string;
  m1: string;
  m2: string;
  cond: (userCol: string, charCol: string) => string;
};

type TableSpec = {
  table: string;
  kind: Kind;
  /** null はこの範囲では消さん（理由は skipReason）。 */
  where: (ctx: Ctx) => string | null;
  skipReason?: string;
};

const GROUP_SKIP = "グループは複数キャラの場なので、キャラ単位では消さん";

/**
 * 消してよい表。並びは子 → 親の順（外部キーで止まらんように）。
 * history を消すと、会話にぶら下がる学習（v2_memory 等）は外部キーで残せんので
 * 一緒に消す。learning だけなら会話の本文は残す。
 */
export const CLEARABLE_TABLES: readonly TableSpec[] = [
  // ── 学習した内容（v2） ──
  {
    table: "v2_generation_memory",
    kind: "learning",
    // 生成ログを消す時は、その生成に紐づく行も消さんと v2_generation が外部キーで消せん。
    where: (c) =>
      c.what === "learning"
        ? `memory_id IN (${c.mem})`
        : `memory_id IN (${c.mem}) OR generation_id IN (${c.gen})`,
  },
  { table: "v2_memory_source", kind: "learning", where: (c) => `memory_id IN (${c.mem})` },
  { table: "v2_memory_use", kind: "learning", where: (c) => `conversation_id IN (${c.c2})` },
  { table: "v2_memory_job", kind: "learning", where: (c) => `conversation_id IN (${c.c2})` },
  // 手で消した記憶の本文が残っとるので、学習を消すなら一緒に消す。
  { table: "v2_memory_tombstone", kind: "learning", where: (c) => `conversation_id IN (${c.c2})` },
  { table: "v2_memory", kind: "learning", where: (c) => `conversation_id IN (${c.c2})` },
  { table: "v2_summary", kind: "learning", where: (c) => `conversation_id IN (${c.c2})` },
  {
    table: "v2_group_memory",
    kind: "learning",
    where: (c) => {
      // 履歴だけの時は、消すグループにぶら下がる分だけ（cascade で消えるのと同じ範囲）。
      if (c.what === "history") return c.g2 ? `group_id IN (${c.g2})` : null;
      const parts: string[] = [];
      if (c.scope.userId)
        parts.push(`group_id IN (SELECT id FROM v2_group WHERE user_id = ${q(c.scope.userId)})`);
      if (c.scope.characterId) parts.push(`character_id = ${q(c.scope.characterId)}`);
      return parts.length > 0 ? parts.join(" AND ") : "1=1";
    },
    skipReason: GROUP_SKIP,
  },
  {
    table: "v2_learned_preference",
    kind: "learning",
    // 会話にもキャラにも紐づかん利用者の行。
    where: (c) =>
      c.what === "history" || c.scope.characterId
        ? null
        : c.scope.userId
          ? `user_id = ${q(c.scope.userId)}`
          : "1=1",
    skipReason: "利用者ごとの行なので、履歴だけやキャラ単位では消さん",
  },
  // ── 学習した内容（v1） ──
  {
    table: "memory_note",
    kind: "learning",
    // 履歴だけの時は、消す発言を出どころに持つ行だけ（source_message_id の cascade と同じ範囲）。
    where: (c) =>
      c.what === "history" ? `source_message_id IN (${c.m1})` : c.cond("user_id", "character_id"),
  },
  // ── 会話の履歴（v2） ──
  { table: "v2_chunk", kind: "history", where: (c) => `message_id IN (${c.m2})` },
  { table: "v2_message_mark", kind: "history", where: (c) => `conversation_id IN (${c.c2})` },
  { table: "v2_foreshadow_unlock", kind: "history", where: (c) => `conversation_id IN (${c.c2})` },
  { table: "v2_image_generation", kind: "history", where: (c) => `conversation_id IN (${c.c2})` },
  { table: "v2_video_generation", kind: "history", where: (c) => `conversation_id IN (${c.c2})` },
  { table: "v2_ledger", kind: "history", where: (c) => `conversation_id IN (${c.c2})` },
  { table: "v2_generation", kind: "history", where: (c) => `conversation_id IN (${c.c2})` },
  { table: "v2_message", kind: "history", where: (c) => `conversation_id IN (${c.c2})` },
  {
    table: "v2_conversation",
    kind: "history",
    where: (c) => c.cond("user_id", "character_id"),
  },
  {
    table: "v2_group_message",
    kind: "history",
    where: (c) => (c.g2 ? `group_id IN (${c.g2})` : null),
    skipReason: GROUP_SKIP,
  },
  {
    table: "v2_group_member",
    kind: "history",
    where: (c) => (c.g2 ? `group_id IN (${c.g2})` : null),
    skipReason: GROUP_SKIP,
  },
  {
    table: "v2_group",
    kind: "history",
    where: (c) => (c.g2 ? `id IN (${c.g2})` : null),
    skipReason: GROUP_SKIP,
  },
  // ── 会話の履歴（v1） ──
  { table: "message_feedback", kind: "history", where: (c) => `conversation_id IN (${c.c1})` },
  { table: "scene_bookmark", kind: "history", where: (c) => `conversation_id IN (${c.c1})` },
  { table: "comic", kind: "history", where: (c) => `conversation_id IN (${c.c1})` },
  { table: "conversation_share", kind: "history", where: (c) => `conversation_id IN (${c.c1})` },
  {
    table: "conversation_scene_state",
    kind: "history",
    where: (c) => `conversation_id IN (${c.c1})`,
  },
  {
    table: "conversation_scene_body_fluid",
    kind: "history",
    where: (c) => `conversation_id IN (${c.c1})`,
  },
  { table: "quality_report_dedup", kind: "history", where: (c) => `conversation_id IN (${c.c1})` },
  { table: "message", kind: "history", where: (c) => `conversation_id IN (${c.c1})` },
  { table: "conversation", kind: "history", where: (c) => c.cond("user_id", "character_id") },
  {
    table: "group_message",
    kind: "history",
    where: (c) => (c.g1 ? `group_id IN (${c.g1})` : null),
    skipReason: GROUP_SKIP,
  },
  {
    table: "chat_group",
    kind: "history",
    where: (c) => (c.g1 ? `id IN (${c.g1})` : null),
    skipReason: GROUP_SKIP,
  },
  {
    table: "streaming_chunk",
    kind: "history",
    // 返事の生の流れの控え。キャラ列が無いのでキャラ単位では切れん。
    where: (c) =>
      c.scope.characterId ? null : c.scope.userId ? `user_id = ${q(c.scope.userId)}` : "1=1",
    skipReason: "キャラの列が無いので、キャラ単位では消さん",
  },
];

const CLEARABLE_NAMES = new Set(CLEARABLE_TABLES.map((t) => t.table));

// キャラ id は日本語を含む（import-charap-…）ので文字種は絞らん。引用符・空白・
// バックスラッシュ・セミコロンは id に出ないので、混ざっていたら打ち間違いとして止める。
const ID_PATTERN = /^[^\s'"`;\\]{1,200}$/u;

function q(value: string): string {
  if (!ID_PATTERN.test(value)) throw new Error(`id の形が不正です: ${value}`);
  return `'${value}'`;
}

export type Step = { table: string; kind: Kind; where: string };
export type Plan = { steps: Step[]; skipped: { table: string; reason: string }[] };

export function buildPlan(what: What, scope: Scope): Plan {
  const cond = (userCol: string, charCol: string): string => {
    const parts: string[] = [];
    if (scope.userId) parts.push(`${userCol} = ${q(scope.userId)}`);
    if (scope.characterId) parts.push(`${charCol} = ${q(scope.characterId)}`);
    return parts.length > 0 ? parts.join(" AND ") : "1=1";
  };
  const userOnly = scope.userId ? `user_id = ${q(scope.userId)}` : "1=1";
  const c2 = `SELECT id FROM v2_conversation WHERE ${cond("user_id", "character_id")}`;
  const c1 = `SELECT id FROM conversation WHERE ${cond("user_id", "character_id")}`;
  const ctx: Ctx = {
    what,
    scope,
    c2,
    c1,
    g2: scope.characterId ? null : `SELECT id FROM v2_group WHERE ${userOnly}`,
    g1: scope.characterId ? null : `SELECT id FROM chat_group WHERE ${userOnly}`,
    mem: `SELECT id FROM v2_memory WHERE conversation_id IN (${c2})`,
    gen: `SELECT id FROM v2_generation WHERE conversation_id IN (${c2})`,
    m1: `SELECT id FROM message WHERE conversation_id IN (${c1})`,
    m2: `SELECT id FROM v2_message WHERE conversation_id IN (${c2})`,
    cond,
  };
  const steps: Step[] = [];
  const skipped: Plan["skipped"] = [];
  for (const spec of CLEARABLE_TABLES) {
    // history は会話にぶら下がる学習も連れていくので、learning の表も where 次第で入る。
    if (what === "learning" && spec.kind === "history") continue;
    const where = spec.where(ctx);
    if (where === null) {
      skipped.push({ table: spec.table, reason: spec.skipReason ?? "対象外" });
      continue;
    }
    steps.push({ table: spec.table, kind: spec.kind, where });
  }
  return { steps, skipped };
}

export function buildCountSql(steps: readonly Step[]): string {
  return `SELECT ${steps
    .map((s) => `(SELECT count(*) FROM ${s.table} WHERE ${s.where}) AS "${s.table}"`)
    .join(", ")}`;
}

export function buildProtectedCountSql(): string {
  return `SELECT ${PROTECTED_TABLES.map((t) => `(SELECT count(*) FROM "${t}") AS "${t}"`).join(", ")}`;
}

export function buildDeleteSql(steps: readonly Step[]): string {
  // conversation と message は互いを参照し合う（branched_from_message_id）ので、
  // 外部キーの検査を取引の最後まで遅らせる。
  const lines = ["PRAGMA defer_foreign_keys = true;"];
  for (const s of steps) lines.push(`DELETE FROM ${s.table} WHERE ${s.where};`);
  return `${lines.join("\n")}\n`;
}

/**
 * 実行直前の最後の柵。DELETE 以外の書き込みと、守る表を的にした DELETE を弾く。
 * 計画の作り方を後で変えても、ここで止まる。
 */
export function assertDeleteSqlSafe(sql: string): void {
  const statements = sql
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);
  for (const statement of statements) {
    if (/^PRAGMA defer_foreign_keys = true$/.test(statement)) continue;
    const match = /^DELETE FROM ([a-z0-9_]+) WHERE /.exec(statement);
    if (!match) throw new Error(`DELETE 以外の文は流さん: ${statement.slice(0, 80)}`);
    if (!CLEARABLE_NAMES.has(match[1])) throw new Error(`消してよい表ではない: ${match[1]}`);
    // id の値（'update@…' 等）で誤検知せんよう、文字列リテラルは潰してから見る。
    const code = statement.replace(/'[^']*'/g, "''");
    if (/\b(DROP|ALTER|UPDATE|INSERT|CREATE|REPLACE)\b/i.test(code)) {
      throw new Error(`書き込みが混ざっとる: ${statement.slice(0, 80)}`);
    }
    for (const table of PROTECTED_TABLES) {
      // 列名（character_id 等）には当たらず、表名としての出現だけを拾う。
      if (new RegExp(`(?<![A-Za-z0-9_"])"?${table}"?(?![A-Za-z0-9_])`).test(code)) {
        throw new Error(`守る表 ${table} に触る文がある: ${statement.slice(0, 80)}`);
      }
    }
  }
}

// apps/v2 の memoryVectorId(id, hashMemorySource(content)) と同じ値。
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
export const memoryVectorId = (id: string, content: string): string =>
  sha256(JSON.stringify([id, sha256(content)]));

export type Options = {
  env: EnvName;
  what: What;
  scope: Scope;
  execute: boolean;
  confirm: string | null;
};

const USAGE = `使い方:
  tsx script/clear-history.ts --env <local|stg|prod> <範囲> [--what history|learning|all] [--execute --confirm <env>]
範囲（どれか必須。--user と --character は併用で AND）:
  --all                 全部
  --user <user_id>      利用者単位
  --character <id>      キャラ単位
既定は dry-run（件数を出すだけ）。消すのは --execute と、--confirm に同じ環境名を渡した時だけ。`;

export function parseArgs(argv: readonly string[]): Options {
  let env: EnvName | null = null;
  let what: What = "all";
  let all = false;
  const scope: Scope = {};
  let execute = false;
  let confirm: string | null = null;
  const value = (i: number, flag: string): string => {
    const v = argv[i + 1];
    if (!v || v.startsWith("--")) throw new Error(`${flag} に値がありません\n${USAGE}`);
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    switch (arg) {
      case "--env": {
        const v = value(i++, arg);
        if (!(v in ENVIRONMENTS)) throw new Error(`--env は local / stg / prod のどれか: ${v}`);
        env = v as EnvName;
        break;
      }
      case "--what": {
        const v = value(i++, arg);
        if (v !== "history" && v !== "learning" && v !== "all") {
          throw new Error(`--what は history / learning / all のどれか: ${v}`);
        }
        what = v;
        break;
      }
      case "--all":
        all = true;
        break;
      case "--user":
        scope.userId = value(i++, arg);
        q(scope.userId);
        break;
      case "--character":
        scope.characterId = value(i++, arg);
        q(scope.characterId);
        break;
      case "--execute":
        execute = true;
        break;
      case "--confirm":
        confirm = value(i++, arg);
        break;
      default:
        throw new Error(`不明な引数: ${arg}\n${USAGE}`);
    }
  }
  if (!env) throw new Error(`--env が要ります\n${USAGE}`);
  const scoped = Boolean(scope.userId || scope.characterId);
  // 範囲の書き忘れで全部消えるのを防ぐため、全部は --all で明示させる。
  if (all === scoped)
    throw new Error(`範囲は --all か --user/--character のどちらか一方\n${USAGE}`);
  return { env, what, scope, execute, confirm };
}

export type Deps = {
  wrangler: (args: string[]) => string;
  log: (line: string) => void;
  now: () => Date;
  mkdir: (dir: string) => void;
  writeFile: (file: string, body: string) => void;
  copyDir: (from: string, to: string) => void;
};

const defaultDeps: Deps = {
  wrangler: (args) =>
    execFileSync("npx", ["wrangler", ...args], {
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "inherit"],
      maxBuffer: 512 * 1024 * 1024,
    }),
  log: (line) => console.log(line),
  now: () => new Date(),
  // 控えには会話の本文が入るので、他の OS 利用者から読めんようにする。
  mkdir: (dir) => mkdirSync(dir, { recursive: true, mode: 0o700 }),
  writeFile: (file, body) => {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, body);
  },
  copyDir: (from, to) => cpSync(from, to, { recursive: true, errorOnExist: true }),
};

function d1Args(env: EnvConfig): string[] {
  const args = [env.dbName, "-c", env.config];
  if (env.wranglerEnv) args.push("--env", env.wranglerEnv);
  args.push(env.remote ? "--remote" : "--local");
  if (env.persistTo) args.push("--persist-to", env.persistTo);
  return args;
}

function queryRows<T>(deps: Deps, env: EnvConfig, sql: string): T[] {
  const out = deps.wrangler(["d1", "execute", ...d1Args(env), "--json", "--command", sql]);
  // wrangler は JSON の前に「▲ [WARNING] …」の案内行を出す事がある。`[` の最初の出現では
  // 案内行に当たるので、行頭の `[` の後に `{` か `]` が続く所（JSON 配列の始まり）から読む。
  const start = out.search(/^\[\s*[{\]]/m);
  if (start < 0) throw new Error(`wrangler の出力に JSON がありません: ${out.slice(0, 200)}`);
  const json = out.slice(start);
  const parsed = JSON.parse(json) as Array<{ results?: T[] }>;
  return parsed[0]?.results ?? [];
}

function queryCounts(deps: Deps, env: EnvConfig, sql: string): Record<string, number> {
  const row = queryRows<Record<string, number>>(deps, env, sql)[0];
  if (!row) throw new Error("件数が取れませんでした");
  return Object.fromEntries(Object.entries(row).map(([k, v]) => [k, Number(v)]));
}

function printCounts(deps: Deps, title: string, counts: Record<string, number>, kinds?: Step[]) {
  deps.log(title);
  for (const [table, n] of Object.entries(counts)) {
    const kind = kinds?.find((s) => s.table === table)?.kind;
    const label = kind === "learning" ? "学習" : kind === "history" ? "履歴" : "";
    deps.log(`  ${table.padEnd(32)} ${String(n).padStart(8)} 件 ${label}`);
  }
}

function printPlan(deps: Deps, opts: Options, env: EnvConfig) {
  const scopeLabel =
    [
      opts.scope.userId && `user=${opts.scope.userId}`,
      opts.scope.characterId && `character=${opts.scope.characterId}`,
    ]
      .filter(Boolean)
      .join(" ") || "全部";
  deps.log(`環境: ${opts.env}（${env.dbName}）  範囲: ${scopeLabel}  消す物: ${opts.what}`);
  deps.log(opts.execute ? "モード: 実行" : "モード: DRY-RUN（件数を出すだけ）");
}

// ベクトル id は記憶の本文から作るので、行を消す前に拾っておく。
function collectVectorIds(deps: Deps, env: EnvConfig, plan: Plan): string[] {
  const memoryStep = plan.steps.find((s) => s.table === "v2_memory");
  if (!env.vectorIndex || !memoryStep) return [];
  const rows = queryRows<{ id: string; content: string }>(
    deps,
    env,
    `SELECT id, content FROM v2_memory WHERE ${memoryStep.where}`,
  );
  return rows.map((r) => memoryVectorId(r.id, r.content));
}

/** 消した後の突き合わせ。守る表が 1 件でもずれたか、消し残りがあれば失敗。 */
function verifyAfter(
  deps: Deps,
  env: EnvConfig,
  plan: Plan,
  protectedBefore: Record<string, number>,
  backupDir: string,
): boolean {
  const protectedAfter = queryCounts(deps, env, buildProtectedCountSql());
  const changed = PROTECTED_TABLES.filter((t) => protectedAfter[t] !== protectedBefore[t]);
  for (const t of changed) deps.log(`  ✗ ${t}: ${protectedBefore[t]} → ${protectedAfter[t]}`);
  if (changed.length > 0) {
    // 増えただけなら、実行中にアプリで話したか利用者が増えた可能性もある（減ったら消しすぎ）。
    deps.log(
      `失敗: 消さないはずの表の件数が変わった（増えただけなら実行中の書き込みでも同じ表示になる）。控え: ${backupDir}`,
    );
    return false;
  }
  const after = queryCounts(deps, env, buildCountSql(plan.steps));
  const left = Object.entries(after).filter(([, n]) => n !== 0);
  if (left.length > 0) {
    printCounts(deps, "失敗: 消し残りがある", Object.fromEntries(left));
    return false;
  }
  return true;
}

/** 受理された id の数を onAccepted に渡す（途中で落ちた時に、どこまで流れたかを出すため）。 */
function deleteVectors(
  deps: Deps,
  env: EnvConfig,
  vectorIds: readonly string[],
  onAccepted: (count: number) => void,
) {
  if (!env.vectorIndex || vectorIds.length === 0) return;
  // 一度に渡す id の数を抑える（コマンド行の長さ）。
  for (let i = 0; i < vectorIds.length; i += 100) {
    const args = ["vectorize", "delete-vectors", env.vectorIndex, "-c", env.config];
    if (env.wranglerEnv) args.push("--env", env.wranglerEnv);
    const batch = vectorIds.slice(i, i + 100);
    deps.wrangler([...args, "--ids", ...batch]);
    onAccepted(batch.length);
  }
  deps.log(`Vectorize: ${vectorIds.length} 件のベクトルを消した`);
}

function executePlan(
  deps: Deps,
  opts: Options,
  env: EnvConfig,
  plan: Plan,
  protectedBefore: Record<string, number>,
): number {
  const stamp = deps.now().toISOString().replace(/[:.]/g, "-");
  const backupDir = path.join(".work", "backups", "clear-history", `${opts.env}-${stamp}`);
  deps.mkdir(backupDir);
  // 消す前に D1 全体の控えを取る。取れなければ消さん（投げて止まる）。
  let backup = backupDir;
  if (env.remote) {
    backup = path.join(backupDir, "d1-full.sql");
    deps.wrangler(["d1", "export", ...d1Args(env), "--output", backup]);
    deps.log(`控え: ${backup}`);
  } else if (env.persistTo) {
    // `d1 export --local` は --persist-to を受け付けず、設定の隣（apps/v2/.wrangler）の
    // 別の空の DB を黙って書き出す。なので local は miniflare の D1 の置き場ごと写す。
    backup = path.join(backupDir, "local-d1");
    deps.copyDir(path.join(env.persistTo, "v3", "d1"), backup);
    deps.log(`控え: ${backup}`);
  }
  const vectorIds = collectVectorIds(deps, env, plan);
  if (vectorIds.length > 0) {
    deps.writeFile(path.join(backupDir, "vector-ids.txt"), `${vectorIds.join("\n")}\n`);
  }

  const sql = buildDeleteSql(plan.steps);
  assertDeleteSqlSafe(sql);
  const sqlFile = path.join(backupDir, "delete.sql");
  deps.writeFile(sqlFile, sql);
  deps.wrangler(["d1", "execute", ...d1Args(env), "--yes", "--file", sqlFile]);

  // ここから先は D1 が消え済み。行が無いとベクトル id を作り直せんので、落ちたら控えの場所を必ず出す。
  const vectorFile = path.join(backupDir, "vector-ids.txt");
  const vectorCommand = `npx wrangler vectorize delete-vectors ${env.vectorIndex} -c ${env.config} --env ${env.wranglerEnv} --ids <${vectorFile} の id...>`;
  const hasVectors = Boolean(env.vectorIndex) && vectorIds.length > 0;
  const stopped = (reason: string, vectorState = "Vectorize は未実行") => {
    deps.log(`止まった: ${reason}`);
    deps.log(`D1 の DELETE は流し済み。${vectorState}。控え: ${backupDir}`);
  };
  // 突き合わせが済んでおらんので、ベクトルを消すか D1 を戻すかは件数を見直してから決める。
  const unverified = (reason: string) => {
    stopped(reason);
    deps.log("次の手順:");
    deps.log(`  1. 同じ引数で dry-run（--execute なし）を流し、D1 の件数を見直す`);
    deps.log(
      `  2. 「消さない」側の件数が前と違えば、ベクトルは消さず控え ${backup} から戻すか持ち主と決める`,
    );
    if (hasVectors) {
      deps.log(`  3. 前と同じで「消える行」が 0 件なら、ベクトルを消す: ${vectorCommand}`);
    }
  };
  let verified: boolean;
  try {
    verified = verifyAfter(deps, env, plan, protectedBefore, backupDir);
  } catch (error) {
    unverified(`消した後の件数が取れなかった（${error instanceof Error ? error.message : error}）`);
    return 1;
  }
  if (!verified) {
    unverified("消した後の突き合わせが合わんかった");
    return 1;
  }
  deps.log("D1: 消し終わり。キャラの表の件数は前と同じ。");
  // ベクトルは D1 が通ってから消す。先に消すと、D1 が落ちた時に記憶だけ残って検索に出なくなる。
  let accepted = 0;
  try {
    deleteVectors(deps, env, vectorIds, (n) => (accepted += n));
  } catch (error) {
    stopped(
      `Vectorize の削除が落ちた（${error instanceof Error ? error.message : error}）`,
      accepted > 0
        ? `Vectorize は ${vectorIds.length} 件中 ${accepted} 件まで受理済みで、残りは未実行`
        : "Vectorize は未実行",
    );
    // D1 は突き合わせ済みなので、残りのベクトルを消し直すだけでよい（消し済みの id を渡しても害は無い）。
    deps.log(`D1 は突き合わせ済み。ベクトルを消し直す: ${vectorCommand}`);
    return 1;
  }
  deps.log(`完了。控えと実行した SQL: ${backupDir}`);
  return 0;
}

export function run(argv: readonly string[], deps: Deps = defaultDeps): number {
  const opts = parseArgs(argv);
  const env = ENVIRONMENTS[opts.env];
  const plan = buildPlan(opts.what, opts.scope);
  printPlan(deps, opts, env);

  const before = queryCounts(deps, env, buildCountSql(plan.steps));
  const protectedBefore = queryCounts(deps, env, buildProtectedCountSql());
  printCounts(deps, "【消える行】", before, plan.steps);
  for (const s of plan.skipped) deps.log(`  ${s.table.padEnd(32)}     対象外（${s.reason}）`);
  if (env.vectorIndex && plan.steps.some((s) => s.table === "v2_memory")) {
    deps.log(`  Vectorize ${env.vectorIndex} の記憶ベクトル: v2_memory と同じ件数を消す`);
  }
  printCounts(deps, "【消さない（前後で件数を突き合わせる）】", protectedBefore);

  if (!opts.execute) {
    deps.log("DRY-RUN 完了。何も消していません。");
    return 0;
  }
  if (opts.confirm !== opts.env) {
    deps.log(
      `消すには --confirm ${opts.env} を付けてください（取り違え防止）。何も消していません。`,
    );
    return 2;
  }
  return executePlan(deps, opts, env, plan, protectedBefore);
}

// テストから import された時は動かさん。
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  try {
    process.exitCode = run(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
