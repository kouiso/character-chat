// 使い方: node sheet.mjs <板の切り出し dir(<board>/<板>)> <実画面の dir> <出力.jpg> [状態番号,カンマ区切り]
// 実画面は <NN>.png（板の状態番号。変更前は <NN>-before.png）。左から 板・変更前(あれば)・変更後 を並べる。
import { createRequire } from "node:module"; import fs from "node:fs"; import path from "node:path";
let pw; try { pw = createRequire("/opt/env-runner/")("playwright"); } catch { pw = createRequire(process.cwd() + "/")("playwright"); }
const [bd, sd, out, pick] = process.argv.slice(2);
const st = JSON.parse(fs.readFileSync(path.join(bd, "states.json"), "utf8")); const only = pick?.split(",").map(Number);
const uri = (f) => `data:image/png;base64,${fs.readFileSync(f).toString("base64")}`;
const cell = (f, l) => fs.existsSync(f) ? `<figure><figcaption>${l}</figcaption><img src="${uri(f)}"></figure>` : "";
const esc = (s) => s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);
const rows = st.map((s, i) => { const n = i + 1; if (!s.file || (only && !only.includes(n))) return ""; const k = String(n).padStart(2, "0"); const a = path.join(sd, k + ".png"); return `<section><h2>${n}. ${esc(s.name)}${fs.existsSync(a) ? "" : "（実画面なし）"}</h2><div>${cell(path.join(bd, s.file), "板")}${cell(path.join(sd, k + "-before.png"), "変更前")}${cell(a, "変更後")}</div></section>`; }).join("");
const b = await pw.chromium.launch(); const p = await b.newPage({ viewport: { width: 1900, height: 900 }, deviceScaleFactor: 1 });
await p.setContent(`<style>body{margin:16px;font-family:sans-serif;display:flex;flex-wrap:wrap;gap:20px;background:#fff}section{border:1px solid #bbb;padding:8px}h2{font-size:15px;margin:0 0 6px}div{display:flex;gap:8px;align-items:flex-start}figure{margin:0}img{width:273px;display:block}figcaption{font-size:12px}</style>${rows}`, { waitUntil: "load" });
await p.screenshot({ path: out, fullPage: true, type: "jpeg", quality: 82 }); await b.close(); console.log(out, fs.statSync(out).size);
