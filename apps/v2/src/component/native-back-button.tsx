// アプリ（Capacitor）の Android の戻る操作（#462 段階 4）。
// 部品の既定は「戻れる時だけ WebView を戻す」で、最初の画面では何も起きずアプリが閉じられない。
// 戻れる時は画面の履歴を戻し、戻れない時はアプリを畳む。ウェブ版では何もしない。
import { App } from "@capacitor/app";
import { useEffect } from "react";

import { nativePluginAvailable } from "../lib/native-platform";

export const NativeBackButton = () => {
  useEffect(() => {
    if (!nativePluginAvailable("App")) return;
    let disposed = false;
    let remove: (() => void) | null = null;
    void App.addListener("backButton", ({ canGoBack }) => {
      if (canGoBack) window.history.back();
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
  }, []);
  return null;
};
