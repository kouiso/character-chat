import type { CapacitorConfig } from "@capacitor/cli";

// アプリは同梱の最初の画面（native-shell）で Cloudflare Access の印を受け取り、本番の Worker の画面へ進む（#462 の A 案）。
// 本番の画面を同梱すると SSR と相対パスの API 呼び出しを作り替えることになるため、画面そのものは同梱しない。
// allowNavigation は本番のホストだけ。Access のログイン画面（Google を含む）は外のブラウザで開く既定の動きのまま残す。
// Google は WebView の中のログインを止めるので、Access のホストや Google をここへ足さない。
const config: CapacitorConfig = {
  appId: "com.kouiso.characterchat",
  appName: "character-chat",
  webDir: "native-shell/dist",
  server: {
    allowNavigation: ["character-chat.kouiso.workers.dev"],
  },
};

export default config;
