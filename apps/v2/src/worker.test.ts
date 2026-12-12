// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { beforeEach, describe, expect, it, vi } from "vitest";

import type { WorkerEntryEnv } from "./worker";

const startFetch = vi.hoisted(() => vi.fn<(request: Request) => Promise<Response>>());

vi.mock("@tanstack/react-start/server-entry", () => ({ default: { fetch: startFetch } }));
vi.mock("./server/chat-room", () => ({ ChatRoom: class {} }));
vi.mock("./server/proactive-scheduler", () => ({ ProactiveScheduler: class {} }));

const { default: worker } = await import("./worker");
const { unstable_readConfig: readWranglerConfig } = await import("wrangler");

const createEnv = (assetStatus = 404) => {
  const assetFetch = vi.fn(
    async () => new Response(assetStatus === 404 ? null : "asset", { status: assetStatus }),
  );
  return {
    env: { ASSETS: { fetch: assetFetch } } satisfies WorkerEntryEnv,
    assetFetch,
  };
};

const call = (request: Request, env: WorkerEntryEnv): Promise<Response> =>
  worker.fetch(request, env);

beforeEach(() => {
  startFetch.mockReset();
  startFetch.mockResolvedValue(new Response("app", { headers: { "cache-control": "public" } }));
});

describe("Worker 入口", () => {
  it("アプリ自身は認証を求めず、認証ヘッダが無くてもアプリへ渡す", async () => {
    // ログインは入口の Cloudflare Access に一本化した（#461）。アプリが 401 を返すと Access 越しでも開けん。
    const { env } = createEnv(404);
    const response = await call(new Request("https://example.com/chat/example"), env);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("app");
    expect(startFetch).toHaveBeenCalledOnce();
  });

  it("アプリのログイン受け渡し口は静的ファイルやアプリへ回さず、その場で答える", async () => {
    // state も鍵も無い要求なので受け渡し口が 400 で断る（中身は native-handoff.test.ts）。
    const { env, assetFetch } = createEnv(200);
    const response = await call(new Request("https://example.com/native/handoff"), env);
    expect(response.status).toBe(400);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(assetFetch).not.toHaveBeenCalled();
    expect(startFetch).not.toHaveBeenCalled();
  });

  it("ハッシュ資産は端末の長期キャッシュへ置かせる", async () => {
    const { env } = createEnv(200);
    const response = await call(new Request("https://example.com/assets/main.js"), env);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("asset");
    expect(response.headers.get("cache-control")).toBe("private, max-age=31536000, immutable");
    expect(startFetch).not.toHaveBeenCalled();
  });

  it("ハッシュ付きでない静的ファイルは ETag 再検証の no-cache にする", async () => {
    const { env } = createEnv(200);
    const response = await call(new Request("https://example.com/sw.js"), env);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-cache");
    expect(startFetch).not.toHaveBeenCalled();
  });

  it("静的ファイルが無ければアプリへ渡す", async () => {
    const { env } = createEnv(404);
    const response = await call(new Request("https://example.com/chat/example"), env);
    expect(await response.text()).toBe("app");
    // ハンドラが cache-control を名乗った時は public を private へ倒した形で残る。
    expect(response.headers.get("cache-control")).toBe("private");
    expect(startFetch).toHaveBeenCalledOnce();
  });

  it("POST は静的ファイルを見ずにアプリへ渡す", async () => {
    const { env, assetFetch } = createEnv(200);
    await call(
      new Request("https://example.com/api/chat/example", {
        method: "POST",
        body: "{}",
      }),
      env,
    );
    expect(assetFetch).not.toHaveBeenCalled();
    expect(startFetch).toHaveBeenCalledOnce();
  });

  it("静的ファイルも Worker を先に通す設定になっている", () => {
    // run_worker_first が外れると、静的ファイルは Worker を通らず私用キャッシュの指定が付かん。
    const source = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8");
    const config = JSON.parse(source.replace(/^\s*\/\/.*$/gm, "")) as {
      assets?: { run_worker_first?: unknown };
      env?: Record<string, { assets?: { run_worker_first?: unknown } }>;
    };
    expect(config.assets?.run_worker_first).toBe(true);
    for (const environment of Object.values(config.env ?? {})) {
      if (environment.assets) expect(environment.assets.run_worker_first).toBe(true);
    }
  });

  it.each([
    ["rag", "character-chat"],
    ["staging", "character-chat-staging"],
  ])("env.%s も wrangler が解決した結果で静的ファイルを Worker に先に通す", (name, workerName) => {
    // env 側に assets が無いと top-level を継承するので、生の JSON では確かめきれん。
    // deploy と同じ解決を通した結果で見る。
    const resolved = readWranglerConfig({
      config: fileURLToPath(new URL("../wrangler.jsonc", import.meta.url)),
      env: name,
    });
    expect(resolved.name).toBe(workerName);
    expect(resolved.assets?.run_worker_first).toBe(true);
    // 独自ドメイン未接続の間は workers.dev で届ける。preview URL は閉じたまま。
    expect(resolved.workers_dev).toBe(true);
    expect(resolved.preview_urls).toBe(false);
  });

  it("アプリが例外を投げても中身を出さず 500 を返す", async () => {
    const { env } = createEnv(404);
    startFetch.mockRejectedValue(new Error("secret detail"));
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const response = await call(new Request("https://example.com/"), env);
    expect(response.status).toBe(500);
    expect(await response.text()).toBe("");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(errors.mock.calls.map((args) => JSON.parse(String(args[0])))).toEqual([
      { event: "worker_request_failed", level: "error", method: "GET", reason: "unexpected:Error" },
    ]);
    expect(JSON.stringify(errors.mock.calls)).not.toContain("secret detail");
    errors.mockRestore();
  });
});

describe("Worker の HTTP 以外の入口", () => {
  it("HTTP を受ける入口は fetch だけ", () => {
    // queue は Cloudflare の Queue からしか呼ばれん。scheduled/email 等を足すなら入口の守りを見直す。
    expect(Object.keys(worker).sort()).toEqual(["fetch", "queue"]);
  });

  it("queue は記憶の consumer だけへ渡し、アプリの fetch は通さん", async () => {
    const { consumeMemoryJobs } = await import("./server/memory-queue");
    expect(worker.queue).toBe(consumeMemoryJobs);
  });
});
