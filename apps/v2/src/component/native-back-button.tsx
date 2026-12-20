// アプリ（Capacitor）の Android の戻る操作（#462 段階 4）。
// 部品の既定は「戻れる時だけ WebView を戻す」で、最初の画面では何も起きずアプリが閉じられない。
// 戻れる時は画面の履歴を戻し、戻れない時はアプリを畳む。ウェブ版では何もしない。
// 戻れるかは WebView の履歴でなく画面の行き来（TanStack Router）の履歴で見る。WebView の履歴に
// 同梱の最初の画面が残っていると、本番の最初の画面から最初の画面へ戻ってしまうため。
import { App } from "@capacitor/app";
import { useRouter } from "@tanstack/react-router";
import { useEffect } from "react";

import { nativePluginAvailable } from "../lib/native-platform";

export const NativeBackButton = () => {
  const router = useRouter();
  useEffect(() => {
    if (!nativePluginAvailable("App")) return;
    let disposed = false;
    let remove: (() => void) | null = null;
    void App.addListener("backButton", () => {
      if (router.history.canGoBack()) router.history.back();
      else void App.minimizeApp();
    }).then((handle) => {
      // 登録が終わる前に外れた時は、ここで外す（知らせが残ると戻る操作を二重に受ける）。
      if (disposed) void handle.remove();
      else remove = () => void handle.remove();
    });
    return () => {
      disposed = true;
      remove?.();
    };
  }, [router]);
  return null;
};
