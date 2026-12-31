// 始まり方の読み込み。生成は model を呼ぶ（課金）ので、結果と失敗を端末に残して使い回す。
// 作り直すのは、キャラの設定が変わった時（サーバの鍵が変わる）と「もう一度」を押した時だけ。
import { z } from "zod";

import { OPENINGS_HOLD, OPENINGS_KEY_HEADER, OPENINGS_KNOWN_HEADER } from "./openings-header";

const openingSchema = z.object({ scene: z.string(), relation: z.string() });
const openingsResponseSchema = z.object({ openings: z.array(openingSchema) });
const unchangedSchema = z.object({ unchanged: z.literal(true) });

export type Opening = z.infer<typeof openingSchema>;

// openings が null なら、その鍵の生成は失敗した。鍵が null なら、返事が届かず鍵も分からない
const storedSchema = z.object({
  key: z.string().nullable(),
  openings: z.array(openingSchema).nullable(),
});
type Stored = z.infer<typeof storedSchema>;

const PREFIX = "v2-openings:";
// 鍵の無い答え（画面を開いている間は読み直さない）
const keptInMemory = new Set<string>();

// 端末の保存が使えない時は、画面を開いている間の使い回しだけになる
const readStored = (characterId: string): Stored | null => {
  try {
    const parsed = storedSchema.safeParse(
      JSON.parse(localStorage.getItem(PREFIX + characterId) ?? "null"),
    );
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
};

const writeStored = (characterId: string, value: Stored | null): void => {
  try {
    if (value) localStorage.setItem(PREFIX + characterId, JSON.stringify(value));
    else localStorage.removeItem(PREFIX + characterId);
  } catch {
    // 保存できなくても読み込みは続ける
  }
};

class OpeningsLoadError extends Error {}

const request = async (characterId: string, stored: Stored | null): Promise<Response | null> => {
  try {
    return await fetch(`/api/characters/${characterId}/openings`, {
      method: "POST",
      headers: stored ? { [OPENINGS_KNOWN_HEADER]: stored.key ?? OPENINGS_HOLD } : {},
    });
  } catch {
    return null;
  }
};

const reuse = (stored: Stored | null): Opening[] => {
  if (stored?.openings) return stored.openings;
  throw new OpeningsLoadError();
};

// 返事が届かなかった時。圏外なら届いていないので残さない。それ以外は作り始めたかもしれない
const lost = (characterId: string, stored: Stored | null): Opening[] => {
  if (!stored && navigator.onLine === false) writeStored(characterId, null);
  return reuse(stored);
};

const refused = (characterId: string, stored: Stored | null, response: Response): Opening[] => {
  const key = response.headers.get(OPENINGS_KEY_HEADER);
  // 鍵があるのは生成まで進んだ失敗。鍵の無い 4xx は model を呼んでいないので残さない
  if (key) writeStored(characterId, { key, openings: null });
  else if (response.status >= 500) {
    if (stored?.openings) return stored.openings;
    writeStored(characterId, { key: stored?.key ?? null, openings: null });
  } else if (!stored) writeStored(characterId, null);
  throw new OpeningsLoadError();
};

const accept = async (
  characterId: string,
  stored: Stored | null,
  response: Response,
): Promise<Opening[]> => {
  const key = response.headers.get(OPENINGS_KEY_HEADER);
  // 途中で切れた本文も、形の崩れた答えと同じに扱う
  const body: unknown = await response.json().catch(() => null);
  if (unchangedSchema.safeParse(body).success) {
    writeStored(characterId, { key, openings: stored?.openings ?? null });
    return reuse(stored);
  }
  // 形の崩れた答えは「読み込めなかった」に倒す（黙って空にすると、用意が無い子と見分けがつかない）。
  const parsed = openingsResponseSchema.safeParse(body);
  if (!parsed.success) {
    if (key) writeStored(characterId, { key, openings: null });
    throw new OpeningsLoadError();
  }
  // 鍵が無いのは編集で足した始まり方。model を呼ばない物なので残さない
  writeStored(characterId, key ? { key, openings: parsed.data.openings } : null);
  if (!key) keptInMemory.add(characterId);
  return parsed.data.openings;
};

const load = async (characterId: string, retry: boolean): Promise<Opening[]> => {
  const saved = readStored(characterId);
  // 「もう一度」は失敗だけを捨てる。ほかのタブで読めていればそれを使う
  const stored = retry && saved?.openings === null ? null : saved;
  // 作っている途中で画面が消えると答えも失敗も届かないので、送る前に印を残す
  if (!stored) writeStored(characterId, { key: null, openings: null });
  const response = await request(characterId, stored);
  if (!response) return lost(characterId, stored);
  return response.ok
    ? accept(characterId, stored, response)
    : refused(characterId, stored, response);
};

// 読んでいる途中の物と、鍵の無い答え。鍵のある答えは次に開いた時にサーバへ設定の変化を確かめる
const openingsCache = new Map<string, Promise<Opening[]>>();

// 別のタブと同時に作らないよう、端末の lock で 1 つずつにする
const locked = (characterId: string, retry: boolean): Promise<Opening[]> => {
  const task = () => load(characterId, retry);
  if (!navigator.locks) return task();
  return (async () => await navigator.locks.request(PREFIX + characterId, task))();
};

export const sharedOpenings = (
  characterId: string,
  { retry = false }: { retry?: boolean } = {},
): Promise<Opening[]> => {
  const cached = openingsCache.get(characterId);
  if (cached) return cached;
  const loading = locked(characterId, retry);
  openingsCache.set(characterId, loading);
  const release = () => {
    if (openingsCache.get(characterId) === loading && !keptInMemory.has(characterId)) {
      openingsCache.delete(characterId);
    }
  };
  loading.then(release, release);
  return loading;
};

// 編集で始まり方を直した子は、次に開いた時に読み直す。
export const forgetOpenings = (characterId: string): void => {
  openingsCache.delete(characterId);
  keptInMemory.delete(characterId);
};

// 試験は子ごとに違う答えを返すので、前の試験で読めた物を持ち越さないよう捨てる口を出す。
export const clearOpeningsCache = (): void => {
  openingsCache.clear();
  keptInMemory.clear();
  for (const key of Object.keys(localStorage)) {
    if (key.startsWith(PREFIX)) localStorage.removeItem(key);
  }
};
