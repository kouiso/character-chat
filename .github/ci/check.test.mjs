import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";
const root = fileURLToPath(new URL("../../", import.meta.url));
const entry = join(root, ".github/ci/run.mjs");
function trace(profile, fail = "") {
  const dir = mkdtempSync(join(tmpdir(), "character-ci-contract-"));
  try {
    for (const name of ["pnpm", "node", "bash"]) {
      const path = join(dir, name);
      writeFileSync(
        path,
        `#!${process.execPath}\nconst fs=require('node:fs'); const cmd=[${JSON.stringify(name)},...process.argv.slice(2)]; fs.appendFileSync(process.env.TRACE,JSON.stringify(cmd)+'\\n'); if(cmd.slice(0,3).join(' ')===process.env.FAIL) process.exit(37);\n`,
      );
      chmodSync(path, 0o700);
    }
    const result = spawnSync(process.execPath, [entry, profile], {
      cwd: dir,
      env: {
        ...process.env,
        PATH: `${dir}:${process.env.PATH}`,
        TRACE: join(dir, "trace"),
        FAIL: fail,
      },
      encoding: "utf8",
    });
    const commands = (() => {
      try {
        return readFileSync(join(dir, "trace"), "utf8")
          .trim()
          .split("\n")
          .filter(Boolean)
          .map(JSON.parse);
      } catch {
        return [];
      }
    })();
    for (const command of commands) {
      const at = command.indexOf("--persist-to");
      if (at !== -1) {
        assert.ok(command[at + 1].includes("character-ci-d1-"));
        assert.throws(() => readFileSync(command[at + 1]));
        command[at + 1] = "<fresh-d1>";
      }
    }
    return { ...result, commands };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
test("fast preserves lint/typecheck and enforces cloud coverage", () => {
  const r = trace("fast");
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.commands, [
    ["node", "scripts/adult-terms-guard.mjs"],
    ["pnpm", "run", "lint"],
    ["pnpm", "run", "typecheck"],
    ["pnpm", "run", "test:coverage"],
    ["pnpm", "run", "v2:lint"],
    ["pnpm", "run", "v2:typecheck"],
    ["pnpm", "run", "v2:test"],
  ]);
});
test("pre-push chain reaches v2 lint typecheck and test after v1 fast checks", () => {
  const hook = readFileSync(join(root, ".lefthook.yml"), "utf8");
  const hookLines = hook.split("\n");
  const hookStart = hookLines.findIndex((line) => line === "    ci-fast:");
  const hookRun = hookLines.findIndex(
    (line, index) => index > hookStart && line === "      run: |",
  );
  assert.ok(hookStart >= 0);
  assert.ok(hookRun > hookStart);
  const hookCommands = [];
  for (let index = hookRun + 1; index < hookLines.length; index += 1) {
    const line = hookLines[index];
    if (line !== "" && !line.startsWith("        ")) break;
    hookCommands.push(line.trim());
  }
  assert.ok(hookCommands.includes("task ci:fast"));
  const task = readFileSync(join(root, "Taskfile.yml"), "utf8");
  assert.match(task, /ci:fast:[\s\S]*?node \.github\/ci\/run\.mjs fast/);
  const fast = trace("fast");
  const v1Test = fast.commands.findIndex((cmd) => cmd.join(" ") === "pnpm run test:coverage");
  const v2Lint = fast.commands.findIndex((cmd) => cmd.join(" ") === "pnpm run v2:lint");
  const v2Typecheck = fast.commands.findIndex((cmd) => cmd.join(" ") === "pnpm run v2:typecheck");
  const v2Test = fast.commands.findIndex((cmd) => cmd.join(" ") === "pnpm run v2:test");
  assert.ok(v1Test >= 0);
  assert.ok(v2Lint > v1Test);
  assert.ok(v2Typecheck > v2Lint);
  assert.ok(v2Test > v2Typecheck);
});

test("full retains every cloud check and builds once before browser boot", () => {
  const r = trace("full");
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.commands, [
    ["node", "scripts/adult-terms-guard.mjs"],
    ["pnpm", "run", "lint"],
    ["pnpm", "run", "typecheck"],
    ["pnpm", "run", "test:coverage"],
    ["pnpm", "run", "build"],
    ["pnpm", "run", "db:migrate:local", "--persist-to", "<fresh-d1>"],
    ["pnpm", "exec", "playwright", "install", "--with-deps", "chromium"],
    ["pnpm", "run", "test:e2e"],
    ["node", "scripts/boot-smoke.mjs"],
    ["pnpm", "verify:no-github-actions-deploy"],
    ["bash", "./.github/script/check-runner-hardcode.sh"],
  ]);
});
test("first failure propagates without later checks/build", () => {
  for (const fail of [
    "pnpm run lint",
    "pnpm run typecheck",
    "pnpm run test:coverage",
    "pnpm run v2:lint",
    "pnpm run v2:typecheck",
    "pnpm run v2:test",
  ]) {
    const r = trace("fast", fail);
    assert.equal(r.status, 37);
    assert.equal(r.commands.at(-1).slice(0, 3).join(" "), fail);
  }
  const migration = trace("full", "pnpm run db:migrate:local");
  assert.equal(migration.status, 37);
  assert.equal(migration.commands.at(-1).slice(0, 3).join(" "), "pnpm run db:migrate:local");
});
test("single cloud phases use exactly the shared commands", () => {
  for (const [profile, cmd] of Object.entries({
    "adult-terms": ["node", "scripts/adult-terms-guard.mjs"],
    lint: ["pnpm", "run", "lint"],
    test: ["pnpm", "run", "test:coverage"],
    build: ["pnpm", "run", "build"],
    migrations: ["pnpm", "run", "db:migrate:local", "--persist-to", "<fresh-d1>"],
    e2e: ["pnpm", "run", "test:e2e"],
    "boot-smoke": ["node", "scripts/boot-smoke.mjs"],
  })) {
    const r = trace(profile);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.commands, [cmd]);
  }
  assert.equal(trace("typo").status, 2);
});
test("cloud keeps matrix and uses only the current-run complete build artifact", () => {
  const w = readFileSync(join(root, ".github/workflows/ci.yml"), "utf8");
  assert.match(w, /check-type: \[lint, test, build\]/);
  for (const phase of ["lint", "test", "build", "migrations", "e2e", "boot-smoke"])
    assert.ok(w.includes(`node .github/ci/run.mjs ${phase}`));
  assert.match(w, /boot-smoke:\n[\s\S]*?needs: \[ci\]/);
  assert.equal(w.match(/name: ci-build-\$\{\{ github.sha \}\}/g)?.length, 2);
  assert.match(w, /path: dist/);
  assert.match(w, /if-no-files-found: error/);
  assert.match(w, /include-hidden-files: true/);
  assert.match(w, /retention-days: 1/);
  assert.match(w, /overwrite: true/);
  assert.ok(!w.includes("run: pnpm smoke"));
});
test("Task aliases share the same entry and local-only deploy safety remains", () => {
  const t = readFileSync(join(root, "Taskfile.yml"), "utf8");
  assert.ok(t.includes("node .github/ci/run.mjs full"));
  assert.ok(t.includes("node .github/ci/run.mjs fast"));
  const p = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  assert.match(p.scripts["db:migrate:local"], /--local$/);
  assert.ok(!p.scripts["db:migrate:local"].includes("--remote"));
});

