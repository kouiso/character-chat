// 使い方: APP=<apps/v2> node shots.mjs <出力dir> [状態キー...]
import fs from "node:fs";
import { BASE, NEW_OWN, box, btn, click, launch, openChat, ownMenu, replyMenu, see, seed, settle } from "./lib.mjs";
const [out, ...only] = process.argv.slice(2);
const pending = (page, glob, match = () => true) => page.route(glob, (r) => (match(r.request()) ? new Promise(() => {}) : r.continue()));
const failPost = (page, glob, actions) => page.route(glob, (r) => {
  const q = r.request();
  if (q.method() !== "POST") return r.continue();
  if (actions && !actions.includes(q.postDataJSON().action)) return r.continue();
  return r.fulfill({ status: 500, contentType: "application/json", body: '{"message":"失敗"}' });
});
const isPost = (q) => q.method() === "POST";
const wav = (sec) => { const n = 8000 * sec, b = Buffer.alloc(44 + n * 2); b.write("RIFF", 0); b.writeUInt32LE(36 + n * 2, 4); b.write("WAVEfmt ", 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(8000, 24); b.writeUInt32LE(16000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(n * 2, 40); return b; };
const confirm = async (p) => { await ownMenu(p); await click(p, "書き直す"); await box(p).fill(NEW_OWN); await click(p, "書き直す"); await see(p, "返事を再生成します。よろしいですか？"); };
const fork = async (p) => { await confirm(p); await click(p, /流れを分けて再生成/); await see(p, "ここから別の流れ"); await see(p, /顔、疲れてる/); await settle(p, 2500); };
const edit = async (p) => { await ownMenu(p); await click(p, "書き直す"); };
const voice = async (p) => click(p, "この返事を声で聞く");
const S = {
  "more-01": { run: async (p) => replyMenu(p) },
  "more-01-image-after-reply": { flags: ["image"], run: async (p) => { await replyMenu(p); } },
  "image-regenerate": { flags: ["image"], run: async (p) => { await click(p, "再生成"); await see(p, /顔、疲れてる/); await see(p, "4/4"); await settle(p, 2500); } },
  "video-menu": { flags: ["video"], run: async (p) => { await replyMenu(p); } },
  "video-before": { flags: ["video"], run: async () => {} },
  "video-regenerate": { flags: ["video"], run: async (p) => { await click(p, "再生成"); await see(p, /顔、疲れてる/); await see(p, "4/4"); await settle(p, 2500); } },
  "image-before": { flags: ["image"], run: async () => {} },
  "image-regenerate-reply": { flags: ["image"], run: async (p) => { await click(p, "再生成"); await see(p, "4/4"); await settle(p, 2500); await p.mouse.move(195, 420); await p.mouse.wheel(0, -420); await p.waitForTimeout(1200); } },
  "image-menu-reply": { flags: ["image"], run: async (p) => { await p.mouse.move(195, 420); await p.mouse.wheel(0, -420); await p.waitForTimeout(1200); } },
  "video-menu-reply": { flags: ["video"], run: async (p) => { await p.mouse.move(195, 420); await p.mouse.wheel(0, -420); await p.waitForTimeout(1200); } },
  "video-regenerate-reply": { flags: ["video"], run: async (p) => { await click(p, "再生成"); await see(p, "4/4"); await settle(p, 2500); await p.mouse.move(195, 420); await p.mouse.wheel(0, -420); await p.waitForTimeout(1200); } },
  "image-row-menu": { flags: ["image"], run: async (p) => { await click(p, "この返事の操作（もっと）"); } },
  "inner-collapsed": { flags: ["earlier"], run: async (p) => { await ownMenu(p); await click(p, "ここから戻る"); await see(p, "足音で、もう分かってた。"); await click(p, "心の声をたたむ"); await settle(p); } },
  "more-02": { run: async (p) => { await replyMenu(p); await click(p, "しおりを付ける"); await see(p, "しおり済み"); await click(p, "良い"); await btn(p, "コピー").click(); await see(p, "コピーしました"); await p.waitForTimeout(150); } },
  "more-03": { run: async (p) => { await click(p, "次の返事"); await see(p, "3/3"); await see(p, /タブレットを伏せて/); await settle(p); } },
  "more-04": { run: async (p) => { await pending(p, "**/api/tts*"); await voice(p); await see(p, "鈴の声を用意しています"); } },
  "more-05": { run: async (p) => { await pending(p, "**/api/tts*"); await voice(p); await see(p, "少し時間がかかっています"); await p.waitForTimeout(500); } },
  "more-06": { run: async (p) => { await p.route("**/api/tts*", (r) => r.fulfill({ contentType: "audio/wav", body: wav(60) })); await voice(p); await see(p, "鈴の声で聞いています"); } },
  "more-07": { flags: ["single"], run: async () => {} },
  "more-08": { top: "返事をつくれませんでした。", run: async (p) => {
    await failPost(p, "**/api/chat/demo-rin/branch*", ["regenerate", "activate"]); await failPost(p, "**/api/chat/demo-rin/marks*");
    await click(p, "再生成"); await see(p, "返事をつくれませんでした。");
    await click(p, "次の返事"); await see(p, "別の返事を出せませんでした。");
    await replyMenu(p); await click(p, "しおりを付ける"); await see(p, "しおりを付けられませんでした。");
    await replyMenu(p); await click(p, "良い"); await see(p, "評価を残せませんでした。");
    await p.evaluate(() => { navigator.clipboard.writeText = () => Promise.reject(new Error("denied")); });
    await replyMenu(p); await click(p, "コピー"); await see(p, "文をコピーできませんでした。"); await settle(p);
  } },
  "more-08-gone": { deleted: true, run: async (p) => { await see(p, "この会話が見つかりませんでした。"); } },
  "rewrite-01": { run: async (p) => ownMenu(p) },
  "rewrite-02": { flags: ["earlier"], run: async (p) => { await edit(p); await box(p).fill(NEW_OWN.replace("\n", "")); await p.waitForTimeout(500); } },
  "rewrite-03": { flags: ["earlier"], run: async (p) => { await edit(p); await box(p).fill((NEW_OWN.replace("\n", "")).repeat(800).slice(0, 20020)); await box(p).evaluate((e) => { e.blur(); e.scrollTop = 0; }); await p.waitForTimeout(800); } },
  "rewrite-04": { flags: ["earlier"], run: async (p) => { await edit(p); await box(p).fill(""); await click(p, "書き直す"); await see(p, "発言を書いてください。"); } },
  "rewrite-05": { run: async (p) => confirm(p) },
  "rewrite-06": { run: async (p) => { await confirm(p); await pending(p, "**/api/chat/demo-rin/branch*", isPost); await click(p, /流れを分けて再生成/); await see(p, "流れを分けています"); } },
  "rewrite-07": { top: "ここから別の流れ", run: async (p) => fork(p) },
  "rewrite-08": { run: async (p) => { await fork(p); await click(p, "元の流れへ"); await see(p, "ここから元の流れ"); await settle(p, 2500); } },
  "rewrite-09": { run: async (p) => { await confirm(p); await failPost(p, "**/api/chat/demo-rin/branch*", ["rewrite"]); await click(p, /流れを分けて再生成/); await see(p, "流れを分けられませんでした。"); await settle(p); } },
  "rewrite-10": { flags: ["earlier"], run: async (p) => { await ownMenu(p); await click(p, "ここから戻る"); await see(p, "ここから先を戻しました"); await see(p, "足音で、もう分かってた。"); await settle(p, 2500); } },
  "rewrite-11": { top: "発言を書き直せませんでした。", flags: ["earlier2", "earlier"], run: async (p) => {
    // 3 往復の会話を実サーバで 3 往復目の手前まで戻し、残った 2 往復で失敗させる。
    await ownMenu(p); await click(p, "ここから戻る"); await see(p, "ここから先を戻しました"); await settle(p);
    await failPost(p, "**/api/chat/demo-rin/branch*", ["rewrite", "truncate", "restore"]);
    await edit(p); await click(p, "書き直す"); await click(p, "このまま再生成"); await see(p, "発言を書き直せませんでした。");
    await ownMenu(p); await click(p, "ここから戻る"); await see(p, "ここから戻れませんでした。");
    await click(p, "ここから続ける"); await see(p, "ここから続けられませんでした。"); await settle(p);
  } },
  "rewrite-11-gone": { deleted: true, run: async (p) => { await see(p, "この会話が見つかりませんでした。"); } },
};
fs.mkdirSync(out, { recursive: true });
const browser = await launch();
let failed = 0;
for (const [key, s] of Object.entries(S)) {
  if (only.length && !only.includes(key)) continue;
  let ctx, page;
  try {
    const cid = seed(key, ...(s.flags ?? []));
    if (s.deleted) {
      // 会話は実サーバの削除 API で消してから開き直す。
      const r = await fetch(`${BASE}/api/chat/demo-rin/conversation?conversationId=${cid}`, { method: "DELETE", headers: { origin: BASE } });
      if (!r.ok) throw new Error(`delete ${r.status}`);
    }
    ({ ctx, page } = await openChat(browser, cid));
    await s.run(page);
    await page.screenshot({ path: `${out}/${key}.png` });
    // 板と同じ並びが見える位置まで、指で送るのと同じ車輪の操作で寄せてもう 1 枚撮る。
    if (s.top) {
      await page.mouse.move(195, 420);
      // 板の並びが見える所まで 1 回で送る。下へ引き戻されれば、撮った画と位置の記録に出る。
      // 分かれ目は上端まで 1 回で、失敗の札はその位置まで 1 回で送る。
      const y = await page.getByText(s.top).first().evaluate((e) => e.getBoundingClientRect().top);
      await page.mouse.wheel(0, key === "rewrite-07" ? -5000 : y - 340); await page.waitForTimeout(1200);
      const pos = await page.getByRole("log").evaluate((e) => ({ top: e.scrollTop, height: e.scrollHeight, view: e.clientHeight }));
      console.log("scroll", key, JSON.stringify(pos));
      await page.screenshot({ path: `${out}/${key}-top.png` });
    }
    console.log("ok", key);
  } catch (e) {
    failed++; console.log("NG", key, e.message.split("\n").slice(0, 4).join(" | "));
    await page?.screenshot({ path: `${out}/NG-${key}.png` });
  } finally { await ctx?.close(); }
}
await browser.close(); process.exit(failed ? 1 : 0);
