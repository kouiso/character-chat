import { chromium } from "playwright";
const OUT = "/Users/devin/agent-runs/321-shots";
const boards = ["Create", "CreateCharacter", "CreateWizard"];
const run = async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 430, height: 844 } });
  for (const name of boards) {
    await page.goto(
      `file:///Users/devin/repos/character-chat/doc/design/v2/board/${name}.dc.html`,
      { waitUntil: "networkidle" },
    );
    await page.waitForTimeout(800);
    await page.screenshot({ path: `${OUT}/board-${name}.png`, fullPage: true });
    console.log("board", name);
  }
  await browser.close();
};
run().catch((e) => { console.error(e.message); process.exitCode = 1; });
