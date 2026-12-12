// スマホアプリの WebView では Google ログインが通らん（Google が WebView を拒む）。
// そこでアプリは外のブラウザでこの道を開き、ブラウザが Cloudflare Access を通った後の
// 印（Access の JWT）を、本人の確認を挟んでアプリへ渡してもらう（#462）。アプリ自身は認証を持たん。

import {
  APP_CALLBACK,
  deriveHandoffKey,
  fromBase64Url,
  importPublicKey,
  IV_BYTES,
  NATIVE_HANDOFF_PATH,
  PUBLIC_KEY_TEXT_LENGTH,
  STATE_PATTERN,
  toBase64Url,
} from "../lib/native-handoff-protocol";

// 押下の本文は state と key だけで 300 文字に届かん。読み込みの上限は、それより十分大きく取る。
const MAX_FORM_BYTES = 1024;

const noStoreHeaders = {
  "cache-control": "private, no-store",
  pragma: "no-cache",
  // 印を含む戻り先が、次に開くページへ参照元として漏れんようにする。
  "referrer-policy": "no-referrer",
};

const refuse = (status: 400 | 403): Response =>
  new Response(null, { status, headers: noStoreHeaders });

// 独自 URL スキームは他のアプリも名乗れるので、横取りされても読めんよう印を暗号化して返す。
// アプリが渡す使い捨ての公開鍵と、ここで作る使い捨ての鍵で共有鍵を作り、AES-GCM で包む。
const sealToken = async (token: string, appKey: CryptoKey, state: string) => {
  const ephemeral = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
    "deriveBits",
  ])) as CryptoKeyPair;
  const aesKey = await deriveHandoffKey(ephemeral.privateKey, appKey, state, "encrypt");
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const sealed = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(state) },
    aesKey,
    new TextEncoder().encode(token),
  );
  const ephemeralPublic = new Uint8Array(
    (await crypto.subtle.exportKey("raw", ephemeral.publicKey)) as ArrayBuffer,
  );
  return { epk: ephemeralPublic, iv, ct: new Uint8Array(sealed) };
};

// 長さの申告が無い・偽る本文もあるので、申告に頼らず読みながら数え、上限を超えたら読むのを止める。
const readLimitedText = async (request: Request): Promise<string | undefined> => {
  if (Number(request.headers.get("content-length") ?? 0) > MAX_FORM_BYTES) return undefined;
  const reader = request.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (let read = await reader.read(); !read.done; read = await reader.read()) {
    size += read.value.byteLength;
    if (size > MAX_FORM_BYTES) {
      await reader.cancel();
      return undefined;
    }
    chunks.push(read.value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
};

const readRequestParams = async (request: Request): Promise<URLSearchParams> => {
  if (request.method !== "POST") return new URL(request.url).searchParams;
  const type = request.headers.get("content-type") ?? "";
  if (!type.startsWith("application/x-www-form-urlencoded")) return new URLSearchParams();
  return new URLSearchParams((await readLimitedText(request)) ?? "");
};

// 確認ページは自分の外へ何も読み込まず、他のページへ埋め込ません（押させる罠を防ぐ）。
const confirmPageHeaders = {
  ...noStoreHeaders,
  "content-type": "text/html; charset=utf-8",
  "content-security-policy": `default-src 'none'; style-src 'unsafe-inline'; form-action 'self' ${APP_CALLBACK.split(":")[0]}:; frame-ancestors 'none'; base-uri 'none'`,
  "x-frame-options": "DENY",
  // no-referrer だとフォーム送信の Origin が null になり、古いブラウザ向けの Origin 照合が効かん。
  // URL に載るのは公開鍵と state だけなので、同じ出どころへは参照元を出す。
  "referrer-policy": "same-origin",
};

// state と key は英数字と - _ だけと確かめ済みなので、そのまま value に入れても壊れん。
const confirmPage = (state: string, key: string): string => `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>character-chat アプリにログイン</title>
<style>body{font-family:system-ui,sans-serif;margin:2rem auto;max-width:28rem;padding:0 1rem;line-height:1.6}button{font-size:1rem;padding:.75rem 1.5rem}</style>
</head>
<body>
<h1>アプリにログインしますか</h1>
<p>このブラウザのログインを character-chat アプリへ渡します。アプリからログインを始めた覚えが無ければ、このページを閉じてください。</p>
<form method="post" action="${NATIVE_HANDOFF_PATH}">
<input type="hidden" name="state" value="${state}">
<input type="hidden" name="key" value="${key}">
<button type="submit">アプリにログインする</button>
</form>
</body>
</html>
`;

type HandoffRequest = { state: string; key: string; appKey: CryptoKey };

const readHandoffRequest = async (request: Request): Promise<HandoffRequest | undefined> => {
  const params = await readRequestParams(request);
  const state = params.get("state") ?? "";
  const key = params.get("key") ?? "";
  // 長さを先に見て、桁外れの値を解読に回さん。
  if (!STATE_PATTERN.test(state) || key.length !== PUBLIC_KEY_TEXT_LENGTH) return undefined;
  const appKeyBytes = fromBase64Url(key);
  const appKey = appKeyBytes && (await importPublicKey(appKeyBytes));
  return appKey ? { state, key, appKey } : undefined;
};

// 確認ページの表示は誰から来ても出す。Access のログイン直後は Google などから戻ってくるので
// Sec-Fetch-Site が cross-site になり、そこで断ると本来の流れが壊れる。ページに秘密は無い。
const isAllowedSource = (request: Request): boolean => {
  if (request.method !== "POST") return true;
  // 押下は確認ページ自身からだけ受ける。古いブラウザは Sec-Fetch-Site を送らんので Origin でも見る。
  const fetchSite = request.headers.get("sec-fetch-site");
  if (fetchSite) return fetchSite === "same-origin";
  return request.headers.get("origin") === new URL(request.url).origin;
};

const redirectToApp = async (token: string, { state, appKey }: HandoffRequest) => {
  const sealed = await sealToken(token, appKey, state);
  // 値はクエリでなくフラグメントに載せ、どのサーバーのログにも残らんようにする。
  const fragment = new URLSearchParams({
    state,
    epk: toBase64Url(sealed.epk),
    iv: toBase64Url(sealed.iv),
    ct: toBase64Url(sealed.ct),
  });
  return new Response(null, {
    status: 303,
    headers: { ...noStoreHeaders, location: `${APP_CALLBACK}#${fragment.toString()}` },
  });
};

// アプリ以外の端末内アプリでも、このページを開かせれば印を取りに来れる。
// 本人が確認ページで押した時だけ渡すことで、知らんうちに印が持ち出されるのを防ぐ。
export const handleNativeHandoff = async (request: Request): Promise<Response> => {
  const handoff = await readHandoffRequest(request);
  if (!handoff) return refuse(400);
  // Access を通った要求にだけ Cloudflare がこの見出しを付ける。無ければ Access の外から来とる。
  const token = request.headers.get("cf-access-jwt-assertion");
  if (!token || !isAllowedSource(request)) return refuse(403);
  if (request.method === "POST") return redirectToApp(token, handoff);
  return new Response(confirmPage(handoff.state, handoff.key), {
    status: 200,
    headers: confirmPageHeaders,
  });
};
