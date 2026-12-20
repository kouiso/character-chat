// アプリの戻る操作は実機でしか押せないので、部品へ渡す動きをここで固定する。
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";

const app = vi.hoisted(() => {
  const state: {
    listener: (() => void) | null;
    canGoBack: boolean;
    back: Mock<() => void>;
    remove: Mock<() => Promise<void>>;
    minimizeApp: Mock<() => Promise<void>>;
    native: boolean;
  } = {
    listener: null,
    canGoBack: false,
    back: vi.fn(),
    remove: vi.fn(async () => {}),
    minimizeApp: vi.fn(async () => {}),
    native: true,
  };
  return state;
});

vi.mock("@capacitor/app", () => ({
  App: {
    addListener: vi.fn(async (_event: string, listener: () => void) => {
      app.listener = listener;
      return { remove: app.remove };
    }),
    minimizeApp: app.minimizeApp,
  },
}));

vi.mock("@tanstack/react-router", () => ({
  useRouter: () => ({
    history: { canGoBack: () => app.canGoBack, back: app.back },
  }),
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
    app.canGoBack = false;
    app.back.mockClear();
    app.native = true;
    app.remove.mockClear();
    app.minimizeApp.mockClear();
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("画面の行き来で戻れる時は、その履歴を戻す", async () => {
    app.canGoBack = true;
    render(<NativeBackButton />);
    await flush();

    app.listener?.();

    expect(app.back).toHaveBeenCalledTimes(1);
    expect(app.minimizeApp).not.toHaveBeenCalled();
  });

  it("本番の最初の画面ではアプリを畳む（WebView に同梱の最初の画面が残っていても戻らない）", async () => {
    app.canGoBack = false;
    render(<NativeBackButton />);
    await flush();

    app.listener?.();

    expect(app.minimizeApp).toHaveBeenCalledTimes(1);
    expect(app.back).not.toHaveBeenCalled();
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
