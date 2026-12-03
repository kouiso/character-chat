#!/usr/bin/env node
// 資料画面の 390×844 証跡を撮る。外部サービスへは出ず、API はブラウザ内で応答を制御する。
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";

const BASE = process.env.APP_URL ?? "http://localhost:3102";
const CHARACTER = process.env.CHARACTER_ID ?? "char-codex-sample";
const OUT = path.resolve(process.cwd(), "doc/evidence/2026-12-02/documents");
const URL_PATH = `/chat/${CHARACTER}/documents`;
const NOW = Date.parse("2026-11-22T12:00:00+09:00");

const doc = (id, title, status = "active", daysAgo = 2) => ({
  id,
  title,
  mime: "text/plain",
  byteSize: 128,
  status,
  createdAt: NOW - daysAgo * 86_400_000,
});
const normalDocs = [
  doc("doc-1", "締め切りの予定表", "active", 10),
  doc("doc-2", "行きつけの喫茶店のこと", "disabled", 2),
];
const manyDocs = Array.from({ length: 9 }, (_, index) =>
  doc(
    `doc-${index}`,
    index === 3 ? "個展の搬入の段取りと、当日の流れの覚え書き".repeat(3) : `資料 ${index + 1}`,
    index % 2 ? "disabled" : "active",
    index + 1,
  ),
);
const json = (body, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});
const listBody = (documents) => json({ documents });
const exactDocumentsApi = new RegExp(`/api/characters/${CHARACTER}/documents(?:\\?|$)`);
const documentApi = new RegExp(`/api/characters/${CHARACTER}/documents`);

const fulfillApi = async (page, handler) => {
  await page.route(documentApi, async (route) => {
    const response = await handler(route.request());
    if (!response) return route.continue();
    return route.fulfill(response);
  });
};
const listOnly = (documents) => async (request) => {
  if (request.method() === "GET" && exactDocumentsApi.test(request.url()))
    return listBody(documents);
  return null;
};

const browser = await chromium.launch();
await mkdir(OUT, { recursive: true });
const context = await browser.newContext({
  baseURL: BASE,
  httpCredentials: { username: "e2e", password: "e2e-local-pass" },
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
  locale: "ja-JP",
  timezoneId: "Asia/Tokyo",
});
await context.route(/fonts\.googleapis\.com|fonts\.gstatic\.com/, (route) => route.abort());

const newPage = async (handler = listOnly(normalDocs), init) => {
  const page = await context.newPage();
  if (init) await page.addInitScript(init);
  await fulfillApi(page, handler);
  return page;
};
const open = async (page, expected = "資料を足す") => {
  await page.goto(URL_PATH, { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: expected }).waitFor({ timeout: 10_000 });
  await page.waitForTimeout(250);
};
const shot = async (page, name) => {
  await page.screenshot({ path: path.join(OUT, `${name}.png`) });
  console.log(name);
};
const file = (name, text = "資料の内容", type = "text/plain") => ({
  name,
  mimeType: type,
  buffer: Buffer.from(text),
});
const choose = async (page, inputFile) => {
  await page.getByRole("button", { name: "資料を足す", exact: true }).click();
  await page.locator('input[type="file"]').setInputFiles(inputFile);
  await page.getByRole("dialog", { name: "資料を足す" }).waitFor();
};
const chooseInvalid = async (page, inputFile) => {
  await page.getByRole("button", { name: "資料を足す", exact: true }).click();
  await page.locator('input[type="file"]').setInputFiles(inputFile);
};

