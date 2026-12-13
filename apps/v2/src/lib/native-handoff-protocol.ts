// スマホアプリへ Access の印を受け渡す手順（#462）の、Worker とアプリで食い違ってはならん部分。
// 片方だけ変えると印が解けなくなるので、両方がここを読む。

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
