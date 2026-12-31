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

// 本番の画面へ移り始めてからこの長さが過ぎても残っていたら、移れんかったとみなす。
// iOS は通信が無い時も知らせずにこの画面へ残るので、やり直せる口を必ず出すため。
// 移れた時はこの画面ごと無くなるので、ログイン済みの起動をこの長さだけ待たせることは無い。
const ENTER_LIMIT_MS = 10 * 1000;

// entering は本番の画面へ移る途中。ログイン済みの起動は毎回ここを通るので、ログインの文やボタンは出さん。
// stuck は移り始めたのにこの画面へ残った時（Access が印を受け付けない・通信が無い）。ここで初めてやり直しを出す。
export type LauncherView = "waiting" | "failed" | "entering" | "stuck";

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
  after: (ms: number, task: () => void) => void;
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
  // 本番の画面へ移る途中の間だけ持つ。left は、その間にアプリが裏へ回ったか。
  let entering: { left: boolean } | undefined;

  const show = (view: LauncherView) => {
    if (view !== "entering") entering = undefined;
    deps.show(view);
  };

  const serially = <T>(task: () => Promise<T>, fallback: T): Promise<T> => {
    const result = queue.then(task).catch(() => {
      // 保存先や暗号の失敗で、読み込み中のまま止まらんよう、やり直せる画面へ戻す。
      show("failed");
      return fallback;
    });
    queue = result;
    return result;
  };

  const enter = () => {
    entered = true;
    const attempt = { left: false };
    entering = attempt;
    show("entering");
    deps.enterApp();
    deps.after(ENTER_LIMIT_MS, () => {
      if (entering === attempt) show("stuck");
    });
  };

  // Access が印を受け付けんと、本番の画面の代わりに外のブラウザが開いてアプリは裏へ回る。
  // 戻ってきてもまだ移る途中なら、待たせずにやり直しを出す。ログインの受け渡しから戻った時の
  // 「表に出た」は、移り始める前に裏へ回った分なので数えん。
  const movedToBackground = () => {
    if (entering) entering.left = true;
  };
  const returnedToForeground = () => {
    if (entering?.left) show("stuck");
  };

  const freshPending = async () => {
    const pending = await deps.store.load();
    if (pending && deps.now() - pending.createdAt <= PENDING_LIFETIME_MS) return pending;
    if (pending) await deps.store.clear();
    return undefined;
  };

  const openPending = async (url: string) => {
    show("waiting");
    try {
      await deps.openBrowser(url);
    } catch {
      show("failed");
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
      show("failed");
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
      show("waiting");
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
    movedToBackground,
    returnedToForeground,
    receive: (rawUrl: string) => serially<ReceiveResult>(() => receiveNow(rawUrl), "failed"),
  };
};
