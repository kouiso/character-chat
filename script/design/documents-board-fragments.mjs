import { mkdir } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";
const out = "/tmp/cc-320/doc/evidence/2026-12-02/documents/board";
await mkdir(out, { recursive: true });
const labels = [
  ["01-normal", "資料がある時"],
  ["02-many-long-title", "資料がたくさんある時（長い題）"],
  ["07-detail-sheet", "資料の行を押した時"],
  ["12-add-selected", "文書を選んだあと"],
  ["13-add-busy", "足している間"],
  ["08-delete-confirm", "削除の確かめ"],
  ["09-delete-busy", "消している間"],
  ["11-delete-toast", "削除したあと"],
  ["03-empty", "資料がまだない時"],
  ["04-list-loading", "読み込んでいる時"],
  ["14-upload-slow", "読み込みに時間がかかっている資料"],
  ["15-upload-stopped", "読み込むのを止めた資料"],
  ["06-offline", "オフラインの時"],
  ["17-upload-too-large", "足せなかった時（大きすぎる）"],
  ["18-upload-unsupported", "足せなかった時（読めない形）"],
  ["19-upload-unreadable", "足せなかった時（文字を読めない）"],
  ["23-upload-empty", "足せなかった時（中身が空）"],
  ["05-list-error", "読み込めなかった時"],
  ["16-upload-row-error", "読み込めなかった資料がある時"],
  ["20-upload-general-error", "足せなかった時"],
  ["21-toggle-error", "切り替えられなかった時"],
  ["10-delete-error", "削除できなかった時"],
  ["22-document-not-found", "資料が見つからなかった時"],
];
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
await page.goto(pathToFileURL("/tmp/cc-320/doc/design/v2/board/Documents.dc.html").href);
for (const [name, label] of labels) {
  const handle = await page.evaluateHandle((wanted) => {
    const divs = [...document.querySelectorAll("div")];
    const labelEl = divs.find(
      (el) => el.childElementCount === 0 && el.textContent?.trim() === wanted,
    );
    return labelEl?.nextElementSibling ?? null;
  }, label);
  const el = handle.asElement();
  if (!el) {
    console.error("missing", label);
    continue;
  }
  await el.scrollIntoViewIfNeeded();
  await el.screenshot({ path: path.join(out, `${name}.png`) });
  const box = await el.boundingBox();
  console.log(name, label, Math.round(box.width), Math.round(box.height));
}
await browser.close();