test("full prepares Chromium before either browser check and stops on setup failure", () => {
  const ready = trace("full");
  assert.equal(ready.status, 0, ready.stderr);
  const setup = ready.commands.findIndex(
    (cmd) => cmd.join(" ") === "pnpm exec playwright install --with-deps chromium",
  );
  assert.ok(setup >= 0);
  assert.ok(setup < ready.commands.findIndex((cmd) => cmd.join(" ") === "pnpm run test:e2e"));
  assert.ok(
    setup < ready.commands.findIndex((cmd) => cmd.join(" ") === "node scripts/boot-smoke.mjs"),
  );
  const failed = trace("full", "pnpm exec playwright");
  assert.equal(failed.status, 37);
  assert.equal(
    failed.commands.at(-1).join(" "),
    "pnpm exec playwright install --with-deps chromium",
  );
});

test("d1 migration workflow keeps the GitHub token read-only", () => {
  const workflow = readFileSync(join(root, ".github/workflows/migrate-d1.yml"), "utf8");
  assert.match(workflow, /^permissions:\n  contents: read$/m);
});

test("d1 migration workflow records a restorable bookmark before apply", () => {
  const workflow = readFileSync(join(root, ".github/workflows/migrate-d1.yml"), "utf8");
  const bookmarkStep = workflow.indexOf("- name: Record D1 Time Travel bookmark");
  const applyStep = workflow.indexOf("- name: Apply D1 migrations (remote)");
  assert.ok(bookmarkStep >= 0);
  assert.ok(applyStep > bookmarkStep);
  const bookmarkBlock = workflow.slice(bookmarkStep, applyStep);
  const commandLine = bookmarkBlock
    .split("\n")
    .find((line) => line.trim().startsWith("pnpm exec wrangler d1 time-travel info"));
  assert.equal(commandLine?.trim(), "pnpm exec wrangler d1 time-travel info adult-ai-db");
  assert.doesNotMatch(bookmarkBlock, /continue-on-error:\s*true|\|\|\s*true/);
  assert.doesNotMatch(workflow, /continue-on-error:\s*true/);
  const applyBlock = workflow.slice(applyStep);
  assert.doesNotMatch(applyBlock, /^\s+if:\s*(always\(\)|failure\(\))/m);
});

test("d1 restore runbook exports current data before time travel restore", () => {
  const doc = readFileSync(join(root, "doc/backup-restore.md"), "utf8");
  const section = doc.indexOf("## D1 Time Travel での復旧");
  assert.ok(section >= 0);
  const body = doc.slice(section);
  const exportAt = body.indexOf("wrangler d1 export adult-ai-db --remote");
  const restoreAt = body.indexOf("wrangler d1 time-travel restore adult-ai-db --bookmark");
  assert.ok(exportAt >= 0);
  assert.ok(restoreAt > exportAt);
  assert.match(body, /bookmark/);
  assert.match(body, /消えた会話/);
  assert.match(body, /\.work\/backups\//);
  assert.doesNotMatch(body, /mkdir -p \.backups/);
  const gitignore = readFileSync(join(root, ".gitignore"), "utf8");
  assert.match(gitignore, /^\.work\/$/m);
});
