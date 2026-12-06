// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { sep } from "node:path";
import { fileURLToPath } from "node:url";

import { beforeEach, describe, expect, it, vi } from "vitest";

import type { WorkerEntryEnv } from "./worker";

const startFetch = vi.hoisted(() => vi.fn<(request: Request) => Promise<Response>>());

vi.mock("@tanstack/react-start/server-entry", () => ({ default: { fetch: startFetch } }));
vi.mock("./server/chat-room", () => ({ ChatRoom: class {} }));
vi.mock("./server/proactive-scheduler", () => ({ ProactiveScheduler: class {} }));

const { default: worker } = await import("./worker");
const { unstable_readConfig: readWranglerConfig } = await import("wrangler");

const credentials = { BASIC_AUTH_USERNAME: "reader", BASIC_AUTH_PASSWORD: "test-only-pass" };
const authorization = `Basic ${Buffer.from("reader:test-only-pass").toString("base64")}`;

const createEnv = (assetStatus = 404, settings: Record<string, string> = credentials) => {
  const assetFetch = vi.fn(
    async () => new Response(assetStatus === 404 ? null : "asset", { status: assetStatus }),
  );
  return {
    env: { ...settings, ASSETS: { fetch: assetFetch } } satisfies WorkerEntryEnv,
    assetFetch,
  };
};

const call = (request: Request, env: WorkerEntryEnv): Promise<Response> =>
  worker.fetch(request, env);

beforeEach(() => {
  startFetch.mockReset();
  startFetch.mockResolvedValue(new Response("app", { headers: { "cache-control": "public" } }));
});

