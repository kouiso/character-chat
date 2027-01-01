// 始まり方の読み込み。生成は model を呼ぶ（課金）ので、結果と失敗を端末に残して使い回す。
// model を呼ぶのは、利用者がボタンで始まり方のシートを開いた時だけ。画面を開いただけの時は peekOpenings を使う。
// 作り直すのは、キャラの設定・安全モード・会話モードが変わった時（サーバの鍵が変わる）と「もう一度」を押した時だけ。
import { z } from "zod";

import { OPENINGS_HOLD, OPENINGS_KEY_HEADER, OPENINGS_KNOWN_HEADER } from "./openings-header";

const openingSchema = z.object({ scene: z.string(), relation: z.string() });
const openingsResponseSchema = z.object({ openings: z.array(openingSchema) });
const unchangedSchema = z.object({ unchanged: z.literal(true) });

export type Opening = z.infer<typeof openingSchema>;

// openings が null なら、その鍵の生成は失敗した。鍵が null なら、返事が届かず鍵も分からない。
// pending は送ってから結果を残すまでの印。handmade は今は手で足した分が正という印。どちらも鍵と答えは消さずに持つ
const storedSchema = z.object({
  key: z.string().nullable(),
  openings: z.array(openingSchema).nullable(),
  pending: z.boolean().optional(),
  handmade: z.boolean().optional(),
});
type Stored = z.infer<typeof storedSchema>;

const PREFIX = "v2-openings:";
// 鍵の無い答え（画面を開いている間は読み直さない）
const keptInMemory = new Set<string>();

// 端末に残せなかった分。使えない時や満杯の時は、画面を開いている間だけここで使い回す
const unsaved = new Map<string, Stored | null>();

const readStored = (characterId: string): Stored | null => {
  // 満杯の端末は古い記録を返すので、残せなかった分を先に見る
  const kept = unsaved.get(characterId);
  if (kept !== undefined) return kept;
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
  const text = value && JSON.stringify(value);
  try {
    if (text) localStorage.setItem(PREFIX + characterId, text);
    else localStorage.removeItem(PREFIX + characterId);
    // 書けても読めない端末があるので、読み返せた時だけ端末に任せる
    if (localStorage.getItem(PREFIX + characterId) !== text) throw new Error("not saved");
    unsaved.delete(characterId);
  } catch {
    unsaved.set(characterId, value);
  }
};

class OpeningsLoadError extends Error {}

// 前の結果が分からない時は、鍵だけ確かめて作らせない
const knownKey = (stored: Stored): string =>
  stored.pending || stored.key === null ? OPENINGS_HOLD : stored.key;

const request = async (characterId: string, stored: Stored | null): Promise<Response | null> => {
  try {
    return await fetch(`/api/characters/${characterId}/openings`, {
      method: "POST",
      headers: stored ? { [OPENINGS_KNOWN_HEADER]: knownKey(stored) } : {},
    });
  } catch {
    return null;
  }
};

const reuse = (stored: Stored | null): Opening[] => {
  if (stored?.openings && !stored.handmade) return stored.openings;
  throw new OpeningsLoadError();
};

const refused = (
  characterId: string,
  saved: Stored | null,
  stored: Stored | null,
  response: Response,
): Opening[] => {
  const key = response.headers.get(OPENINGS_KEY_HEADER);
  // 鍵があるのは生成まで進んだ失敗
  if (key) writeStored(characterId, { key, openings: null });
  // 鍵の無い 5xx は作り始めたかもしれないので、印を残す
  else if (response.status >= 500) return reuse(stored);
  // 鍵の無い 4xx は model を呼んでいないので、送る前の記録に戻す
  else writeStored(characterId, saved);
  throw new OpeningsLoadError();
};

const accept = async (
  characterId: string,
  saved: Stored | null,
  stored: Stored | null,
  response: Response,
): Promise<Opening[]> => {
  const key = response.headers.get(OPENINGS_KEY_HEADER);
  // 途中で切れた本文も、形の崩れた答えと同じに扱う
  const body: unknown = await response.json().catch(() => null);
  if (unchangedSchema.safeParse(body).success) {
    // 鍵だけ確かめた時は資料が変わっているかもしれない。違えば失敗にして「もう一度」を待つ
    const openings = key === stored?.key ? stored.openings : null;
    writeStored(characterId, { key, openings });
    return reuse({ key, openings });
  }
  // 形の崩れた答えは「読み込めなかった」に倒す（黙って空にすると、用意が無い子と見分けがつかない）。
  const parsed = openingsResponseSchema.safeParse(body);
  if (!parsed.success) {
    if (key) writeStored(characterId, { key, openings: null });
    throw new OpeningsLoadError();
  }
  // 鍵が無いのは編集で足した始まり方で、残さない。前に作った分は残し、同じ資料へ戻っても作り直さない
  // その間に前の分を出すと、手で直す前の場面に戻って見える
  const kept = saved && { ...saved, handmade: true };
  writeStored(characterId, key ? { key, openings: parsed.data.openings } : kept);
  if (!key) keptInMemory.add(characterId);
  return parsed.data.openings;
};

// 古い鍵と答えは残したまま、取得中の印だけを足す
const marked = (saved: Stored | null): Stored => ({
  ...(saved ?? { key: null, openings: null }),
  pending: true,
});

const load = async (characterId: string, retry: boolean): Promise<Opening[]> => {
  const saved = readStored(characterId);
  // 「もう一度」は失敗だけを捨てる。ほかのタブで読めていればそれを使う
  const stored = retry && saved?.openings === null ? null : saved;
  // 圏外になったのが送る前か後かは、送る前の値でしか分からない
  const offline = navigator.onLine === false;
  // 作っている途中で画面が消えると答えも失敗も届かないので、送る前に印を残す
  writeStored(characterId, marked(saved));
  const response = await request(characterId, stored);
  if (!response) {
    // 圏外で送った分は届いていないので、印を残さない
    if (offline) writeStored(characterId, saved);
    return reuse(stored);
  }
  return response.ok
    ? accept(characterId, saved, stored, response)
    : refused(characterId, saved, stored, response);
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

// 知らないうちに費用が出ないよう、画面を開いただけでは作らせない。手で足した分か、前に作って端末に残した分だけを返し、記録は書き換えない
export const peekOpenings = async (characterId: string): Promise<Opening[]> => {
  const stored = readStored(characterId);
  const kept = stored?.openings && !stored.handmade ? stored.openings : [];
  const response = await request(characterId, { key: null, openings: null });
  if (!response) return kept;
  if (!response.ok) return [];
  const parsed = openingsResponseSchema.safeParse(await response.json().catch(() => null));
  if (parsed.success) return parsed.data.openings;
  return response.headers.get(OPENINGS_KEY_HEADER) === stored?.key ? kept : [];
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
  unsaved.clear();
  for (const key of Object.keys(localStorage)) {
    if (key.startsWith(PREFIX)) localStorage.removeItem(key);
  }
};
