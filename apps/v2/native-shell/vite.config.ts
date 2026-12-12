import { defineConfig } from "vite";

// アプリに同梱する最初の画面（native-shell）だけを作る。本番の Worker の作りとは別物で、
// Cloudflare や TanStack Start のプラグインは要らん。cap sync の前に作っておく（doc/v2/native-app.md）。
export default defineConfig({
  root: import.meta.dirname,
  // アプリの中では https://localhost や capacitor://localhost から読まれるので、相対の道にする。
  base: "./",
  build: { outDir: "dist", emptyOutDir: true },
});