const UNAUTHENTICATED_PROBES = [
  ["GET", "/"],
  ["GET", "/chat/example"],
  ["GET", "/assets/main.js"],
  ["HEAD", "/assets/main.js"],
  ["GET", "/api/health"],
  ["GET", "/api/currency"],
  ["POST", "/api/currency/login-bonus"],
  ["POST", "/api/currency/ad-reward"],
  ["GET", "/api/currency/daily-pass"],
  ["POST", "/api/currency/daily-pass"],
  ["GET", "/api/plan"],
  ["POST", "/api/plan"],
  ["POST", "/api/plan/cancel"],
  ["DELETE", "/api/chat/example/memory"],
  ["GET", "/api/chat/example/history?conversationId=c1"],
  ["GET", "/api/chat/example/ledger?conversationId=c1"],
  ["PATCH", "/api/chat/example/ledger"],
  ["POST", "/api/chat/example"],
  ["POST", "/api/chat/example/images"],
  ["POST", "/api/chat/example/comic"],
  ["POST", "/api/chat/example/video"],
  ["GET", "/api/chat/example/video?generationId=x"],
  ["OPTIONS", "/api/chat/example"],
  ["GET", "/api/media/message-1"],
  ["GET", "/api/characters"],
  ["POST", "/api/characters/draft"],
  ["GET", "/api/characters/example"],
  ["GET", "/api/characters/example/avatar"],
  ["GET", "/characters/example"],
  ["GET", "/characters/new"],
  ["POST", "/api/characters/example/restore"],
  ["GET", "/api/characters/example/versions"],
  ["GET", "/api/characters/example/versions/1"],
  ["GET", "/api/characters/example/versions/1/avatar"],
  ["GET", "/characters/example/versions"],
  ["GET", "/api/proactive/characters/example/settings"],
  ["GET", "/api/proactive/enabled"],
  ["GET", "/notifications"],
  ["GET", "/api/push/vapid-key"],
  ["POST", "/api/push/subscriptions"],
  ["GET", "/api/groups"],
  ["POST", "/api/groups"],
  ["GET", "/api/groups/example/messages"],
  ["POST", "/api/groups/example/messages"],
  ["POST", "/api/admin/legacy-migration"],
  ["POST", "/api/admin/failure-drill"],
  ["GET", "/api/admin/character-check"],
  ["GET", "/api/admin/image-check"],
  ["POST", "/api/admin/memory-reindex"],
  ["GET", "/api/settings"],
  ["PUT", "/api/settings"],
  ["GET", "/api/chat/example/branch?conversationId=c1"],
  ["POST", "/api/chat/example/branch"],
  ["POST", "/api/chat/example/suggest"],
  ["POST", "/api/chat/example/branch-options"],
  ["GET", "/api/chat/example/marks?conversationId=c1"],
  ["POST", "/api/chat/example/marks"],
  ["GET", "/api/chat/example/events?conversationId=c1&requestId=r1"],
  ["POST", "/api/chat/example/stop"],
  ["GET", "/api/chat/example/turn?conversationId=c1"],
  ["POST", "/api/chat/example/withdraw"],
  ["GET", "/api/characters/example/publish"],
  ["PUT", "/api/characters/example/publish"],
  ["DELETE", "/api/characters/example/publish"],
  ["GET", "/api/characters/example/voice"],
  ["PUT", "/api/characters/example/voice"],
  ["PUT", "/api/characters/example/keep"],
  ["DELETE", "/api/characters/example/keep"],
  ["POST", "/api/tts"],
  ["GET", "/api/voice-call/quota"],
  ["POST", "/api/voice-call/quota"],
  ["GET", "/api/stories"],
  ["POST", "/api/stories"],
  ["GET", "/api/stories/example"],
  ["PUT", "/api/stories/example"],
  ["DELETE", "/api/stories/example"],
  ["POST", "/api/stories/example/chapters"],
  ["PUT", "/api/stories/example/chapters/c1"],
  ["DELETE", "/api/stories/example/chapters/c1"],
  ["POST", "/api/stories/example/chapters/reorder"],
  ["POST", "/api/stories/example/chapters/c1/illustration"],
  ["POST", "/api/stories/example/chapters/c1/comic"],
  ["GET", "/api/stories/example/foreshadows"],
  ["POST", "/api/stories/example/foreshadows"],
  ["GET", "/api/stories/example/foreshadows/f1"],
  ["PUT", "/api/stories/example/foreshadows/f1"],
  ["DELETE", "/api/stories/example/foreshadows/f1"],
  ["GET", "/api/stories/example/foreshadows/f1/unlock?conversationId=c1"],
  ["POST", "/api/stories/example/foreshadows/f1/unlock"],
  ["DELETE", "/api/stories/example/foreshadows/f1/unlock"],
  ["POST", "/api/stories/example/chapters/c1/video"],
  ["GET", "/api/stories/example/chapters/c1/video"],
  ["GET", "/api/chapter-media/c1"],
  ["GET", "/api/chapter-media/c1?panel=0"],
  ["GET", "/api/chapter-video/c1"],
  ["GET", "/stories"],
  ["GET", "/stories/example"],
  ["GET", "/stories/example/read"],
  ["GET", "/groups"],
  ["GET", "/groups/example"],
  ["GET", "/api/catalog"],
  ["GET", "/catalog"],
  ["GET", "/api/catalog/example"],
  ["POST", "/api/catalog/example/fork"],
  ["GET", "/api/catalog/example/reactions"],
  ["POST", "/api/catalog/example/like"],
  ["POST", "/api/catalog/example/follow"],
  ["GET", "/api/follows"],
  ["GET", "/api/catalog/example/comments"],
  ["POST", "/api/catalog/example/comments"],
  ["DELETE", "/api/catalog/example/comments/c1"],
  ["POST", "/api/catalog/example/tip"],
  ["GET", "/api/board"],
  ["POST", "/api/board"],
  ["DELETE", "/api/board/p1"],
  ["GET", "/board"],
  ["GET", "/api/revenue"],
  ["POST", "/api/revenue/aggregate"],
  ["GET", "/revenue"],
  ["GET", "/api/characters/example/memories"],
  ["POST", "/api/characters/example/memories"],
  ["PATCH", "/api/characters/example/memories"],
  ["DELETE", "/api/characters/example/memories"],
  ["POST", "/api/characters/example/memories/restore"],
  ["GET", "/api/characters/example/memories/learned"],
  ["GET", "/chat/example/memory"],
  ["GET", "/chat/example/album"],
  ["GET", "/chat/example/documents"],
  ["GET", "/api/characters/example/documents"],
  ["POST", "/api/characters/example/documents"],
  ["PATCH", "/api/characters/example/documents/doc-1"],
  ["DELETE", "/api/characters/example/documents/doc-1"],
  ["GET", "/clips"],
  ["GET", "/clips/new"],
  ["GET", "/create"],
  ["GET", "/album"],
  ["GET", "/my"],
  ["GET", "/settings"],
  ["GET", "/api/clips"],
  ["GET", "/api/clip-media/example"],
  ["GET", "/api/clips/example"],
  ["POST", "/api/clips/example/play"],
] as const;

// routes/ のファイル名と URL を区切りごとに突き合わせる（$id は任意の 1 区切り、末尾 _ は入れ子を外す印、index は親）。
const routeMatches = (file: string, path: string): boolean => {
  const routeSegments = file
    .replace(/\.tsx?$/, "")
    .split("/")
    .filter((segment) => segment !== "index")
    .map((segment) => segment.replace(/_$/, ""));
  const pathSegments = path.split("/").filter(Boolean);
  return (
    routeSegments.length === pathSegments.length &&
    routeSegments.every(
      (segment, index) => segment.startsWith("$") || segment === pathSegments[index],
    )
  );
};

