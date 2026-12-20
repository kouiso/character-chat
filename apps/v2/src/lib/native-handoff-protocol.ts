// スマホアプリへ Access の印を受け渡す手順（#462）の、Worker とアプリで食い違ってはならん部分。
// 片方だけ変えると印が解けなくなるので、両方がここを読む。
// 印の期限の読み方も、アプリの最初の画面と本番の画面（native-session-guard）で食い違わんようここに置く。

import { z } from "zod";

export const NATIVE_HANDOFF_PATH = "/native/handoff";

// capacitor.config.ts の appId と同じ。端末が受け口のアプリを探す手掛かり。
export const APP_CALLBACK = "com.kouiso.characterchat://handoff";

// P-256 の非圧縮公開鍵（0x04 + X + Y）は 65 バイトで、base64url（詰め物なし）にすると 87 文字。
export const PUBLIC_KEY_BYTES = 65;
export const PUBLIC_KEY_TEXT_LENGTH = 87;

// state はアプリが自分で出した依頼かを照合するだけの乱数。短すぎると当てずっぽうが通る。
export const STATE_PATTERN = /^[A-Za-z0-9_-]{22,128}$/;

// AES-GCM は 12 バイトの IV で使う前提の作り（他の長さは内部で別の計算になり、相互運用で揃えにくい）。
export const IV_BYTES = 12;

const KEY_INFO = new TextEncoder().encode("character-chat native handoff v1");

export const toBase64Url = (bytes: Uint8Array): string => {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
};

export const fromBase64Url = (text: string): Uint8Array<ArrayBuffer> | undefined => {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) return undefined;
  const padded = text.replaceAll("-", "+").replaceAll("_", "/");
  let binary: string;
  try {
    binary = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4));
  } catch {
    return undefined;
  }
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
};

// 自分の秘密鍵と相手の公開鍵から AES-GCM の鍵を作る。Worker は封じる側、アプリは開く側で同じ鍵になる。
// state を塩に入れ、別の依頼の state へ付け替えた暗号文は解けんようにする（AAD にも入れる）。
export const deriveHandoffKey = async (
  ownPrivateKey: CryptoKey,
  peerPublicKey: CryptoKey,
  state: string,
  usage: "encrypt" | "decrypt",
): Promise<CryptoKey> => {
  const shared = await crypto.subtle.deriveBits(
    { name: "ECDH", public: peerPublicKey },
    ownPrivateKey,
    256,
  );
  const hkdfKey = await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new TextEncoder().encode(state), info: KEY_INFO },
    hkdfKey,
    { name: "AES-GCM", length: 256 },
    false,
    [usage],
  );
};

export const importPublicKey = async (
  bytes: Uint8Array<ArrayBuffer>,
): Promise<CryptoKey | undefined> => {
  if (bytes.length !== PUBLIC_KEY_BYTES) return undefined;
  try {
    return await crypto.subtle.importKey(
      "raw",
      bytes,
      { name: "ECDH", namedCurve: "P-256" },
      false,
      [],
    );
  } catch {
    // 曲線上に無い点など、鍵として読めん値は相手の不具合として断る。
    return undefined;
  }
};

// 最初の画面が本番の画面のために置く、Cloudflare Access の印の Cookie の名前。
export const ACCESS_COOKIE = "CF_Authorization";

const tokenPayloadSchema = z.object({ exp: z.number().finite() });

// 期限ぎりぎりの印で入ると、本番の画面を開いた直後に切れて外のブラウザへ飛ばされる。
// 本番の画面の側（native-session-guard）も同じ余白で「切れた」とみなし、最初の画面と食い違わんようにする。
export const SESSION_EXPIRY_MARGIN_MS = 60 * 1000;

// 印の有効期限（JWT の exp、秒）をミリ秒で返す。署名は Access が確かめるので、ここでは読むだけ。
export const readTokenExpiry = (token: string): number | undefined => {
  const payload = fromBase64Url(token.split(".")[1] ?? "");
  if (!payload) return undefined;
  try {
    const decoded: unknown = JSON.parse(new TextDecoder().decode(payload));
    const parsed = tokenPayloadSchema.safeParse(decoded);
    return parsed.success ? parsed.data.exp * 1000 : undefined;
  } catch {
    return undefined;
  }
};
