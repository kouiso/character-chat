// 使い方: node board-states.mjs <doc/design/v2/board の絶対パス> <出力先> [板名...]
// 板を帯（高さ40・地#05070D）で切り、状態ごとの PNG と文字（<板>/<NN>.png, <板>/states.json）を出す。
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
const require = createRequire("/opt/node22/lib/node_modules/");
let pw; try { pw = require("playwright"); } catch { pw = createRequire(process.cwd() + "/")("playwright"); }
const [src, out, ...names] = process.argv.slice(2);
const boards = names.length ? names : fs.readdirSync(src).filter((f) => f.endsWith(".dc.html")).map((f) => f.slice(0, -8));
const browser = await pw.chromium.launch();
const run = async (b) => {
  const page = await browser.newPage({ viewport: { width: 430, height: 900 }, deviceScaleFactor: 2 });
  await page.goto("file://" + path.join(src, b + ".dc.html"), { waitUntil: "load" });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(300);
  const states = await page.evaluate(() => {
    const all = [...document.querySelectorAll("body *")];
    const bands = all.filter((e) => { const c = getComputedStyle(e), r = e.getBoundingClientRect(); return c.backgroundColor === "rgb(5, 7, 13)" && Math.round(r.height) === 40 && r.width > 300; });
    const end = document.documentElement.scrollHeight;
    const top = (e) => e.getBoundingClientRect().top + scrollY;
    const box = (y1, y2) => { let l = 1e9, r = 0; for (const e of all) { const q = e.getBoundingClientRect(); const t = q.top + scrollY; if (t >= y1 - 1 && t < y2 && q.width >= 300) { l = Math.min(l, q.left); r = Math.max(r, q.right); } } return [Math.max(0, l), r]; };
    const text = (y1, y2) => { const o = []; const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); while (w.nextNode()) { const n = w.currentNode; const p = n.parentElement; if (!n.data.trim() || !p || ["STYLE", "SCRIPT"].includes(p.tagName)) continue; const g = document.createRange(); g.selectNodeContents(n); const t = g.getBoundingClientRect(); if (t.height && t.top + scrollY >= y1 && t.top + scrollY < y2) o.push(n.data.trim()); } return o; };
    if (!bands.length) return [{ name: "1画面", y: 0, h: end, x: 0, w: 390, text: text(0, end) }];
    return bands.map((e, i) => { const y = top(e) + 40; const y2 = i + 1 < bands.length ? top(bands[i + 1]) : end; const [l] = box(y, y2); return { name: e.textContent.trim(), y, h: y2 - y, x: Math.min(l, 40), w: Math.round(e.getBoundingClientRect().width), text: text(y, y2) }; });
  });
  const dir = path.join(out, b); fs.mkdirSync(dir, { recursive: true });
  for (const [i, s] of states.entries()) { if (s.h <= 0) { s.file = null; continue; } s.file = String(i + 1).padStart(2, "0") + ".png"; await page.screenshot({ path: path.join(dir, s.file), fullPage: true, clip: { x: s.x, y: s.y, width: s.w, height: s.h } }); }
  fs.writeFileSync(path.join(dir, "states.json"), JSON.stringify(states, null, 1));
  await page.close(); return `${b} ${states.length} h=${[...new Set(states.map((s) => s.h))].slice(0, 6)}`;
};
const q = [...boards]; await Promise.all([0, 1, 2].map(async () => { while (q.length) console.log(await run(q.shift())); }));
await browser.close();
