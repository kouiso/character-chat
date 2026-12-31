// native-shell/index.html の入口。Capacitor の部品を launcher.ts の手順へつなぐだけ。

import { App } from "@capacitor/app";
import { Browser } from "@capacitor/browser";
import { Capacitor, CapacitorCookies } from "@capacitor/core";

import { ACCESS_COOKIE } from "../lib/native-handoff-protocol";
import { createLauncher, type LauncherView } from "./launcher";
import { pendingHandoffStore } from "./pending-handoff-store";

// capacitor.config.ts の server.allowNavigation と同じホスト。
const APP_ORIGIN = "https://character-chat.kouiso.workers.dev";
// 印の中身は端末の保存先に置かず、いつまで使えるかだけ覚えておく。
const SESSION_EXPIRY_KEY = "native-handoff-session-expiry";
// iOS の setCookie は WKWebView の Cookie へ写し終わる前に返る。すぐ移ると最初の要求に印が乗らず、
// Access のログイン画面へ回されて外のブラウザが開くので、写し終わるのを少し待つ。
const IOS_COOKIE_SYNC_WAIT_MS = 500;
// 印の期限を過ぎても Cookie を残す長さ。
const COOKIE_GRACE_MS = 7 * 24 * 60 * 60 * 1000;

const isIos = Capacitor.getPlatform() === "ios";

// 本番の画面へ移る途中（entering）は起動の絵と同じ印だけを見せる。ログイン済みなのに
// ログインの文やボタンが一瞬見えるのを防ぐため。
const screens: Record<LauncherView, { message: string; action: string } | undefined> = {
  waiting: {
    message: "ブラウザでログインして「アプリにログインする」を押すと、ここへ戻ってきます。",
    action: "ブラウザを開き直す",
  },
  failed: {
    message: "ログインを受け取れませんでした。もう一度お試しください。",
    action: "ログインする",
  },
  entering: undefined,
  stuck: {
    message: "時間がかかっています。開かない時は、ログインし直してください。",
    action: "ログインし直す",
  },
};

const status = document.querySelector<HTMLParagraphElement>("#status");
const retry = document.querySelector<HTMLButtonElement>("#retry");
let currentView: LauncherView | undefined;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const launcher = createLauncher({
  origin: APP_ORIGIN,
  now: () => Date.now(),
  store: pendingHandoffStore,
  readSessionExpiry: () => {
    const value = Number(localStorage.getItem(SESSION_EXPIRY_KEY));
    return Number.isFinite(value) && value > 0 ? value : undefined;
  },
  writeSessionExpiry: (expiresAt) => localStorage.setItem(SESSION_EXPIRY_KEY, String(expiresAt)),
  forgetSession: () => localStorage.removeItem(SESSION_EXPIRY_KEY),
  openBrowser: (url) => Browser.open({ url }),
  // Android は戻り先へ移った時点で外のブラウザが片付く。そこで閉じると開き直してしまう。
  closeBrowser: () => (isIos ? Browser.close() : Promise.resolve()),
  setAccessCookie: async (token, expiresAt) => {
    await CapacitorCookies.setCookie({
      url: APP_ORIGIN,
      key: ACCESS_COOKIE,
      value: token,
      path: "/",
      // 印の期限ちょうどで Cookie を消すと、本番の画面が期限切れを読めず、最初の画面へ戻せない
      // （native-session-guard）。期限切れの印は Access が自分で断るので、Cookie は少し長く残す。
      // 期限を付けないと、アプリを開き直した時に Cookie が消えて Access のログインへ回される。
      expires: new Date(expiresAt + COOKIE_GRACE_MS).toUTCString(),
    });
    if (isIos) await wait(IOS_COOKIE_SYNC_WAIT_MS);
  },
  // 戻る操作でこの画面へ戻らんよう、履歴を置き換えて進む。
  enterApp: () => window.location.replace(APP_ORIGIN),
  after: (ms, task) => void setTimeout(task, ms),
  show: (view) => {
    currentView = view;
    const screen = screens[view];
    if (status) status.textContent = screen?.message ?? "";
    if (retry) {
      retry.textContent = screen?.action ?? "";
      retry.hidden = !screen;
    }
  },
});

// 待っている間は同じ依頼で開き直す。それ以外（失敗・本番へ移れんかった）は新しい依頼でやり直す。
// 続けて押されると依頼が二つでき、ブラウザに出ている方の戻りが受け取れなくなるので、終わるまで押せなくする。
retry?.addEventListener("click", () => {
  retry.disabled = true;
  const action = currentView === "waiting" ? launcher.resume() : launcher.begin();
  void action.finally(() => {
    retry.disabled = false;
  });
});

// アプリが動いている間に戻ってきた時はこちら、畳まれた後に戻ってきた時は getLaunchUrl で受ける。
// 同じ戻りが両方から届いても、launcher が一度だけ受け取る。
void App.addListener("appUrlOpen", ({ url }) => void launcher.receive(url));
void App.addListener("pause", launcher.movedToBackground);
void App.addListener("resume", launcher.returnedToForeground);
void App.getLaunchUrl().then((launch) => launcher.start(launch?.url));
