import type { CapacitorConfig } from "@capacitor/cli";

// アプリは本番の Worker の画面をそのまま読む（#462 の A 案）。画面を同梱すると SSR と相対パスの API 呼び出しを作り替えることになるため。
// server.url 以外の場所（Cloudflare Access のログイン画面など）へ移る時は、Capacitor の既定で外のブラウザが開く。
// Google は WebView の中のログインを止めるので、この既定の動きを変えない（allowNavigation を足さない）。
const config: CapacitorConfig = {
  appId: "com.kouiso.characterchat",
  appName: "character-chat",
  webDir: "native-shell",
  server: {
    url: "https://character-chat.kouiso.workers.dev",
  },
};

export default config;
