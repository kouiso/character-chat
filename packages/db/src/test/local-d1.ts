// テスト用: ローカル D1（既定は実行ごとの一時 store、dev store は使わない）に
// migration を当ててから getPlatformProxy で束縛する。
// @v2/cf に同じ処理があるが、cf は check.ts で @v2/db に依存しとるので db 側から cf を使うと
// ワークスペースの依存が循環する。wrangler を直接使って db 側で閉じる。
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { getPlatformProxy } from "wrangler";

import { createDb, type V2Db } from "../client";

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const REPO_ROOT = path.resolve(PACKAGE_ROOT, "../..");
const DRIZZLE_DIR = path.join(REPO_ROOT, "drizzle");
const WRANGLER_CONFIG = path.join(REPO_ROOT, "packages/cf/wrangler.local.jsonc");
// getPlatformProxy の persist.path は v3 ディレクトリそのもの、wrangler CLI の --persist-to は
// その親（CLI が自分で /v3 を足す）。@v2/cf と同じ非対称の吸収。
// dev サーバーと root の pnpm db:migrate:local が使う store。テストは globalSetup が
// WRANGLER_PERSIST_DIR を一時ディレクトリへ向けるので、ここを直接開くのは dev 側だけ。
export const DEV_PERSIST_ROOT = path.join(REPO_ROOT, ".wrangler/state");
// 環境変数は呼び出し時に読む（globalSetup が worker 起動前に差し込む値を拾うため）。
// Vitest の VITEST_WORKER_ID は isolate したファイルごとに増えるが、VITEST_POOL_ID は
// maxWorkers の実行枠の番号で、同じ枠は同時に走らない。ファイルを並列にしても
// 同じ sqlite を開かない最小の単位なので、store は pool ごとに分ける。
export const resolvePersistRoot = (): string => {
  const base = path.resolve(process.env.WRANGLER_PERSIST_DIR ?? DEV_PERSIST_ROOT);
  const poolId = process.env.VITEST_POOL_ID;
  if (!process.env.WRANGLER_PERSIST_DIR || !poolId) return base;
  return path.join(base, `pool-${poolId}`);
};
const WRANGLER_BIN = path.join(PACKAGE_ROOT, "node_modules/.bin/wrangler");
const WRANGLER_PACKAGE_JSON = path.join(PACKAGE_ROOT, "node_modules/wrangler/package.json");
const MIGRATION_READY_FILE = ".v2-local-d1-migrations-ready";

let cachedMigrationHash: string | undefined;
// 同じ実行枠の後続ファイルで wrangler を起動し直さないよう、適用済みの印を残す。
// migration 本文・wrangler の設定と版を hash に入れるので、使い回しの store で
// 新しい migration だけ適用されないまま進む事はない。
const migrationHash = (): string => {
  if (cachedMigrationHash) return cachedMigrationHash;
  const hash = createHash("sha256");
  const files = readdirSync(DRIZZLE_DIR)
    .filter((fileName) => fileName.endsWith(".sql"))
    .sort();
  for (const fileName of files) {
    hash.update(fileName);
    hash.update("\0");
    hash.update(readFileSync(path.join(DRIZZLE_DIR, fileName)));
    hash.update("\0");
  }
  hash.update(readFileSync(WRANGLER_CONFIG));
  hash.update(readFileSync(WRANGLER_PACKAGE_JSON));
  cachedMigrationHash = hash.digest("hex");
  return cachedMigrationHash;
};

type LocalEnv = { DB: D1Database };

// 空の persistRoot へ全 migration（2026-11 時点で 134 本）を当てる経路は、migration が増えるほど
// 長くなり既定の 60 秒を超える（CI の fresh 適用だけで約 35 秒、負荷の高い手元では 200 秒超）。
export const FRESH_LOCAL_D1_TIMEOUT_MS = 300_000;

export type LocalD1 = { db: V2Db; d1: D1Database; dispose: () => Promise<void> };
export type OpenLocalD1Options = { persistRoot?: string };

export const openLocalD1 = async ({
  persistRoot = resolvePersistRoot(),
}: OpenLocalD1Options = {}): Promise<LocalD1> => {
  const resolvedPersistRoot = path.resolve(persistRoot);
  const readyFile = path.join(resolvedPersistRoot, MIGRATION_READY_FILE);
  const hash = migrationHash();
  const canReuseMigration =
    Boolean(process.env.WRANGLER_PERSIST_DIR) &&
    existsSync(readyFile) &&
    readFileSync(readyFile, "utf8") === hash;
  if (!canReuseMigration) {
    execFileSync(
      WRANGLER_BIN,
      [
        "d1",
        "migrations",
        "apply",
        "adult-ai-db",
        "--local",
        "-c",
        WRANGLER_CONFIG,
        "--persist-to",
        resolvedPersistRoot,
      ],
      { cwd: REPO_ROOT, stdio: "inherit" },
    );
    // globalSetup の無い実行で dev store を開く時は、古い印が後の migration を隠さんよう残さない。
    if (process.env.WRANGLER_PERSIST_DIR) writeFileSync(readyFile, hash);
  }
  const proxy = await getPlatformProxy<LocalEnv>({
    configPath: WRANGLER_CONFIG,
    persist: { path: path.join(resolvedPersistRoot, "v3") },
    remoteBindings: false,
  });
  return { db: createDb(proxy.env.DB), d1: proxy.env.DB, dispose: () => proxy.dispose() };
};
