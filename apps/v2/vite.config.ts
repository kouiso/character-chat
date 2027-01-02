import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { cloudflare } from "@cloudflare/vite-plugin";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

// 1 回の build で設定が何度も読まれる。画面と sw.js の印がずれんよう、同じプロセスでは使い回す。
process.env.V2_BUILD_ID ??= String(Date.now());
const buildId = process.env.V2_BUILD_ID;

// public/ の sw.js はそのまま写されるだけで版が変わらん。写した後の物へ版の印を書く。
const stampServiceWorker = (): Plugin => ({
  name: "stamp-service-worker",
  apply: "build",
  closeBundle() {
    if (this.environment.name !== "client") return;
    const { root, build } = this.environment.config;
    const file = resolve(root, build.outDir, "sw.js");
    const source = readFileSync(file, "utf8");
    if (!source.includes("__BUILD_ID__")) throw new Error("sw.js に版の印の置き場がありません");
    writeFileSync(file, source.replace("__BUILD_ID__", buildId));
  },
});

// 順序が重要: Start → React（Start のコード変換を React プラグインより先に通す）。
// POST /api/chat/$id は src/routes/api/chat/$id.ts の server.handlers（Start のサーバルート）。
export default defineConfig({
  define: { __APP_BUILD_ID__: JSON.stringify(buildId) },
  plugins: [
    cloudflare({
      viteEnvironment: { name: "ssr" },
      persistState: { path: process.env.V2_LOCAL_PERSIST_ROOT ?? "../../.wrangler/state" },
      // Workers AI・Vectorize は手元に偽物が無く、remote 指定の環境（rag・staging）を vite dev / preview で
      // 起こすと Cloudflare の本物へつなぎに行く（資格情報が要り、本番の資源へ触る）。build と deploy には効かん。
      // 本物で試す時だけ、シェルで V2_REMOTE_BINDINGS=1 を付けて有効にする（.env では効かん）。
      remoteBindings: process.env.V2_REMOTE_BINDINGS === "1",
    }),
    tanstackStart({
      router: {
        codeSplittingOptions: {
          // 圏外の復帰先も初回表示済みとは限らないため、画面遷移に追加JS取得を要求しない。
          defaultBehavior: [],
        },
      },
    }),
    viteReact(),
    stampServiceWorker(),
  ],
  environments: {
    ssr: {
      build: {
        rollupOptions: {
          // Worker を 1 本にまとめる。分けると turn-store と @v2/db の塊が互いを読み合い、
          // summary-store の v2MessageTable が未定義のまま評価されて Worker が起動時に落ちる。
          output: { codeSplitting: false },
        },
      },
    },
  },
});
