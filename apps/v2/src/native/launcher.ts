// アプリを開いた時の最初の画面（native-shell）の流れ（#462）。
// 印がまだ使える間は本番の画面へ進み、無ければ外のブラウザで受け渡しを頼む。
// Capacitor の部品は main.ts から渡し、ここは手順だけにしてテストで確かめる。

import {
  readTokenExpiry,
  SESSION_EXPIRY_MARGIN_MS as EXPIRY_MARGIN_MS,
} from "../lib/native-handoff-protocol";
import { createHandoff, openToken, readCallback } from "./handoff-client";
import type { PendingHandoffStore } from "./pending-handoff-store";

// 依頼は 10 分で捨てる。古い依頼の秘密鍵を持ち続ける理由が無いため。
const PENDING_LIFETIME_MS = 10 * 60 * 1000;

// entering は本番の画面へ移る途中。Access が印を受け付けずに移れんかった時も、この画面に残って
// やり直せるよう、ボタンを出したままにする。
export type LauncherView = "waiting" | "failed" | "entering";

export type LauncherDeps = {
  origin: string;
  now: () => number;
  store: PendingHandoffStore;
  readSessionExpiry: () => number | undefined;
  writeSessionExpiry: (expiresAt: number) => void;
  forgetSession: () => void;
  openBrowser: (url: string) => Promise<void>;
  closeBrowser: () => Promise<void>;
  setAccessCookie: (token: string, expiresAt: number) => Promise<void>;
  enterApp: () => void;
  show: (view: LauncherView) => void;
};

// ignored は「受け渡しの戻りではない、自分の依頼への戻りではない、既に受け取った」。
// 他のアプリや古い起動 URL が送ってくる戻りで、進行中のログインを邪魔せんよう失敗とは分ける。
type ReceiveResult = "entered" | "ignored" | "failed";

export const createLauncher = (deps: LauncherDeps) => {
  // 起動時は同じ戻りが起動 URL とイベントの両方から届き、Android ではアプリを作り直した時に
  // 起動の処理と戻りの受け取りが同時に走る。一つずつ順に処理し、依頼の上書きや二重の受け取りを防ぐ。
  let queue: Promise<unknown> = Promise.resolve();
  const handledUrls = new Set<string>();
  // 戻りのイベントが起動の処理より先に届くこともある。入った後の起動の処理で二度移らんようにする。
  let entered = false;

  const serially = <T>(task: () => Promise<T>, fallback: T): Promise<T> => {
    const result = queue.then(task).catch(() => {
      // 保存先や暗号の失敗で、読み込み中のまま止まらんよう、やり直せる画面へ戻す。
      deps.show("failed");
      return fallback;
    });
    queue = result;
    return result;
  };

  const enter = () => {
    entered = true;
    deps.show("entering");
    deps.enterApp();
  };

  const freshPending = async () => {
    const pending = await deps.store.load();
    if (pending && deps.now() - pending.createdAt <= PENDING_LIFETIME_MS) return pending;
    if (pending) await deps.store.clear();
    return undefined;
  };

  const openPending = async (url: string) => {
    deps.show("waiting");
    try {
      await deps.openBrowser(url);
    } catch {
      deps.show("failed");
    }
  };

  const beginNow = async () => {
    // やり直すのは今の印が通らんかった時。覚えている期限を残すと、次の起動でその印のまま入ろうとする。
    deps.forgetSession();
    const { pending, url } = await createHandoff(deps.origin, deps.now());
    await deps.store.save(pending);
    await openPending(url);
  };

  const receiveNow = async (rawUrl: string): Promise<ReceiveResult> => {
    const callback = readCallback(rawUrl);
    if (!callback || handledUrls.has(rawUrl)) return "ignored";
    const pending = await freshPending();
    // 他のアプリも戻り先を名乗れるので、自分の依頼でない戻りには反応せず、本物の戻りを待つ。
    if (!pending || callback.state !== pending.state) return "ignored";
    handledUrls.add(rawUrl);
    const token = await openToken(pending, callback);
    const expiresAt = token ? readTokenExpiry(token) : undefined;
    if (!token || !expiresAt || expiresAt - EXPIRY_MARGIN_MS <= deps.now()) {
      // iOS の外のブラウザは自分では閉じんので、失敗の画面が隠れんよう閉じる。
      await deps.closeBrowser().catch(() => undefined);
      deps.show("failed");
      return "failed";
    }
    await deps.setAccessCookie(token, expiresAt);
    deps.writeSessionExpiry(expiresAt);
    await deps.store.clear();
    await deps.closeBrowser().catch(() => undefined);
    enter();
    return "entered";
  };

  const startNow = async (launchUrl: string | undefined) => {
    if (entered) return;
    if (launchUrl && (await receiveNow(launchUrl)) !== "ignored") return;
    // ブラウザでログインしている途中にアプリが作り直された時は、新しい依頼で上書きせず戻りを待つ。
    // 覚えている期限より先に見るのは、やり直しの途中なら前の印は通らんと分かっているため。
    if (await freshPending()) {
      deps.show("waiting");
      return;
    }
    const expiresAt = deps.readSessionExpiry();
    if (expiresAt && expiresAt - EXPIRY_MARGIN_MS > deps.now()) {
      enter();
      return;
    }
    await beginNow();
  };

  // 待っている間のボタンは、同じ依頼でブラウザを開き直す。新しい依頼にすると、ブラウザで
  // 進めているログインの戻りが受け取れなくなる。
  const resumeNow = async () => {
    const pending = await freshPending();
    await (pending ? openPending(pending.url) : beginNow());
  };

  return {
    start: (launchUrl: string | undefined) => serially(() => startNow(launchUrl), undefined),
    begin: () => serially(beginNow, undefined),
    resume: () => serially(resumeNow, undefined),
    receive: (rawUrl: string) => serially<ReceiveResult>(() => receiveNow(rawUrl), "failed"),
  };
};
