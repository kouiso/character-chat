// ストーリー編集から会話を始める導線が storyId を URL へ載せることを、実ブラウザで確かめる（#371）。
// 事前に v2 をローカルで起動し、キャラを1件入れておく（test/README.md）。
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL("../../../", import.meta.url)).replace(/\/$/, "");
const { chromium } = createRequire(`${repo}/package.json`)("playwright");

const base = process.env.V2_URL ?? "http://127.0.0.1:3111";
const httpCredentials = {
  username: process.env.V2_USER ?? "e2e",
  password: process.env.V2_PASS ?? "e2e-local-pass",
};

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
try {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    httpCredentials,
  });
  const page = await context.newPage();
  await page.goto(`${base}/stories`);
  // SSR の見た目だけではクリックの受け口が無い。導線自体を見る試験なので、
  // client entry が読み込まれるまで待ってから操作する。
  await page.waitForLoadState("networkidle");
  await page
    .getByRole("button", { name: /ストーリーをつくる/ })
    .first()
    .click();
  await page.locator('[role="radio"]').first().click();
  const title = `導線試験 ${Date.now()}`;
  await page.locator("#story-title").fill(title);
  await page.getByRole("button", { name: "つくる", exact: true }).click();
  await page.waitForURL(/\/stories\/[^/]+$/, { timeout: 10_000 });
  const storyId = new URL(page.url()).pathname.split("/").at(-1);
  assert.ok(storyId, "story id が URL にある");

  await page.getByRole("button", { name: "このストーリーで話す" }).click();
  await page.waitForURL(/\/chat\/[^/]+/, { timeout: 10_000 });
  const chatUrl = new URL(page.url());
  assert.equal(chatUrl.searchParams.get("storyId"), storyId);
  assert.ok((chatUrl.searchParams.get("newChat") ?? "").length >= 1, "newChat が付く");
  await context.close();
  console.log("story-chat link OK");
} finally {
  await browser.close();
}
