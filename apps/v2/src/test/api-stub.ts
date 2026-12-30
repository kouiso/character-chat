// 画面の試験で fetch を差し替える。鍵は「METHOD 道の一部」で、上から順に当てる。
import { vi } from "vitest";

type Reply = unknown | ((url: string, init?: RequestInit) => Response | Promise<Response>);
export type Routes = readonly (readonly [string, Reply])[];

export const stubApi = (routes: Routes) => {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const key = `${init?.method ?? "GET"} ${url}`;
    const hit = routes.find(([part]) => key.includes(part));
    // 書き忘れた道は 404 にして、試験が黙って通らんようにする
    if (!hit) return Response.json({ message: `stub に無い道: ${key}` }, { status: 404 });
    const reply = hit[1];
    return typeof reply === "function" ? await reply(url, init) : Response.json(reply);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
};

/** いつまでも返らない（読み込み中・保存中の状態） */
export const pending = () => new Promise<Response>(() => {});
/** 圏外 */
export const offline = () => Promise.reject(new TypeError("Failed to fetch"));
export const failed =
  (status = 500) =>
  () =>
    Response.json({ message: "失敗" }, { status });
