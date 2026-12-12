// @vitest-environment node
import { describe, expect, it } from "vitest";

import { handleNativeHandoff } from "./native-handoff";

const STATE = "c3RhdGUtZm9yLXRlc3QtMTIzNDU2";
const TOKEN = "header.payload.signature";
const INFO = new TextEncoder().encode("character-chat native handoff v1");

const toBase64Url = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64url");
const fromBase64Url = (text: string): Uint8Array<ArrayBuffer> => {
  const decoded = Buffer.from(text, "base64url");
  const bytes = new Uint8Array(decoded.length);
  bytes.set(decoded);
  return bytes;
};

const createAppKey = async () => {
  const pair = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
    "deriveBits",
  ])) as CryptoKeyPair;
  const raw = new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer);
  return { pair, raw };
};

type Options = { token?: string; fetchSite?: string; origin?: string };

const withHeaders = ({ token, fetchSite, origin }: Options, extra: Record<string, string> = {}) => {
  const headers = new Headers(extra);
  if (token) headers.set("cf-access-jwt-assertion", token);
  if (fetchSite) headers.set("sec-fetch-site", fetchSite);
  if (origin) headers.set("origin", origin);
  return headers;
};

// アプリが外のブラウザで開く最初の要求。
const open = (
  query: Record<string, string>,
  options: Options = { token: TOKEN, fetchSite: "none" },
) => {
  const url = new URL("https://example.com/native/handoff");
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
  return handleNativeHandoff(new Request(url, { headers: withHeaders(options) }));
};

// 確認ページのボタンを押した時の要求。
const confirm = (
  query: Record<string, string>,
  options: Options = { token: TOKEN, fetchSite: "same-origin", origin: "https://example.com" },
) =>
  handleNativeHandoff(
    new Request("https://example.com/native/handoff", {
      method: "POST",
      headers: withHeaders(options, { "content-type": "application/x-www-form-urlencoded" }),
      body: new URLSearchParams(query).toString(),
    }),
  );

// アプリ側（Android・iOS）が行う復号を同じ手順で再現する。
const decrypt = async (privateKey: CryptoKey, fragment: URLSearchParams, state: string) => {
  const epk = await crypto.subtle.importKey(
    "raw",
    fromBase64Url(fragment.get("epk") ?? ""),
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  const shared = await crypto.subtle.deriveBits({ name: "ECDH", public: epk }, privateKey, 256);
  const hkdfKey = await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
  const stateBytes = new TextEncoder().encode(state);
  const aesKey = await crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: stateBytes, info: INFO },
    hkdfKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["decrypt"],
  );
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: fromBase64Url(fragment.get("iv") ?? ""), additionalData: stateBytes },
    aesKey,
    fromBase64Url(fragment.get("ct") ?? ""),
  );
  return new TextDecoder().decode(plain);
};

const fragmentOf = (response: Response): URLSearchParams => {
  const location = response.headers.get("location") ?? "";
  expect(location.startsWith("com.kouiso.characterchat://handoff#")).toBe(true);
  return new URLSearchParams(location.slice(location.indexOf("#") + 1));
};

