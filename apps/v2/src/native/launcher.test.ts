// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

import { handleNativeHandoff } from "../server/native-handoff";
import type { PendingHandoff } from "./handoff-client";
import { createLauncher, type LauncherDeps } from "./launcher";

const ORIGIN = "https://example.com";
const NOW = 1_800_000_000_000;
const HOUR = 60 * 60 * 1000;
const TOKEN = `header.${Buffer.from(JSON.stringify({ exp: (NOW + HOUR) / 1000 })).toString("base64url")}.signature`;

// Worker の確認ページで本人が押した時の戻り先を、本物の Worker の処理で作る。
const confirmInBrowser = async (handoffUrl: string, token = TOKEN): Promise<string> => {
  const url = new URL(handoffUrl);
  const response = await handleNativeHandoff(
    new Request(new URL(url.pathname, ORIGIN), {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "cf-access-jwt-assertion": token,
        "sec-fetch-site": "same-origin",
      },
      body: url.searchParams.toString(),
    }),
  );
  return response.headers.get("location") ?? "";
};

const setup = (overrides: Partial<LauncherDeps> = {}) => {
  let saved: PendingHandoff | undefined;
  let sessionExpiry: number | undefined;
  let now = NOW;
  let timers: { at: number; task: () => void }[] = [];
  const openBrowser = vi.fn<LauncherDeps["openBrowser"]>(async () => undefined);
  const store = {
    save: vi.fn(async (pending: PendingHandoff) => {
      saved = pending;
    }),
    load: vi.fn(async () => saved),
    clear: vi.fn(async () => {
      saved = undefined;
    }),
  };
  const deps = {
    origin: ORIGIN,
    now: () => now,
    store,
    readSessionExpiry: () => sessionExpiry,
    writeSessionExpiry: vi.fn((value: number) => {
      sessionExpiry = value;
    }),
    forgetSession: vi.fn(() => {
      sessionExpiry = undefined;
    }),
    openBrowser,
    closeBrowser: vi.fn<LauncherDeps["closeBrowser"]>(async () => undefined),
    setAccessCookie: vi.fn<LauncherDeps["setAccessCookie"]>(async () => undefined),
    enterApp: vi.fn(),
    after: (ms: number, task: () => void) => {
      timers.push({ at: now + ms, task });
    },
    show: vi.fn(),
    ...overrides,
  };
  return {
    deps,
    store,
    launcher: createLauncher(deps),
    openedUrl: () => openBrowser.mock.calls.at(-1)?.[0] ?? "",
    pending: () => saved,
    setSessionExpiry: (value: number) => {
      sessionExpiry = value;
    },
    advance: (ms: number) => {
      now += ms;
      const due = timers.filter((timer) => timer.at <= now);
      timers = timers.filter((timer) => timer.at > now);
      for (const { task } of due) task();
    },
  };
};

