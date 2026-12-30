import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const taskfile = readFileSync(new URL("../../Taskfile.yml", import.meta.url), "utf8");
const block = taskfile.slice(taskfile.indexOf("\n  deploy:migrations:"));
// 最後のタスクの時は次の見出しが無いので、末尾まで
const next = block.slice(3).search(/\n  [a-z][\w:-]*:\n/);
const body = next < 0 ? block : block.slice(0, next + 3);

test("deploy:migrations は git の差分に頼らず毎回 apply する", () => {
  assert.match(body, /wrangler d1 migrations apply \{\{\.D1_DB_NAME\}\} --remote/);
  assert.doesNotMatch(body, /git log|NEW_MIGRATIONS/);
});
