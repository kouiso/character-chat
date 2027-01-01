import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../../script/apply-d1-migration.sh", import.meta.url));
const taskfile = readFileSync(new URL("../../Taskfile.yml", import.meta.url), "utf8");

const bookmark = "exec wrangler d1 time-travel info test-db";
const apply = "exec wrangler d1 migrations apply test-db --remote";
const list = "exec wrangler d1 migrations list test-db --remote";

// 本物の wrangler は本番へ届くので、PATH の先頭の偽の pnpm で受ける
const fakePnpm = `#!/usr/bin/env bash
echo "$*" >> "$FAKE_LOG"
case "$*" in
  *"time-travel info"*)
    exit "\${FAKE_BOOKMARK_STATUS:-0}" ;;
  *"migrations apply"*)
    if read -r answer; then echo "answer=$answer" >> "$FAKE_LOG"; fi
    exit "\${FAKE_APPLY_STATUS:-0}" ;;
  *"migrations list"*)
    echo "\${FAKE_LIST_OUTPUT:-No migrations to apply!}"
    exit "\${FAKE_LIST_STATUS:-0}" ;;
  *)
    exit 99 ;;
esac
`;

function run(env = {}, input = "") {
  const dir = mkdtempSync(join(tmpdir(), "apply-d1-migration-"));
  try {
    const log = join(dir, "log");
    writeFileSync(join(dir, "pnpm"), fakePnpm);
    chmodSync(join(dir, "pnpm"), 0o755);
    writeFileSync(log, "");
    const result = spawnSync("bash", [script, "test-db"], {
      encoding: "utf8",
      input,
      env: { PATH: `${dir}:/usr/bin:/bin`, FAKE_LOG: log, ...env },
    });
    return { ...result, calls: readFileSync(log, "utf8").split("\n").filter(Boolean) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("目印・適用・一覧の順に呼び、全部通れば 0 で終わる", () => {
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.calls, [bookmark, apply, list]);
});

test("確認の問いへの答えは適用へそのまま届く", () => {
  const result = run({}, "y\n");
  assert.deepEqual(result.calls, [bookmark, apply, "answer=y", list]);
});

test("目印が取れない時は適用しない", () => {
  const result = run({ FAKE_BOOKMARK_STATUS: "1" });
  assert.notEqual(result.status, 0);
  assert.deepEqual(result.calls, [bookmark]);
});

test("適用が失敗した時はそこで止まる", () => {
  const result = run({ FAKE_APPLY_STATUS: "1" });
  assert.notEqual(result.status, 0);
  assert.deepEqual(result.calls, [bookmark, apply]);
});

test("n と答えて未適用が残る時は失敗で終わる", () => {
  const result = run({ FAKE_LIST_OUTPUT: "Migrations to be applied: 0001_test.sql" }, "n\n");
  assert.notEqual(result.status, 0);
  assert.match(result.stdout, /0001_test\.sql/);
  assert.match(result.stderr, /未適用の migration が残っています/);
});

test("一覧が取れない時は失敗で終わる", () => {
  const result = run({ FAKE_LIST_STATUS: "1" });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /確認できませんでした/);
});

// status:・if・ignore_error などを足されると失敗しても配信へ進むので、タスクの全行を突き合わせる
function taskLines(name) {
  const lines = taskfile.split("\n").filter((line) => !/^\s*(#.*)?$/.test(line));
  const start = lines.indexOf(`  ${name}:`);
  assert.notEqual(start, -1, `${name} が Taskfile.yml に無い`);
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => !line.startsWith("    "));
  return rest.slice(0, end < 0 ? rest.length : end).filter((line) => !/^ {4}desc: /.test(line));
}

test("deploy:migrations はスクリプトを呼ぶ 1 行だけ", () => {
  assert.deepEqual(taskLines("deploy:migrations"), [
    "    cmds:",
    "      - bash script/apply-d1-migration.sh {{.D1_DB_NAME}}",
  ]);
});

test("deploy は build と配信より前に deploy:migrations を呼ぶ", () => {
  const lines = taskLines("deploy");
  assert.deepEqual(lines.slice(0, 3), [
    "    cmds:",
    "      - task: deploy:migrations",
    "      - pnpm build",
  ]);
  assert.match(lines[3], /^ {6}- pnpm exec wrangler pages deploy dist [^|;&]*$/);
  assert.equal(lines.length, 4);
});