describe("アプリの最初の画面", () => {
  it("印が無ければ、外のブラウザで受け渡しを頼む", async () => {
    const { deps, launcher, openedUrl, pending } = setup();
    await launcher.start(undefined);
    expect(openedUrl().startsWith(`${ORIGIN}/native/handoff?`)).toBe(true);
    expect(pending()).toBeDefined();
    expect(deps.show).toHaveBeenCalledWith("waiting");
    expect(deps.enterApp).not.toHaveBeenCalled();
  });

  it("戻ってきた印を Cookie に置き、本番の画面へ進む", async () => {
    const { deps, launcher, openedUrl, pending } = setup();
    await launcher.start(undefined);
    expect(await launcher.receive(await confirmInBrowser(openedUrl()))).toBe("entered");
    expect(deps.setAccessCookie).toHaveBeenCalledWith(TOKEN, NOW + HOUR);
    expect(deps.writeSessionExpiry).toHaveBeenCalledWith(NOW + HOUR);
    expect(pending()).toBeUndefined();
    expect(deps.closeBrowser).toHaveBeenCalled();
    expect(deps.show).toHaveBeenLastCalledWith("entering");
    expect(deps.enterApp).toHaveBeenCalledOnce();
  });

  it("アプリが畳まれた後に戻ってきても、起動の URL から受け取れる", async () => {
    const first = setup();
    await first.launcher.start(undefined);
    const callbackUrl = await confirmInBrowser(first.openedUrl());
    // 同じ保存先を読む、作り直されたアプリ。
    const second = setup({ store: first.deps.store });
    await second.launcher.start(callbackUrl);
    expect(second.deps.enterApp).toHaveBeenCalledOnce();
    expect(second.deps.openBrowser).not.toHaveBeenCalled();
  });

  it("印がまだ使えれば、外のブラウザを開かずに本番の画面へ進む", async () => {
    const { deps, launcher, setSessionExpiry } = setup();
    setSessionExpiry(NOW + HOUR);
    await launcher.start(undefined);
    expect(deps.enterApp).toHaveBeenCalledOnce();
    expect(deps.openBrowser).not.toHaveBeenCalled();
  });

  it("ログイン済みの起動では、ログインの案内ややり直しを一度も出さない", async () => {
    const { deps, launcher, setSessionExpiry, advance } = setup();
    setSessionExpiry(NOW + HOUR);

    await launcher.start(undefined);
    advance(9 * 1000);

    expect(deps.show).toHaveBeenCalledOnce();
    expect(deps.show).toHaveBeenCalledWith("entering");
  });

  it("本番の画面へ移れずに残ったら、10 秒でやり直しを出す", async () => {
    const { deps, launcher, setSessionExpiry, advance } = setup();
    setSessionExpiry(NOW + HOUR);

    await launcher.start(undefined);
    advance(10 * 1000);

    expect(deps.show).toHaveBeenLastCalledWith("stuck");
  });

  it("移る途中で外のブラウザが開いて戻ってきたら、待たずにやり直しを出す", async () => {
    const { deps, launcher, setSessionExpiry } = setup();
    setSessionExpiry(NOW + HOUR);

    await launcher.start(undefined);
    launcher.movedToBackground();
    launcher.returnedToForeground();

    expect(deps.show).toHaveBeenLastCalledWith("stuck");
  });

  it("ログインの受け渡しから戻った直後の表示では、やり直しを出さない", async () => {
    const { deps, launcher, openedUrl } = setup();
    await launcher.start(undefined);
    launcher.movedToBackground();

    await launcher.receive(await confirmInBrowser(openedUrl()));
    launcher.returnedToForeground();

    expect(deps.show).toHaveBeenLastCalledWith("entering");
  });

  it("やり直しを始めた後は、前に移ろうとした時の 10 秒で画面を替えない", async () => {
    const { deps, launcher, setSessionExpiry, advance } = setup();
    setSessionExpiry(NOW + HOUR);
    await launcher.start(undefined);

    await launcher.begin();
    advance(10 * 1000);

    expect(deps.show).toHaveBeenLastCalledWith("waiting");
  });

  it("印の期限が間近なら、入らずに受け渡しをやり直す", async () => {
    const { deps, launcher, setSessionExpiry } = setup();
    setSessionExpiry(NOW + 30 * 1000);
    await launcher.start(undefined);
    expect(deps.enterApp).not.toHaveBeenCalled();
    expect(deps.openBrowser).toHaveBeenCalledOnce();
  });

  it("前の受け渡しの起動 URL が残っていても、普段の起動として扱う", async () => {
    const first = setup();
    await first.launcher.start(undefined);
    const callbackUrl = await confirmInBrowser(first.openedUrl());
    await first.launcher.receive(callbackUrl);
    // 依頼を使い終わり、印の期限も切れた後に、同じ起動 URL でアプリが開き直された。
    const second = setup({ store: first.deps.store });
    await second.launcher.start(callbackUrl);
    expect(second.deps.show).not.toHaveBeenCalledWith("failed");
    expect(second.deps.openBrowser).toHaveBeenCalledOnce();
  });

  it("別の依頼の戻りには反応せず、本物の戻りを待てるよう依頼を残す", async () => {
    const mine = setup();
    const other = setup();
    await mine.launcher.start(undefined);
    await other.launcher.start(undefined);
    const forged = await confirmInBrowser(other.openedUrl());
    expect(await mine.launcher.receive(forged)).toBe("ignored");
    expect(mine.deps.show).not.toHaveBeenCalledWith("failed");
    expect(mine.deps.setAccessCookie).not.toHaveBeenCalled();
    expect(mine.pending()).toBeDefined();
    expect(await mine.launcher.receive(await confirmInBrowser(mine.openedUrl()))).toBe("entered");
  });

  it("10 分を過ぎた依頼の戻りは受け取らん", async () => {
    const { deps, launcher, openedUrl, advance } = setup();
    await launcher.start(undefined);
    const callbackUrl = await confirmInBrowser(openedUrl());
    advance(11 * 60 * 1000);
    expect(await launcher.receive(callbackUrl)).toBe("ignored");
    expect(deps.setAccessCookie).not.toHaveBeenCalled();
  });

  it("期限の読めん印は置かずに断る", async () => {
    const { deps, launcher, openedUrl } = setup();
    await launcher.start(undefined);
    const callbackUrl = await confirmInBrowser(openedUrl(), "header.e30.signature");
    expect(await launcher.receive(callbackUrl)).toBe("failed");
    expect(deps.setAccessCookie).not.toHaveBeenCalled();
    expect(deps.closeBrowser).toHaveBeenCalled();
    expect(deps.show).toHaveBeenLastCalledWith("failed");
  });

  it("受け渡しの戻りでない URL は無視する", async () => {
    const { deps, launcher } = setup();
    expect(await launcher.receive("https://example.com/")).toBe("ignored");
    expect(deps.show).not.toHaveBeenCalled();
  });

  it("外のブラウザを開けん時は、やり直しのボタンを出す", async () => {
    const { deps, launcher } = setup({
      openBrowser: vi.fn(async () => {
        throw new Error("no browser");
      }),
    });
    await launcher.start(undefined);
    expect(deps.show).toHaveBeenLastCalledWith("failed");
  });

  it("外のブラウザを閉じられんでも、本番の画面へ進む", async () => {
    const { deps, launcher, openedUrl } = setup({
      closeBrowser: vi.fn(async () => {
        throw new Error("already closed");
      }),
    });
    await launcher.start(undefined);
    expect(await launcher.receive(await confirmInBrowser(openedUrl()))).toBe("entered");
    expect(deps.enterApp).toHaveBeenCalledOnce();
  });

  it("アプリが作り直された直後に起動と戻りが同時に届いても、依頼を上書きせず一度だけ入る", async () => {
    const first = setup();
    await first.launcher.start(undefined);
    const callbackUrl = await confirmInBrowser(first.openedUrl());
    // Android の作り直しでは起動 URL が無く、戻りはイベントで届く。
    const second = setup({ store: first.deps.store });
    await Promise.all([second.launcher.start(undefined), second.launcher.receive(callbackUrl)]);
    expect(second.deps.openBrowser).not.toHaveBeenCalled();
    expect(second.deps.enterApp).toHaveBeenCalledOnce();
  });

  it("同じ戻りが起動 URL とイベントの両方から届いても、一度だけ受け取る", async () => {
    const first = setup();
    await first.launcher.start(undefined);
    const callbackUrl = await confirmInBrowser(first.openedUrl());
    const second = setup({ store: first.deps.store });
    const [, received] = await Promise.all([
      second.launcher.start(callbackUrl),
      second.launcher.receive(callbackUrl),
    ]);
    expect(received).toBe("ignored");
    expect(second.deps.setAccessCookie).toHaveBeenCalledOnce();
    expect(second.deps.enterApp).toHaveBeenCalledOnce();
  });

  it("ログインの途中で開き直されたら、新しい依頼を作らずに戻りを待つ", async () => {
    const first = setup();
    await first.launcher.start(undefined);
    const second = setup({ store: first.deps.store });
    await second.launcher.start(undefined);
    expect(second.deps.openBrowser).not.toHaveBeenCalled();
    expect(second.deps.show).toHaveBeenLastCalledWith("waiting");
  });

  it("待っている間に開き直すと、同じ依頼でブラウザを開く", async () => {
    const { deps, launcher, openedUrl, pending } = setup();
    await launcher.start(undefined);
    const before = pending();
    const firstUrl = openedUrl();
    await launcher.resume();
    expect(deps.openBrowser).toHaveBeenCalledTimes(2);
    expect(openedUrl()).toBe(firstUrl);
    expect(pending()).toBe(before);
  });

  it("依頼が古くなってから開き直すと、新しい依頼で始める", async () => {
    const { launcher, openedUrl, advance } = setup();
    await launcher.start(undefined);
    const firstUrl = openedUrl();
    advance(11 * 60 * 1000);
    await launcher.resume();
    expect(openedUrl()).not.toBe(firstUrl);
  });

  it("保存先が壊れていても、読み込み中のまま止まらずやり直しの画面を出す", async () => {
    const { deps, store, launcher } = setup();
    store.save.mockRejectedValueOnce(new Error("quota"));
    await launcher.start(undefined);
    expect(deps.show).toHaveBeenLastCalledWith("failed");
    // 失敗の後も次の操作は受け付ける。
    await launcher.begin();
    expect(deps.openBrowser).toHaveBeenCalledOnce();
  });

  it("戻りのイベントが起動の処理より先に届いても、本番の画面へは一度だけ移る", async () => {
    const first = setup();
    await first.launcher.start(undefined);
    const callbackUrl = await confirmInBrowser(first.openedUrl());
    const second = setup({ store: first.deps.store });
    await Promise.all([second.launcher.receive(callbackUrl), second.launcher.start(undefined)]);
    expect(second.deps.openBrowser).not.toHaveBeenCalled();
    expect(second.deps.enterApp).toHaveBeenCalledOnce();
  });

  it("本番へ移れずログインし直した途中でアプリが作り直されても、前の印で入らず戻りを待つ", async () => {
    const first = setup();
    first.setSessionExpiry(NOW + HOUR);
    await first.launcher.start(undefined);
    expect(first.deps.enterApp).toHaveBeenCalledOnce();
    // Access が前の印を受け付けず、最初の画面で「ログインし直す」を押した。
    await first.launcher.begin();
    const second = setup({ store: first.deps.store });
    second.setSessionExpiry(NOW + HOUR);
    await second.launcher.start(undefined);
    expect(second.deps.enterApp).not.toHaveBeenCalled();
    expect(second.deps.show).toHaveBeenLastCalledWith("waiting");
  });

  it("やり直すと、覚えていた印の期限を忘れる", async () => {
    const { deps, launcher, setSessionExpiry } = setup();
    setSessionExpiry(NOW + HOUR);
    await launcher.begin();
    expect(deps.forgetSession).toHaveBeenCalledOnce();
  });
});