describe("アプリへの印の受け渡し", () => {
  it("最初は確認ページを返し、印はまだ渡さん", async () => {
    const { raw } = await createAppKey();
    const key = toBase64Url(raw);
    const response = await open({ state: STATE, key });
    expect(response.status).toBe(200);
    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("x-frame-options")).toBe("DENY");
    expect(response.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    const html = await response.text();
    expect(html).toContain('method="post" action="/native/handoff"');
    expect(html).toContain(`name="state" value="${STATE}"`);
    expect(html).toContain(`name="key" value="${key}"`);
    expect(html).not.toContain(TOKEN);
  });

  it("本人が押すと、アプリの鍵でしか開けん形にした印をアプリへ戻す", async () => {
    const { pair, raw } = await createAppKey();
    const response = await confirm({ state: STATE, key: toBase64Url(raw) });
    expect(response.status).toBe(303);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    const fragment = fragmentOf(response);
    expect(fragment.get("state")).toBe(STATE);
    // 戻り先のどこにも印がそのまま出んこと。
    expect(response.headers.get("location")).not.toContain(TOKEN);
    expect(await decrypt(pair.privateKey, fragment, STATE)).toBe(TOKEN);
  });

  it("Sec-Fetch-Site を送らん古いブラウザでも、同じ出どころからの押下なら受ける", async () => {
    const { pair, raw } = await createAppKey();
    const response = await confirm(
      { state: STATE, key: toBase64Url(raw) },
      { token: TOKEN, origin: "https://example.com" },
    );
    expect(response.status).toBe(303);
    expect(await decrypt(pair.privateKey, fragmentOf(response), STATE)).toBe(TOKEN);
  });

  it("別の鍵では開けん", async () => {
    const { raw } = await createAppKey();
    const other = await createAppKey();
    const fragment = fragmentOf(await confirm({ state: STATE, key: toBase64Url(raw) }));
    await expect(decrypt(other.pair.privateKey, fragment, STATE)).rejects.toThrow();
  });

  it("state を付け替えた暗号文は開けん", async () => {
    const { pair, raw } = await createAppKey();
    const fragment = fragmentOf(await confirm({ state: STATE, key: toBase64Url(raw) }));
    await expect(decrypt(pair.privateKey, fragment, `${STATE}x`)).rejects.toThrow();
  });

  it.each([
    ["確認ページ", open],
    ["押下", confirm],
  ])("Access の見出しが無ければ%sでも断る", async (_label, send) => {
    const { raw } = await createAppKey();
    const response = await send(
      { state: STATE, key: toBase64Url(raw) },
      { fetchSite: "same-origin", origin: "https://example.com" },
    );
    expect(response.status).toBe(403);
    expect(response.headers.get("location")).toBeNull();
  });

  it("Access のログイン直後に他のサイトから戻ってきても確認ページを出す", async () => {
    // Google などでログインした後の遷移は Sec-Fetch-Site が cross-site になる。
    const { raw } = await createAppKey();
    const response = await open(
      { state: STATE, key: toBase64Url(raw) },
      { token: TOKEN, fetchSite: "cross-site" },
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.get("referrer-policy")).toBe("same-origin");
  });

  it.each([
    [
      "他のサイトからの押下",
      { token: TOKEN, fetchSite: "cross-site", origin: "https://evil.example" },
    ],
    ["出どころの違う押下", { token: TOKEN, origin: "https://evil.example" }],
    ["出どころの無い押下", { token: TOKEN }],
  ])("%sは断る", async (_label, options) => {
    const { raw } = await createAppKey();
    const response = await confirm({ state: STATE, key: toBase64Url(raw) }, options);
    expect(response.status).toBe(403);
    expect(response.headers.get("location")).toBeNull();
  });

  it("フォーム以外の形で送られた押下は断る", async () => {
    const { raw } = await createAppKey();
    const response = await handleNativeHandoff(
      new Request("https://example.com/native/handoff", {
        method: "POST",
        headers: withHeaders(
          { token: TOKEN, fetchSite: "same-origin" },
          { "content-type": "application/json" },
        ),
        body: JSON.stringify({ state: STATE, key: toBase64Url(raw) }),
      }),
    );
    expect(response.status).toBe(400);
  });

  it.each([
    ["state が空", ""],
    ["state が短すぎる", "short"],
    ["state に使えん文字がある", `${STATE}!`],
  ])("%s時は断る", async (_label, state) => {
    const { raw } = await createAppKey();
    expect((await open({ state, key: toBase64Url(raw) })).status).toBe(400);
  });

  it("鍵の長さが違えば断る", async () => {
    expect((await open({ state: STATE, key: toBase64Url(new Uint8Array(33)) })).status).toBe(400);
  });

  it("曲線上に無い点を鍵として渡されたら、確認ページを出す前に断る", async () => {
    const bogus = new Uint8Array(65);
    bogus[0] = 4;
    expect((await open({ state: STATE, key: toBase64Url(bogus) })).status).toBe(400);
  });

  it("長すぎる鍵は解読に回さず断る", async () => {
    expect((await open({ state: STATE, key: "A".repeat(10_000) })).status).toBe(400);
  });

  it("長さの申告が上限を超える押下は、本文を読まずに断る", async () => {
    const { raw } = await createAppKey();
    const response = await handleNativeHandoff(
      new Request("https://example.com/native/handoff", {
        method: "POST",
        headers: withHeaders(
          { token: TOKEN, fetchSite: "same-origin" },
          { "content-type": "application/x-www-form-urlencoded", "content-length": "4096" },
        ),
        body: new URLSearchParams({ state: STATE, key: toBase64Url(raw) }).toString(),
      }),
    );
    expect(response.status).toBe(400);
  });

  it("長さを申告せずに上限を超えて送られた押下は、読むのを止めて断る", async () => {
    const { raw } = await createAppKey();
    const form = new URLSearchParams({
      state: STATE,
      key: toBase64Url(raw),
      pad: "x".repeat(4096),
    });
    const encoded = new TextEncoder().encode(form.toString());
    // 少しずつ流れてくる本文（申告の無い送り方）を作り、どこまで読まれたかを数える。
    const CHUNK = 256;
    const totalChunks = Math.ceil(encoded.length / CHUNK);
    let pulled = 0;
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          if (pulled >= totalChunks) {
            controller.close();
            return;
          }
          controller.enqueue(encoded.slice(pulled * CHUNK, (pulled + 1) * CHUNK));
          pulled += 1;
        },
        cancel() {
          cancelled = true;
        },
      },
      { highWaterMark: 0 },
    );
    const response = await handleNativeHandoff(
      new Request("https://example.com/native/handoff", {
        method: "POST",
        headers: withHeaders(
          { token: TOKEN, fetchSite: "same-origin" },
          { "content-type": "application/x-www-form-urlencoded" },
        ),
        body,
        duplex: "half",
      } as RequestInit),
    );
    expect(response.status).toBe(400);
    // 上限を越えた所で読むのを止め、残りは読まずに捨てる。
    expect(cancelled).toBe(true);
    expect(pulled).toBeLessThan(totalChunks);
  });
});
