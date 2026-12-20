// アプリの戻る操作は実機でしか押せないので、部品へ渡す動きをここで固定する。
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";

const app = vi.hoisted(() => {
  const state: {
    listener: ((event: { canGoBack: boolean }) => void) | null;
    remove: Mock<() => Promise<void>>;
    minimizeApp: Mock<() => Promise<void>>;
    native: boolean;
  } = {
    listener: null,
    remove: vi.fn(async () => {}),
    minimizeApp: vi.fn(async () => {}),
    native: true,
  };
  return state;
});

vi.mock("@capacitor/app", () => ({
  App: {
    addListener: vi.fn(
      async (_event: string, listener: (event: { canGoBack: boolean }) => void) => {
        app.listener = listener;
        return { remove: app.remove };
      },
    ),
    minimizeApp: app.minimizeApp,
  },
}));

vi.mock("../lib/native-platform", () => ({
  nativePluginAvailable: () => app.native,
}));

import { NativeBackButton } from "./native-back-button";

const flush = async () => {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
};

describe("アプリの戻る操作", () => {
  beforeEach(() => {
    app.listener = null;
    app.native = true;
    app.remove.mockClear();
    app.minimizeApp.mockClear();
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("戻れる時は画面の履歴を戻す", async () => {
    const back = vi.spyOn(window.history, "back").mockImplementation(() => {});
    render(<NativeBackButton />);
    await flush();

    app.listener?.({ canGoBack: true });

    expect(back).toHaveBeenCalledTimes(1);
    expect(app.minimizeApp).not.toHaveBeenCalled();
  });

  it("最初の画面ではアプリを畳む", async () => {
    const back = vi.spyOn(window.history, "back").mockImplementation(() => {});
    render(<NativeBackButton />);
    await flush();

    app.listener?.({ canGoBack: false });

    expect(app.minimizeApp).toHaveBeenCalledTimes(1);
    expect(back).not.toHaveBeenCalled();
  });

  it("外れる時は知らせを外す", async () => {
    const view = render(<NativeBackButton />);
    await flush();
    view.unmount();

    expect(app.remove).toHaveBeenCalledTimes(1);
  });

  it("登録が終わる前に外れても知らせを残さない", async () => {
    const view = render(<NativeBackButton />);
    view.unmount();
    await flush();

    expect(app.remove).toHaveBeenCalledTimes(1);
  });

  it("ウェブ版では戻る操作を握らない", async () => {
    app.native = false;
    render(<NativeBackButton />);
    await flush();

    expect(app.listener).toBeNull();
  });
});
