// アプリ（Capacitor）の中で Access のログインが切れる前に、同梱の最初の画面へ戻してログインをやり直す（#462）。
// 切れたまま本番の画面を動かすと、Access のログイン画面へ移ろうとして外のブラウザが開き、
// アプリの画面は止まったまま残る。最初の画面は期限切れを見ると、自分で受け渡しをやり直す。
// ウェブ版では何もしない。
import { App } from "@capacitor/app";
import { Capacitor } from "@capacitor/core";
import { useEffect } from "react";

import { nativePluginAvailable } from "../lib/native-platform";
import {
  ACCESS_COOKIE,
  readTokenExpiry,
  SESSION_EXPIRY_MARGIN_MS,
} from "../lib/native-handoff-protocol";

// 開いたままの間に切れるのに備えて見る間隔。余白（1 分）より短くし、見落とさんようにする。
export const SESSION_CHECK_INTERVAL_MS = 15 * 1000;

// 同梱の最初の画面の場所。Capacitor が画面へ入れる WEBVIEW_SERVER_URL を先に使い、
// 無い時は Capacitor 8 の既定（Android は https、iOS は capacitor の localhost）に倒す。
const shellUrl = (platform: string): string => {
  const injected: unknown = Reflect.get(window, "WEBVIEW_SERVER_URL");
  if (typeof injected === "string" && injected) return `${injected.replace(/\/$/, "")}/`;
  return platform === "ios" ? "capacitor://localhost/" : "https://localhost/";
};

export const readAccessCookie = (cookie: string): string | undefined =>
  cookie
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${ACCESS_COOKIE}=`))
    ?.slice(ACCESS_COOKIE.length + 1);

// 印が読めない時（Access が自分で置いた HttpOnly の Cookie など）は判断できんので、何もしない。
export const accessSessionEnded = (cookie: string, now: number): boolean => {
  const token = readAccessCookie(cookie);
  if (!token) return false;
  const expiresAt = readTokenExpiry(token);
  return expiresAt !== undefined && expiresAt - SESSION_EXPIRY_MARGIN_MS <= now;
};

const replaceLocation = (url: string) => window.location.replace(url);

// leave は試験で移り先を受け取るためだけの差し込み口。
export const NativeSessionGuard = ({
  leave = replaceLocation,
}: {
  leave?: (url: string) => void;
}) => {
  useEffect(() => {
    if (!nativePluginAvailable("App")) return;
    let left = false;
    const check = () => {
      if (left || !accessSessionEnded(document.cookie, Date.now())) return;
      left = true;
      leave(shellUrl(Capacitor.getPlatform()));
    };
    check();
    const timer = setInterval(check, SESSION_CHECK_INTERVAL_MS);
    let disposed = false;
    let remove: (() => void) | null = null;
    // 畳んでいる間は時計が止まるので、戻った時にも見る。
    void App.addListener("resume", check).then((handle) => {
      if (disposed) void handle.remove();
      else remove = () => void handle.remove();
    });
    return () => {
      disposed = true;
      clearInterval(timer);
      remove?.();
    };
  }, [leave]);
  return null;
};