describe("Worker 入口の BASIC 認証", () => {
  // 経路を足して確認表へ足し忘れると、その経路の認証は試験されんまま出る。
  it("routes/ の全ファイルが認証なしの確認表に載っとる", () => {
    const routesDir = fileURLToPath(new URL("./routes", import.meta.url));
    const files = readdirSync(routesDir, { recursive: true, encoding: "utf8" })
      .map((file) => file.split(sep).join("/"))
      .filter((file) => /\.tsx?$/.test(file) && !file.endsWith("__root.tsx"));
    expect(files.length).toBeGreaterThan(0);
    const probed = UNAUTHENTICATED_PROBES.map(([, path]) => path.split("?")[0]);
    const missing = files.filter((file) => !probed.some((path) => routeMatches(file, path)));
    expect(missing).toEqual([]);
  });

  it.each(UNAUTHENTICATED_PROBES)(
    "%s %s は認証なしだと静的ファイルにもアプリにも渡さない",
    async (method, path) => {
      const { env, assetFetch } = createEnv(200);
      const response = await call(new Request(`https://example.com${path}`, { method }), env);
      expect(response.status).toBe(401);
      expect(await response.text()).toBe("");
      expect(assetFetch).not.toHaveBeenCalled();
      expect(startFetch).not.toHaveBeenCalled();
    },
  );

  it("誤ったパスワードでは通さない", async () => {
    const { env, assetFetch } = createEnv(200);
    const wrong = `Basic ${Buffer.from("reader:wrong").toString("base64")}`;
    const response = await call(
      new Request("https://example.com/", { headers: { authorization: wrong } }),
      env,
    );
    expect(response.status).toBe(401);
    expect(assetFetch).not.toHaveBeenCalled();
    expect(startFetch).not.toHaveBeenCalled();
  });

  it("認証情報が未設定なら 503 で閉じる", async () => {
    const { env, assetFetch } = createEnv(200, {});
    const response = await call(
      new Request("https://example.com/", { headers: { authorization } }),
      env,
    );
    expect(response.status).toBe(503);
    expect(assetFetch).not.toHaveBeenCalled();
    expect(startFetch).not.toHaveBeenCalled();
  });

  it("認証済みのハッシュ資産は端末の長期キャッシュへ置かせる", async () => {
    const { env } = createEnv(200);
    const response = await call(
      new Request("https://example.com/assets/main.js", { headers: { authorization } }),
      env,
    );
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("asset");
    expect(response.headers.get("cache-control")).toBe("private, max-age=31536000, immutable");
    expect(startFetch).not.toHaveBeenCalled();
  });

  it("ハッシュ付きでない静的ファイルは ETag 再検証の no-cache にする", async () => {
    const { env } = createEnv(200);
    const response = await call(
      new Request("https://example.com/sw.js", { headers: { authorization } }),
      env,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-cache");
    expect(startFetch).not.toHaveBeenCalled();
  });

  it("認証済みで静的ファイルが無ければアプリへ渡す", async () => {
    const { env } = createEnv(404);
    const response = await call(
      new Request("https://example.com/chat/example", { headers: { authorization } }),
      env,
    );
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
        headers: { authorization },
        body: "{}",
      }),
      env,
    );
    expect(assetFetch).not.toHaveBeenCalled();
    expect(startFetch).toHaveBeenCalledOnce();
  });

  it("静的ファイルも Worker を先に通す設定になっている", () => {
    // run_worker_first が外れると、静的ファイルは Worker を通らずに配信され認証を素通りする。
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

  it("staging でも認証情報が未設定なら 503 で閉じる", async () => {
    // staging も secrets.required で deploy 時に止まるが、出した後に secret を消された時は入口で閉じる。
    const { env, assetFetch } = createEnv(200, { APP_ENV: "staging" });
    const response = await call(
      new Request("https://example.com/assets/main.js", { headers: { authorization } }),
      env,
    );
    expect(response.status).toBe(503);
    expect(await response.text()).toBe("");
    expect(assetFetch).not.toHaveBeenCalled();
    expect(startFetch).not.toHaveBeenCalled();
  });

  it("V2_CF_ACCESS=1 なら認証ヘッダが無くてもアプリへ渡す", async () => {
    // 本番は Cloudflare Access が入口で認証するので、Basic 認証は二重になって外す。
    const { env, assetFetch } = createEnv(404, { V2_CF_ACCESS: "1" });
    const response = await call(new Request("https://example.com/chat/example"), env);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("app");
    expect(startFetch).toHaveBeenCalledOnce();
    assetFetch.mockClear();
  });

  it("V2_CF_ACCESS=1 でも Basic 認証を付けた要求はそのまま通る", async () => {
    const { env } = createEnv(200, { V2_CF_ACCESS: "1", ...credentials });
    const response = await call(
      new Request("https://example.com/assets/main.js", { headers: { authorization } }),
      env,
    );
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("asset");
  });

  it("アプリが例外を投げても中身を出さず 500 を返す", async () => {
    const { env } = createEnv(404);
    startFetch.mockRejectedValue(new Error("secret detail"));
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const response = await call(
      new Request("https://example.com/", { headers: { authorization } }),
      env,
    );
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
  it("HTTP を受ける入口は認証つきの fetch だけ", () => {
    // queue は Cloudflare の Queue からしか呼ばれん。scheduled/email 等を足すなら認証の要否を見直す。
    expect(Object.keys(worker).sort()).toEqual(["fetch", "queue"]);
  });

  it("queue は記憶の consumer だけへ渡し、アプリの fetch は通さん", async () => {
    const { consumeMemoryJobs } = await import("./server/memory-queue");
    expect(worker.queue).toBe(consumeMemoryJobs);
  });
});
