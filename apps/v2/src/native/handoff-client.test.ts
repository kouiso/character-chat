// @vitest-environment node
import { describe, expect, it } from "vitest";

import { handleNativeHandoff } from "../server/native-handoff";
import { readTokenExpiry } from "../lib/native-handoff-protocol";
import { createHandoff, openToken, pendingHandoffSchema, readCallback } from "./handoff-client";

const ORIGIN = "https://example.com";
const NOW = 1_800_000_000_000;

const jwtWith = (payload: unknown) =>
  `header.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.signature`;
const TOKEN = jwtWith({ exp: 1_800_003_600 });

// 外のブラウザで確認ページを押した時に Worker が返す戻り先を、本物の Worker の処理で作る。
const confirmInBrowser = async (handoffUrl: string, token = TOKEN): Promise<string> => {
  const url = new URL(handoffUrl);
  const response = await handleNativeHandoff(
    new Request(new URL(url.pathname, ORIGIN), {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "cf-access-jwt-assertion": token,
        "sec-fetch-site": "same-origin",
      },
      body: url.searchParams.toString(),
    }),
  );
  expect(response.status).toBe(303);
  return response.headers.get("location") ?? "";
};

describe("アプリ側の受け取り", () => {
  it("Worker が封じた印を、自分の依頼として開ける", async () => {
    const { pending, url } = await createHandoff(ORIGIN, NOW);
    expect(url.startsWith(`${ORIGIN}/native/handoff?`)).toBe(true);
    const callback = readCallback(await confirmInBrowser(url));
    expect(callback?.state).toBe(pending.state);
    expect(await openToken(pending, callback!)).toBe(TOKEN);
  });

  it("秘密鍵は取り出せん形で作る", async () => {
    const { pending } = await createHandoff(ORIGIN, NOW);
    expect(pending.privateKey.extractable).toBe(false);
    expect(pending.createdAt).toBe(NOW);
  });

  it("依頼ごとに state が変わる", async () => {
    const first = await createHandoff(ORIGIN, NOW);
    const second = await createHandoff(ORIGIN, NOW);
    expect(first.pending.state).not.toBe(second.pending.state);
  });

  it("別の依頼の戻りは開かん", async () => {
    const mine = await createHandoff(ORIGIN, NOW);
    const other = await createHandoff(ORIGIN, NOW);
    const callback = readCallback(await confirmInBrowser(other.url));
    expect(await openToken(mine.pending, callback!)).toBeUndefined();
  });

  it("state だけ自分のものに書き換えた戻りも開かん", async () => {
    const mine = await createHandoff(ORIGIN, NOW);
    const other = await createHandoff(ORIGIN, NOW);
    const callback = readCallback(await confirmInBrowser(other.url))!;
    expect(
      await openToken(mine.pending, { ...callback, state: mine.pending.state }),
    ).toBeUndefined();
  });

  it("暗号文を書き換えた戻りは開かん", async () => {
    const { pending, url } = await createHandoff(ORIGIN, NOW);
    const callback = readCallback(await confirmInBrowser(url))!;
    const tampered = `${callback.ct.slice(0, -2)}${callback.ct.endsWith("AA") ? "BB" : "AA"}`;
    expect(await openToken(pending, { ...callback, ct: tampered })).toBeUndefined();
  });

  it.each([
    ["戻り先が違う", "com.example.other://handoff#state=aaaaaaaaaaaaaaaaaaaaaaaa&epk=a&iv=a&ct=a"],
    ["値が欠けている", "com.kouiso.characterchat://handoff#state=aaaaaaaaaaaaaaaaaaaaaaaa&epk=a"],
    ["フラグメントが無い", "com.kouiso.characterchat://handoff?state=aaaaaaaaaaaaaaaaaaaaaaaa"],
    ["state の形が違う", "com.kouiso.characterchat://handoff#state=short&epk=a&iv=a&ct=a"],
  ])("%s戻りは受け取らん", (_label, url) => {
    expect(readCallback(url)).toBeUndefined();
  });

  it("印の有効期限を読む", () => {
    expect(readTokenExpiry(TOKEN)).toBe(1_800_003_600_000);
  });

  it.each([
    ["exp が無い", jwtWith({ sub: "x" })],
    ["exp が数でない", jwtWith({ exp: "soon" })],
    ["JWT の形でない", "not-a-jwt"],
    ["中身が JSON でない", `header.${Buffer.from("{").toString("base64url")}.signature`],
  ])("%s印は期限を読めん", (_label, token) => {
    expect(readTokenExpiry(token)).toBeUndefined();
  });

  it("保存した依頼は、読み戻した時の形の確かめを通る", async () => {
    const { pending } = await createHandoff("https://example.com", 0);
    expect(pendingHandoffSchema.safeParse(pending).success).toBe(true);
  });

  it("何も無い保存の値は、依頼として使わん", () => {
    expect(pendingHandoffSchema.safeParse(undefined).success).toBe(false);
  });

  // 正しい依頼から1か所だけ崩し、その項目の確かめだけで落ちることを見る。
  it.each([
    ["秘密鍵が鍵でない", { privateKey: "key" }],
    ["作った時刻が無い", { createdAt: undefined }],
    ["state の形が違う", { state: "short" }],
    ["url が無い", { url: undefined }],
  ])("%s保存の値は、依頼として使わん", async (_label, broken) => {
    const { pending } = await createHandoff("https://example.com", 0);
    expect(pendingHandoffSchema.safeParse({ ...pending, ...broken }).success).toBe(false);
  });
});
