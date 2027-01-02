// 使い方: APP=<apps/v2> node media-flow.mjs。画像・動画の行が、作り直し・切り替え・戻す・続けるで壊れないかを DB と画面で見る。
import { execFileSync } from "node:child_process";
import { APP, btn, click, launch, openChat, ownMenu, see, seed, settle } from "./lib.mjs";
const rows = (cid) => {
  const out = execFileSync("pnpm", ["exec", "wrangler", "d1", "execute", "adult-ai-db", "--local", "--persist-to", "../../.wrangler/state", "--json", "--command",
    `select turn, role, branch_no, active, image_key, substr(content,1,40) content from v2_message where conversation_id='${cid}' order by turn, role desc, branch_no`],
  { cwd: APP, env: { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "true" } });
  return JSON.parse(String(out))[0].results;
};
const browser = await launch();
let failed = 0;
for (const kind of ["image", "video"]) {
  const cid = seed(`flow-${kind}`, kind);
  const { ctx, page } = await openChat(browser, cid);
  const check = async (label, mediaActive, replyNo) => {
    await settle(page);
    const media = rows(cid).filter((r) => r.image_key);
    const shown = await page.locator(".v2-message-log [data-image-src]").count();
    const count = replyNo ? await page.getByRole("img", { name: replyNo }).count() : 1;
    const ok = media.length === 1 && media[0].active === mediaActive && shown === (mediaActive === 1 ? 1 : 0) && count === 1;
    if (!ok) failed++;
    console.log(ok ? "ok" : "NG", kind, label, JSON.stringify({ media: media.map((r) => [r.turn, r.active]), shown, reply: replyNo }));
  };
  await check("開いた直後", 1, "3つのうち2つめ");
  await click(page, "再生成"); await see(page, "4/4"); await check("再生成", 1, "4つのうち4つめ");
  await click(page, "前の返事"); await see(page, "3/4"); await check("前の返事", 1, "4つのうち3つめ");
  await click(page, "次の返事"); await see(page, "4/4"); await check("次の返事", 1, "4つのうち4つめ");
  await ownMenu(page); await click(page, "ここから戻る"); await see(page, "ここから先を戻しました"); await check("ここから戻る", 2);
  await click(page, "ここから続ける"); await btn(page, "次の返事").waitFor(); await check("ここから続ける", 1, "4つのうち4つめ");
  await ctx.close();
}
await browser.close(); process.exit(failed ? 1 : 0);
