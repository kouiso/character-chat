import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import path from "node:path";
const pw = createRequire("/opt/node22/lib/node_modules/")("playwright");
export const BASE = process.env.BASE ?? "http://127.0.0.1:3157";
export const APP = process.env.APP;
export const TOOL = path.dirname(new URL(import.meta.url).pathname);
const RUN = Date.now().toString(36);
export const seed = (name, ...flags) => {
  const cid = `demo-${name}-${RUN}`;
  execFileSync("node", [path.join(TOOL, "seed.mjs"), APP, cid, ...flags], { stdio: "pipe" });
  return cid;
};
export const launch = () => pw.chromium.launch();
export const openChat = async (browser, cid, { video, init } = {}) => {
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 }, deviceScaleFactor: video ? 1 : 2, locale: "ja-JP",
    permissions: ["clipboard-read", "clipboard-write"],
    ...(video ? { recordVideo: { dir: video, size: { width: 390, height: 844 } } } : {}),
  });
  if (init) await ctx.addInitScript(init);
  const page = await ctx.newPage();
  await page.goto(`${BASE}/chat/demo-rin?conversationId=${cid}`, { waitUntil: "load" });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => {});
  await page.waitForTimeout(1500);
  return { ctx, page };
};
export const btn = (page, name) => page.getByRole("button", { name, exact: typeof name === "string" }).filter({ visible: true }).last();
export const click = async (page, name) => { await btn(page, name).click(); await page.waitForTimeout(500); };
export const see = (page, text) => page.getByText(text).filter({ visible: true }).first().waitFor({ timeout: 30000 });
export const settle = async (page, ms = 1500) => { await page.waitForLoadState("networkidle").catch(() => {}); await page.waitForTimeout(ms); };
export const ownMenu = (page) => click(page, "自分の発言の操作（書き直す・ここから戻る）");
export const replyMenu = (page) => click(page, "もっと（この返事の操作）");
export const NEW_OWN = "ただいま。今日は少し疲れた。\nちょっとだけ、隣にいて。";
export const box = (page) => page.getByRole("textbox", { name: "発言を書き直す" });
