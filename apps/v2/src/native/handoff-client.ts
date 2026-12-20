// アプリ側の受け取り（#462）。外のブラウザで Access を通った印を、暗号化されたまま受け取って開く。
// Capacitor に触れん純粋な部分だけをここに置き、ブラウザやアプリの部品は launcher.ts から渡す。

import { z } from "zod";

import {
  APP_CALLBACK,
  deriveHandoffKey,
  fromBase64Url,
  importPublicKey,
  IV_BYTES,
  NATIVE_HANDOFF_PATH,
  STATE_PATTERN,
  toBase64Url,
} from "../lib/native-handoff-protocol";

// state は 32 バイトの乱数（base64url で 43 文字）。当てずっぽうでは当たらん長さにする。
const STATE_BYTES = 32;

// url は同じ依頼でブラウザを開き直すために持つ。載っているのは state と公開鍵だけ。
// 端末の保存先から読み戻した値は、保存の形が変わっていても気づけるよう、この形で確かめてから使う。
export const pendingHandoffSchema = z.object({
  state: z.string().regex(STATE_PATTERN),
  privateKey: z.instanceof(CryptoKey),
  createdAt: z.number(),
  url: z.string(),
});

export type PendingHandoff = z.infer<typeof pendingHandoffSchema>;

// JWT の中身のうち、使うのは期限（秒）だけ。
const tokenPayloadSchema = z.object({ exp: z.number().finite() });

export type HandoffCallback = { state: string; epk: string; iv: string; ct: string };

// 秘密鍵は取り出せん形で作る。端末の保存先に置いても、中身を読み出して持ち出せんようにするため。
export const createHandoff = async (
  origin: string,
  now: number,
): Promise<{ pending: PendingHandoff; url: string }> => {
  const algorithm: EcKeyGenParams = { name: "ECDH", namedCurve: "P-256" };
  const pair = await crypto.subtle.generateKey(algorithm, false, ["deriveBits"]);
  const publicKey = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const state = toBase64Url(crypto.getRandomValues(new Uint8Array(STATE_BYTES)));
  const url = new URL(NATIVE_HANDOFF_PATH, origin);
  url.search = new URLSearchParams({ state, key: toBase64Url(publicKey) }).toString();
  const handoffUrl = url.toString();
  return {
    pending: { state, privateKey: pair.privateKey, createdAt: now, url: handoffUrl },
    url: handoffUrl,
  };
};

const CALLBACK_FIELDS = ["state", "epk", "iv", "ct"] as const;

// 戻り先は独自スキームなので、どのアプリから開かれたかは分からん。形が合わんものは黙って捨てる。
export const readCallback = (rawUrl: string): HandoffCallback | undefined => {
  const hashIndex = rawUrl.indexOf("#");
  if (hashIndex < 0 || rawUrl.slice(0, hashIndex) !== APP_CALLBACK) return undefined;
  const params = new URLSearchParams(rawUrl.slice(hashIndex + 1));
  const [state, epk, iv, ct] = CALLBACK_FIELDS.map((field) => params.get(field) ?? "");
  if (!STATE_PATTERN.test(state) || !epk || !iv || !ct) return undefined;
  return { state, epk, iv, ct };
};

// 自分が出した依頼の state と一致し、暗号文が改ざんされていない時だけ印を返す。
export const openToken = async (
  pending: PendingHandoff,
  callback: HandoffCallback,
): Promise<string | undefined> => {
  if (callback.state !== pending.state) return undefined;
  const epkBytes = fromBase64Url(callback.epk);
  const iv = fromBase64Url(callback.iv);
  const ct = fromBase64Url(callback.ct);
  const serverKey = epkBytes && (await importPublicKey(epkBytes));
  if (!serverKey || iv?.length !== IV_BYTES || !ct) return undefined;
  const aesKey = await deriveHandoffKey(pending.privateKey, serverKey, pending.state, "decrypt");
  try {
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(pending.state) },
      aesKey,
      ct,
    );
    return new TextDecoder().decode(plain);
  } catch {
    // 鍵違いや改ざんは AES-GCM の検査で落ちる。
    return undefined;
  }
};

// 印の有効期限（JWT の exp、秒）をミリ秒で返す。署名は Access が確かめるので、ここでは読むだけ。
// 期限ぎりぎりの印で入ると、本番の画面を開いた直後に切れて外のブラウザへ飛ばされる。
// 本番の画面の側（native-session-guard）も同じ余白で「切れた」とみなし、最初の画面と食い違わんようにする。
export const SESSION_EXPIRY_MARGIN_MS = 60 * 1000;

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
