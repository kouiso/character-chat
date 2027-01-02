// 使い方: APP=<apps/v2> node scroll.mjs。末尾に居る会話を車輪 1 回で先頭へ送り、引き戻されないかを数で見る。
import { launch, openChat, seed } from "./lib.mjs";
const browser = await launch();
const { page } = await openChat(browser, seed("scroll", "earlier2", "earlier", "image"));
const pos = () => page.getByRole("log").evaluate((e) => ({ top: e.scrollTop, height: e.scrollHeight, view: e.clientHeight }));
console.log("before", JSON.stringify(await pos()));
await page.mouse.move(195, 420); await page.mouse.wheel(0, -5000); await page.waitForTimeout(1200);
console.log("after", JSON.stringify(await pos()));
await browser.close();
