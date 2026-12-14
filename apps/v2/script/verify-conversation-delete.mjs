// #171/#189: 会話削除の実機確かめ。固定モデルと手元の workerd（D1/DO）を使い、
// メニュー → 確認 → 削除 → 一覧退避 → 旧会話 id の送信拒否までを Playwright で通す。
// 結果は stdout の JSON、画面証拠は .work/rit171/browser。
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { readdirSync } from "node:fs";
import { createConnection } from "node:net";
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { chromium } from "playwright";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const varsFile = new URL("../.dev.vars", import.meta.url);
const outputDir = path.resolve(root, ".work/rit171/browser");
const PORT = Number(process.env.V2_DELETE_PORT ?? 3126);
const base = `http://127.0.0.1:${PORT}`;
const characterId = process.env.V2_VERIFY_CHARACTER_ID ?? "runtime-probe";
const chatPath = `/chat/${characterId}`;
const UI_WAIT_MS = 30_000;
const FIXED_REPLY = "<response><dialogue>削除の確かめの返事です。</dialogue></response>";
const INPUT_SELECTOR = 'textarea[aria-label="メッセージ"]';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const api = (pathname, init = {}) => fetch(`${base}${pathname}`, init);
const historyOf = (conversationId) =>
  api(`/api/chat/${characterId}/history?conversationId=${encodeURIComponent(conversationId)}`);

const originalVars = await readFile(varsFile).catch(() => null);
let server = null;
let serverOutput = "";

const killServer = async () => {
  if (!server?.pid) return;
  try {
    process.kill(process.platform === "win32" ? server.pid : -server.pid, "SIGTERM");
  } catch {}
  for (let wait = 0; wait < 100; wait += 1) {
    if (server.exitCode !== null) break;
    await sleep(100);
  }
  server = null;
};

const waitReady = async () => {
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    if (server?.exitCode !== null && server) {
      throw new Error(`runtime server exited:\n${serverOutput.slice(-4000)}`);
    }
    try {
      const response = await api("/api/health", { signal: AbortSignal.timeout(1000) });
      if (response.ok && (await response.json()).mockModel === true) return;
    } catch {}
    await sleep(200);
  }
  throw new Error(`runtime server readiness timed out:\n${serverOutput.slice(-4000)}`);
};

const assertPortFree = () =>
  new Promise((resolve, reject) => {
    const socket = createConnection({ host: "127.0.0.1", port: PORT });
    socket.once("connect", () => {
      socket.destroy();
      reject(new Error(`127.0.0.1:${PORT} は既に使われています。先に止めてください`));
    });
    socket.once("error", () => resolve());
  });

