// 使い方: APP=<apps/v2> node videos.mjs <出力dir> <コマの dir>。差し替えなし（route も故障注入も使わない）。
// 押した場所が分かるよう、録画にだけ丸印を足す。
import fs from "node:fs";
import { NEW_OWN, box, btn, click, launch, openChat, ownMenu, see, seed, settle } from "./lib.mjs";
const [out, frames] = process.argv.slice(2);
const dot = () => {
// 画面が静止すると録画のコマが古いまま残ることがあるので、見えない 1px を動かして描き直させる。
setInterval(() => {
  let t = document.getElementById("rec-tick");
  if (!t) { t = document.createElement("div"); t.id = "rec-tick"; t.style.cssText = "position:fixed;left:0;top:0;width:1px;height:1px;background:#000;z-index:2147483647;pointer-events:none"; document.body?.appendChild(t); }
  t.style.opacity = t.style.opacity === "0.01" ? "0.02" : "0.01";
}, 100);
addEventListener("pointerdown", (e) => {
  const d = document.createElement("div");
  d.style.cssText = `position:fixed;left:${e.clientX - 18}px;top:${e.clientY - 18}px;width:36px;height:36px;border-radius:50%;border:3px solid white;background:rgba(255,255,255,.35);z-index:2147483647;pointer-events:none`;
  document.documentElement.appendChild(d); setTimeout(() => d.remove(), 700);
}, true);
};
const browser = await launch();
const pause = (p, ms = 1400) => p.waitForTimeout(ms);
const showMarker = async (p, text) => {
  await p.mouse.move(195, 420);
  const y = await p.getByText(text).first().evaluate((e) => e.getBoundingClientRect().top);
  if (y < 340) { await p.mouse.wheel(0, -20); await p.waitForTimeout(500); await p.mouse.wheel(0, y - 340); }
  await p.waitForTimeout(1800);
};
const record = async (name, flags, steps, prepare) => {
  const cid = seed(`v-${name}`, ...flags);
  { const { ctx, page } = await openChat(browser, cid); await prepare?.(page); await ctx.close(); }  // 録画の前に 1 回開いて温める。
  const started = Date.now();
  const { ctx, page } = await openChat(browser, cid, { video: `${out}/raw`, init: dot });
  const skip = (Date.now() - started) / 1000 - 0.8;
  let n = 0;
  const frame = (label) => page.screenshot({ path: `${frames}/${name}-${++n}-${label}.png` });
  await see(page, /ペンを置き|おかえり/); await pause(page, 2500);
  await steps(page, frame);
  await pause(page, 2000);
  const video = page.video();
  await ctx.close();
  await video.saveAs(`${out}/${name}.webm`);
  fs.writeFileSync(`${out}/${name}.skip`, String((Math.max(0, skip) + 2.8).toFixed(2)));
  console.log("ok", name, skip.toFixed(1));
};
await record("rewrite", [], async (p, frame) => {
  await frame("前");
  await ownMenu(p); await pause(p); await click(p, "書き直す"); await pause(p);
  await box(p).fill(""); await box(p).pressSequentially(NEW_OWN, { delay: 40 }); await pause(p);
  await click(p, "書き直す"); await see(p, "返事を再生成します。よろしいですか？"); await pause(p, 1800); await frame("確認シート");
  await click(p, "このまま再生成"); await see(p, /顔、疲れてる/); await settle(p, 2000); await frame("作り直し後");
});
await record("flow", [], async (p, frame) => {
  await ownMenu(p); await click(p, "書き直す"); await box(p).fill(NEW_OWN); await pause(p);
  await click(p, "書き直す"); await pause(p); await click(p, /流れを分けて再生成/);
  await see(p, "ここから別の流れ"); await see(p, /顔、疲れてる/); await settle(p, 2000); await showMarker(p, "ここから別の流れ"); await frame("別の流れ");
  await click(p, "元の流れへ"); await see(p, "ここから元の流れ"); await settle(p, 2000); await frame("元の流れ");
  await click(p, "別の流れへ"); await see(p, "ここから別の流れ"); await settle(p, 2000); await showMarker(p, "ここから別の流れ"); await frame("もう一度別の流れ");
});
await record("rewind", ["earlier"], async (p, frame) => {
  await frame("戻る前");
  await ownMenu(p); await pause(p, 2000); await frame("メニュー");
  await click(p, "ここから戻る"); await see(p, "ここから先を戻しました"); await settle(p, 2000); await frame("戻った後");
});
// 先に録画の外で戻しておき、開き直した画面から「ここから続ける」を押す。
await record("continue", ["earlier"], async (p, frame) => {
  await see(p, "ここから先を戻しました"); await frame("開き直した直後");
  await click(p, "ここから続ける"); await btn(p, "次の返事").waitFor(); await settle(p, 2000); await frame("続けた後");
}, async (p) => { await ownMenu(p); await click(p, "ここから戻る"); await see(p, "ここから先を戻しました"); await settle(p); });
await browser.close();