try {
  {
    const page = await newPage();
    await open(page);
    await shot(page, "01-normal");
  }
  {
    const page = await newPage(listOnly(manyDocs));
    await open(page);
    await shot(page, "02-many-long-title");
  }
  {
    const page = await newPage(listOnly([]));
    await open(page);
    await shot(page, "03-empty");
  }
  {
    const page = await newPage(() => new Promise(() => {}));
    await page.goto(URL_PATH, { waitUntil: "domcontentloaded" });
    await page.getByRole("status", { name: "読み込んでいます" }).waitFor({ timeout: 10_000 });
    await page.waitForTimeout(250);
    await shot(page, "04-list-loading");
  }
  {
    const page = await newPage(() => json({ message: "failed" }, 500));
    await page.goto(URL_PATH, { waitUntil: "domcontentloaded" });
    await page.getByText("資料を読み込めませんでした。").waitFor({ timeout: 10_000 });
    await shot(page, "05-list-error");
  }
  {
    const page = await newPage(
      (request) => {
        if (request.method() === "GET") return Promise.reject(new Error("offline"));
        return null;
      },
      () => Object.defineProperty(navigator, "onLine", { get: () => false }),
    );
    await page.unroute(documentApi).catch(() => undefined);
    await page.route(documentApi, (route) => route.abort());
    await page.goto(URL_PATH, { waitUntil: "domcontentloaded" });
    await page.getByText("オフラインです。").waitFor({ timeout: 10_000 });
    await shot(page, "06-offline");
  }
  {
    const page = await newPage();
    await open(page);
    await page.getByRole("button", { name: "「締め切りの予定表」をひらく" }).click();
    await page.getByRole("dialog", { name: "締め切りの予定表" }).waitFor();
    await shot(page, "07-detail-sheet");
  }
  {
    const page = await newPage();
    await open(page);
    await page.getByRole("button", { name: "「締め切りの予定表」をひらく" }).click();
    await page.getByRole("button", { name: "資料を削除" }).click();
    await page.getByRole("alertdialog").waitFor();
    await shot(page, "08-delete-confirm");
  }
  {
    const page = await newPage((request) => {
      if (request.method() === "GET") return listBody(normalDocs);
      if (request.method() === "DELETE") return new Promise(() => {});
      return null;
    });
    await open(page);
    await page.getByRole("button", { name: "「締め切りの予定表」をひらく" }).click();
    await page.getByRole("button", { name: "資料を削除" }).click();
    await page.getByRole("button", { name: "削除する" }).click();
    await page.getByRole("button", { name: "削除しています" }).waitFor();
    await shot(page, "09-delete-busy");
  }
  {
    const page = await newPage((request) => {
      if (request.method() === "GET") return listBody(normalDocs);
      if (request.method() === "DELETE") return json({ message: "failed" }, 500);
      return null;
    });
    await open(page);
    await page.getByRole("button", { name: "「締め切りの予定表」をひらく" }).click();
    await page.getByRole("button", { name: "資料を削除" }).click();
    await page.getByRole("button", { name: "削除する" }).click();
    await page.getByText("資料を削除できませんでした。").waitFor();
    await shot(page, "10-delete-error");
  }
  {
    const page = await newPage((request) => {
      if (request.method() === "GET") return listBody(normalDocs);
      if (request.method() === "DELETE") return json({ deleted: true });
      return null;
    });
    await open(page);
    await page.getByRole("button", { name: "「締め切りの予定表」をひらく" }).click();
    await page.getByRole("button", { name: "資料を削除" }).click();
    await page.getByRole("button", { name: "削除する" }).click();
    await page.getByText("「締め切りの予定表」を削除しました").waitFor();
    await shot(page, "11-delete-toast");
  }
  {
    const page = await newPage();
    await open(page);
    await choose(page, file("秋のスケッチ旅行.txt"));
    await shot(page, "12-add-selected");
  }
  {
    const page = await newPage((request) => {
      if (request.method() === "GET") return listBody(normalDocs);
      if (request.method() === "POST") return new Promise(() => {});
      return null;
    });
    await open(page);
    await choose(page, file("先月の日記.txt"));
    await page.getByRole("button", { name: "足す", exact: true }).click();
    await page.getByRole("button", { name: "足しています" }).waitFor();
    await shot(page, "13-add-busy");
  }
  {
    const page = await newPage((request) => {
      if (request.method() === "GET") return listBody(normalDocs);
      if (request.method() === "POST") return new Promise(() => {});
      return null;
    });
    await open(page);
    await choose(page, file("先月の日記.txt"));
    await page.getByRole("button", { name: "足す", exact: true }).click();
    await page.getByRole("button", { name: "資料を足すのをやめる" }).click();
    await page.waitForTimeout(6_300);
    await page.getByText("まだ読み込んでいます").waitFor();
    await shot(page, "14-upload-slow");
    await page.getByRole("button", { name: "「先月の日記」を読み込むのを止める" }).click();
    await page.getByText("「先月の日記」は止めました").waitFor();
    await shot(page, "15-upload-stopped");
  }
  {
    let releasePost = null;
    const page = await newPage((request) => {
      if (request.method() === "GET") return listBody(normalDocs);
      if (request.method() === "POST") {
        return new Promise((resolve) => {
          releasePost = () => resolve(json({ message: "failed" }, 503));
        });
      }
      return null;
    });
    await open(page);
    await choose(page, file("先月の日記.txt"));
    await page.getByRole("button", { name: "足す", exact: true }).click();
    await page.getByRole("button", { name: "資料を足すのをやめる" }).click();
    releasePost();
    await page.getByText("読み込めませんでした").waitFor();
    await shot(page, "16-upload-row-error");
  }
  {
    const page = await newPage(listOnly([]));
    await open(page);
    await chooseInvalid(page, {
      name: "big.txt",
      mimeType: "text/plain",
      buffer: Buffer.alloc(5 * 1024 * 1024 + 1, 97),
    });
    await page.getByText("足せませんでした。").waitFor();
    await shot(page, "17-upload-too-large");
  }
  {
    const page = await newPage(listOnly([]));
    await open(page);
    await chooseInvalid(page, file("image.png", "png", "image/png"));
    await page.getByText("この形は読めませんでした。").waitFor();
    await shot(page, "18-upload-unsupported");
  }
  {
    const page = await newPage((request) => {
      if (request.method() === "GET") return listBody([]);
      if (request.method() === "POST") {
        return json(
          { message: "PDF から文字を抜けませんでした。鍵つき・画像だけの PDF は読めません。" },
          422,
        );
      }
      return null;
    });
    await open(page);
    await choose(page, file("locked.pdf", "%PDF", "application/pdf"));
    await page.getByRole("button", { name: "足す", exact: true }).click();
    await page.getByText("読めない文書でした。").waitFor();
    await shot(page, "19-upload-unreadable");
  }
  {
    const page = await newPage((request) => {
      if (request.method() === "GET") return listBody(normalDocs);
      if (request.method() === "POST") return json({ message: "failed" }, 503);
      return null;
    });
    await open(page);
    await choose(page, file("旅行.txt"));
    await page.getByRole("button", { name: "足す", exact: true }).click();
    await page.getByText("資料を足せませんでした。").waitFor();
    await shot(page, "20-upload-general-error");
  }
  {
    const page = await newPage(listOnly([]));
    await open(page);
    await chooseInvalid(page, {
      name: "empty.txt",
      mimeType: "text/plain",
      buffer: Buffer.alloc(0),
    });
    await page.getByText("中身が空の文書でした。").waitFor();
    await shot(page, "23-upload-empty");
  }
  {
    const page = await newPage((request) => {
      if (request.method() === "GET") return listBody(normalDocs);
      if (request.method() === "PATCH") return json({ message: "failed" }, 500);
      return null;
    });
    await open(page);
    await page.getByRole("switch", { name: "「締め切りの予定表」を返事で使う" }).click();
    await page.getByText("保存できませんでした。前の設定のままです。").waitFor();
    await shot(page, "21-toggle-error");
  }
  {
    const page = await newPage((request) => {
      if (request.method() === "GET") return listBody(normalDocs);
      if (request.method() === "PATCH") return json({ message: "missing" }, 404);
      return null;
    });
    await open(page);
    await page.getByRole("switch", { name: "「締め切りの予定表」を返事で使う" }).click();
    await page.getByText("この資料が見つかりませんでした。").waitFor();
    await shot(page, "22-document-not-found");
  }
} finally {
  await browser.close();
}