const boot = async () => {
  await writeFile(
    varsFile,
    `APP_ENV=test\nV2_FAKE_MODEL=1\nV2_TEST_FAULT=none\nV2_FAKE_RESPONSE=${JSON.stringify(FIXED_REPLY)}\n`,
    { mode: 0o600 },
  );
  await assertPortFree();
  serverOutput = "";
  server = spawn(
    "pnpm",
    [
      "--filter",
      "@v2/app",
      "exec",
      "vite",
      "dev",
      "--host",
      "127.0.0.1",
      "--port",
      String(PORT),
      "--strictPort",
    ],
    { cwd: root, detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe"] },
  );
  server.stdout.on("data", (chunk) => {
    serverOutput = (serverOutput + chunk).slice(-20_000);
  });
  server.stderr.on("data", (chunk) => {
    serverOutput = (serverOutput + chunk).slice(-20_000);
  });
  await waitReady();
};

const freshChat = async (page) => {
  await page.goto(`${base}${chatPath}`);
  await page.evaluate(() => localStorage.clear());
  await page.goto(`${base}${chatPath}`);
  await page.getByRole("textbox", { name: "メッセージ" }).waitFor({ timeout: UI_WAIT_MS });
};

const sendText = async (page, text) => {
  const input = page.getByRole("textbox", { name: "メッセージ" });
  let lastError = null;
  for (let attempt = 0; attempt < 12; attempt += 1) {
    // SSR 木へ先に値が残ると、fill が入力イベントを出さず React の状態だけ空のままになる。
    // 実キーで入れ、送信ボタンが効くまで確かめる（verify-turn-exit と同じ待ち方）。
    await input.fill("");
    await input.pressSequentially(text);
    try {
      await page.waitForFunction(
        ([selector, expected]) => {
          const el = document.querySelector(selector);
          const button = document.querySelector('button[aria-label="送信"]');
          return el !== null && el.value === expected && button !== null && !button.disabled;
        },
        [INPUT_SELECTOR, text],
        { timeout: 3000 },
      );
      lastError = null;
      break;
    } catch (error) {
      lastError = error;
      await sleep(300);
    }
  }
  if (lastError) throw lastError;
  await page.getByRole("button", { name: "送信", exact: true }).click();
};

const captureSubmit = (page) => {
  const captured = page
    .waitForRequest(
      (request) =>
        request.method() === "POST" &&
        new URL(request.url()).pathname === `/api/chat/${characterId}`,
      { timeout: UI_WAIT_MS },
    )
    .then((request) => request.postDataJSON());
  captured.catch(() => {});
  return captured;
};

const roomStorageCounts = (conversationId) => {
  // workerd の実 storage を直接読む。DO の id ではなく __miniflare_do_name の名前で照合するので、
  // 他の会話の部屋と取り違えない。
  const dir = path.join(root, ".wrangler/state/v3/do/character-chat-ChatRoom");
  const roomName = `local:${conversationId}`;
  for (const fileName of readdirSync(dir)) {
    if (!fileName.endsWith(".sqlite")) continue;
    const db = new DatabaseSync(path.join(dir, fileName), { readOnly: true });
    try {
      let row;
      try {
        row = db.prepare("SELECT name FROM __miniflare_do_name WHERE id = 1").get();
      } catch {
        // 古い workerd のファイルには名前表が無いことがある。対象の部屋ではないので読み飛ばす。
        continue;
      }
      if (row?.name !== roomName) continue;
      const count = (table) => db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
      return {
        jobs: count("jobs"),
        events: count("events"),
        withdrawn: count("withdrawn"),
        deletion: count("deletion"),
      };
    } finally {
      db.close();
    }
  }
  throw new Error(`workerd の部屋 storage が見つかりません: ${roomName}`);
};

const waitStoredTurn = async (conversationId) => {
  const deadline = Date.now() + UI_WAIT_MS;
  while (Date.now() < deadline) {
    const response = await historyOf(conversationId);
    if (response.ok) {
      const body = await response.json();
      if ((body.history ?? []).length >= 2) return body;
    }
    await sleep(200);
  }
  throw new Error("返事の保存が終わりませんでした");
};

let browser;
const result = { screenshots: [], checks: [] };
try {
  execFileSync(
    "pnpm",
    [
      "--filter",
      "@v2/app",
      "exec",
      "wrangler",
      "d1",
      "migrations",
      "apply",
      "adult-ai-db",
      "--local",
      "--persist-to",
      "../../.wrangler/state",
      "--config",
      "../../packages/cf/wrangler.local.jsonc",
    ],
    { cwd: root, encoding: "utf8", maxBuffer: 32 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] },
  );
  execFileSync("pnpm", ["--filter", "@v2/app", "seed:local"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
  await mkdir(outputDir, { recursive: true });
  await boot();

  browser = await chromium.launch({ headless: true });
  const page = await (
    await browser.newContext({ viewport: { width: 390, height: 844 } })
  ).newPage();
  page.setDefaultTimeout(UI_WAIT_MS);
  await freshChat(page);
  const sent = `削除の確かめ ${randomBytes(3).toString("hex")}`;
  const captured = captureSubmit(page);
  await sendText(page, sent);
  const { conversationId, requestId } = await captured;
  const beforeDelete = await waitStoredTurn(conversationId);
  assert.ok((beforeDelete.history ?? []).length >= 2, "削除前の履歴が保存される");

  await page.getByRole("button", { name: "メニュー" }).click();
  await page.getByRole("button", { name: "会話を削除" }).waitFor();
  const menuShot = path.join(outputDir, "conversation-delete-menu.png");
  await page.screenshot({ path: menuShot, fullPage: true });
  result.screenshots.push(menuShot);

  await page.getByRole("button", { name: "会話を削除" }).click();
  await page.getByText("この会話を削除しますか？").waitFor();
  const confirmShot = path.join(outputDir, "conversation-delete-confirm.png");
  await page.screenshot({ path: confirmShot, fullPage: true });
  result.screenshots.push(confirmShot);

  const deleteResponse = page.waitForResponse(
    (response) =>
      response.request().method() === "DELETE" &&
      new URL(response.url()).pathname === `/api/chat/${characterId}/conversation`,
    { timeout: UI_WAIT_MS },
  );
  await page.getByRole("button", { name: "削除する" }).click();
  assert.equal((await deleteResponse).status(), 200, "DELETE /conversation は成功");
  await page.waitForURL(`${base}/`, { timeout: UI_WAIT_MS });
  const homeShot = path.join(outputDir, "conversation-delete-home.png");
  await page.screenshot({ path: homeShot, fullPage: true });
  result.screenshots.push(homeShot);

  const deletedHistoryResponse = await historyOf(conversationId);
  assert.equal(deletedHistoryResponse.status, 200, "履歴の読み出し自体は空で返る");
  assert.equal(
    (await deletedHistoryResponse.json()).history?.length,
    0,
    "削除後の発言は読み出しから消える",
  );
  const lateSubmit = await api(`/api/chat/${characterId}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ conversationId, requestId, text: sent }),
  });
  assert.equal(lateSubmit.status, 404, "削除後の旧受付は使えない");
  assert.equal((await lateSubmit.json()).code, "deleted", "旧受付は deleted として拒否される");
  const roomCounts = roomStorageCounts(conversationId);
  assert.deepEqual(
    { jobs: roomCounts.jobs, events: roomCounts.events, withdrawn: roomCounts.withdrawn },
    { jobs: 0, events: 0, withdrawn: 0 },
    "workerd の部屋に受付・出来事・取り下げ印が残らない",
  );
  assert.equal(roomCounts.deletion, 1, "遅れた送信を止める墓標だけ残る");
  result.checks.push(
    "発言の読み出し 0 件",
    "旧受付 deleted",
    "一覧へ退避",
    "workerd の部屋 storage 0 件",
  );
  console.log(JSON.stringify({ ok: true, ...result }, null, 2));
} finally {
  await browser?.close().catch(() => {});
  await killServer();
  if (originalVars === null) {
    // 元々無い環境では検証用の一時ファイルを残さない。
    await import("node:fs/promises").then(({ rm }) => rm(varsFile, { force: true }));
  } else {
    await writeFile(varsFile, originalVars, { mode: 0o600 });
  }
}
