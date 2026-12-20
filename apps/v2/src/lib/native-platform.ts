// アプリ（Capacitor）の中で本番の画面が動いている時だけ、ネイティブの部品を使う（#462）。
// ウェブ版や、部品の入っていない古いアプリでは false を返し、今までのウェブの作りへ倒す。
import { Capacitor } from "@capacitor/core";

export const nativePluginAvailable = (name: string): boolean =>
  typeof window !== "undefined" &&
  Capacitor.isNativePlatform() &&
  Capacitor.isPluginAvailable(name);
