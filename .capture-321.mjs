// #321 板の状態を 390×844 で撮る。vite dev（.dev.vars で V2_FAKE_MODEL=1・APP_ENV=test）を起こして
// 各状態を localStorage・ルート interception で再現する。
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";

const OUT = "/Users/devin/agent-runs/321-shots";
const BASE = "http://localhost:3100";
const OWNER = "local";
const shots = [];

const devVarsPath = "/Users/devin/repos/character-chat/apps/v2/.dev.vars";
const backup = fs.readFileSync(devVarsPath, "utf8");
if (!backup.includes("V2_FAKE_MODEL")) {
  fs.writeFileSync(devVarsPath, backup + "\nV2_FAKE_MODEL=1\n");
}
if (!/APP_ENV/.test(backup)) {
  fs.writeFileSync(devVarsPath, fs.readFileSync(devVarsPath, "utf8") + "\nAPP_ENV=test\n");
}

const server = spawn("npx", ["vite", "dev", "--port", "3100"], {
  cwd: "/Users/devin/repos/character-chat/apps/v2",
  stdio: "ignore",
});

const waitServer = async () => {
  for (let i = 0; i < 120; i++) {
    try {
      const res = await fetch(BASE, { redirect: "manual" });
      if (res.status > 0) return true;
    } catch {}
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error("server not up");
};

const run = async () => {
  await waitServer();
  const browser = await chromium.launch();
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    httpCredentials: { username: "local", password: "local-pass" },
    deviceScaleFactor: 2,
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(12000);
  const shoot = async (name) => {
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${OUT}/${name}.png` });
    shots.push(name);
    console.log("shot", name);
  };
  const seed = (obj) =>
    page.addInitScript((entries) => {
      for (const [k, v] of Object.entries(entries)) localStorage.setItem(k, v);
    }, obj);

  // --- CreateCharacter entry ---
  await page.goto(`${BASE}/characters/create`, { waitUntil: "networkidle" });
  await shoot("cc-01-entry-empty");
  await page.fill("textarea", "カフェで働いてる、花が好きな子。").catch(async () => {
    await page.locator("input[type=text], textarea").first().fill("カフェで働いてる、花が好きな子。");
  });
  await shoot("cc-02-entry-keywords");

  // entry chip: editor draft
  await page.evaluate(() => {
    const draft = {
      schemaVersion: 1,
      expectedRevision: 0,
      content: { name: "ミナト" },
      tagsText: "",
    };
    localStorage.setItem(`v2-character-draft:${encodeURIComponent("local")}`, JSON.stringify(draft));
  });
  await page.reload({ waitUntil: "networkidle" });
  await shoot("cc-03-entry-chip");
  await page.evaluate(() => localStorage.clear());
  // interview chip
  await page.evaluate(() => {
    localStorage.setItem(
      `v2-create-interview:${encodeURIComponent("local")}`,
      JSON.stringify({
        firstAnswer: "明るい子",
        committed: true,
        question: { question: "q", choices: ["a", "b"], index: 2, total: 2 },
      }),
    );
  });
  await page.reload({ waitUntil: "networkidle" });
  await shoot("cc-04-entry-interview-chip");
  await page.evaluate(() => localStorage.clear());

  // --- interview ---
  await page.goto(`${BASE}/characters/interview`, { waitUntil: "networkidle" });
  await shoot("in-01-first");
  await page.locator("textarea").fill("カフェで働いてる、花が好きな子。");
  await shoot("in-02-first-answered");
  // loading: intercept hanging
  await page.route("**/api/characters/interview", () => new Promise(() => {}));
  await page.getByRole("button", { name: /つぎへ/ }).click();
  await shoot("in-03-loading");
  await page.waitForTimeout(8300);
  await shoot("in-04-loading-slow");
  await page.unroute("**/api/characters/interview");
  await page.getByRole("button", { name: "止める" }).click({ force: true, timeout: 5000 }).catch(() => {});
  // second: real fake api
  await page.getByRole("button", { name: /つぎへ/ }).click();
  await page.waitForSelector("text=質問はこれで最後です", { timeout: 15000 });
  await shoot("in-05-second");
  // failed
  await page.evaluate(() => localStorage.clear());
  await page.route("**/api/characters/interview", (r) =>
    r.fulfill({ status: 502, body: "{}", contentType: "application/json" }),
  );
  await page.goto(`${BASE}/characters/interview`, { waitUntil: "networkidle" });
  await page.locator("textarea").fill("明るい子");
  await page.getByRole("button", { name: /つぎへ/ }).click();
  await page.waitForSelector("text=次の質問を用意できませんでした", { timeout: 10000 });
  await shoot("in-06-failed");
  await page.unroute("**/api/characters/interview");

  // --- story ---
  const storyText = "火曜の夜、閉店まぎわのカフェ。さくらはカウンターの花を替えながら、最後の客を待っている。毎週同じ席に座る人が、今夜は傘を忘れていった。";
  await page.goto(`${BASE}/characters/story`, { waitUntil: "networkidle" });
  await shoot("st-01-input");
  await page.getByRole("button", { name: /つくる/ }).click();
  await shoot("st-02-empty-error");
  await page.locator("textarea").fill(storyText);
  await shoot("st-03-filled");
  // over limit
  await page.locator("textarea").fill("あ".repeat(1026));
  await shoot("st-04-over-limit");
  await page.locator("textarea").fill(storyText);
  // reading
  await page.route("**/api/characters/draft", () => new Promise(() => {}));
  await page.getByRole("button", { name: /つくる/ }).click();
  await shoot("st-05-reading");
  await page.waitForTimeout(8300);
  await shoot("st-06-reading-slow");
  await page.unroute("**/api/characters/draft");
  await page.getByRole("button", { name: "止める" }).click({ force: true, timeout: 5000 }).catch(() => {});
  // confirm: intercept with prologue
  await page.route("**/api/characters/draft", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        draft: {
          name: "さくら",
          bio: "カフェで働く、花が好きな子。",
          personality: "穏やかで聞き上手。",
          speechStyle: "やわらかい敬語。",
          greeting: "いらっしゃいませ。",
          prologue: "閉店まぎわのカフェで",
        },
      }),
    }),
  );
  await page.getByRole("button", { name: /つくる/ }).click();
  await page.waitForSelector("text=読み取りました", { timeout: 10000 });
  await shoot("st-07-confirm");
  await page.unroute("**/api/characters/draft");
  // failed
  await page.route("**/api/characters/draft", (r) =>
    r.fulfill({ status: 502, body: "{}", contentType: "application/json" }),
  );
  await page.goto(`${BASE}/characters/story`, { waitUntil: "networkidle" });
  await page.evaluate((t) => {
    document.querySelector("textarea").value = t;
    document.querySelector("textarea").dispatchEvent(new Event("input", { bubbles: true }));
  }, storyText);
  await page.locator("textarea").fill(storyText);
  await page.getByRole("button", { name: /つくる/ }).click();
  await page.waitForSelector("text=物語を読み取れませんでした", { timeout: 10000 });
  await shoot("st-08-failed");
  await page.unroute("**/api/characters/draft");

  // --- wizard ---
  await page.goto(`${BASE}/characters/wizard`, { waitUntil: "networkidle" });
  await shoot("wz-01-stage1");
  await page.getByRole("button", { name: "甘々" }).click();
  await page.getByRole("button", { name: "お店の人" }).click();
  await page.getByRole("button", { name: "明るい" }).click();
  await shoot("wz-02-stage1-picked");
  await page.getByRole("button", { name: /つぎへ/ }).click();
  await shoot("wz-03-stage2");
  await page.getByRole("button", { name: "カフェで隣に座った" }).click();
  await page.locator("textarea").last().fill("仕事中はていねい。店を閉めると、少しくだけた話し方になる。");
  await shoot("wz-04-stage2-filled");
  // over-limit detail
  await page.locator("textarea").last().fill("あ".repeat(1015));
  await shoot("wz-05-detail-over");
  await page.locator("textarea").last().fill("仕事中はていねい。");
  // menu + delete confirm
  await page.getByRole("button", { name: /…|メニュー/ }).first().click().catch(() => {});
  await page.waitForTimeout(400);
  await shoot("wz-06-menu");
  const del = page.getByText("つくりかけを削除", { exact: true });
  if (await del.count()) {
    await del.first().click();
    await page.waitForTimeout(400);
    await shoot("wz-07-delete-confirm");
    await page.getByRole("button", { name: "やめる" }).click().catch(() => {});
  }

  // --- /create root ---
  await page.goto(`${BASE}/create`, { waitUntil: "networkidle" });
  await shoot("cr-01-root");

  await browser.close();
  console.log("DONE", shots.length);
};

run()
  .catch((e) => {
    console.error("FAIL", e.message);
    process.exitCode = 1;
  })
  .finally(() => {
    server.kill();
    fs.writeFileSync(devVarsPath, backup);
  });
