// Access の印の期限で最初の画面へ戻す判断は、実機でしか切れを待てないので、ここで固定する。
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";

const app = vi.hoisted(() => {
  const state: {
    resume: (() => void) | null;
    remove: Mock<() => Promise<void>>;
    native: boolean;
    platform: string;
  } = {
    resume: null,
    remove: vi.fn(async () => {}),
    native: true,
    platform: "android",
  };
  return state;
});

vi.mock("@capacitor/app", () => ({
  App: {
    addListener: vi.fn(async (_event: string, listener: () => void) => {
      app.resume = listener;
      return { remove: app.remove };
    }),
  },
}));

vi.mock("@capacitor/core", () => ({
  Capacitor: { getPlatform: () => app.platform },
}));

vi.mock("../lib/native-platform", () => ({
  nativePluginAvailable: () => app.native,
}));

import { toBase64Url } from "../lib/native-handoff-protocol";
import { SESSION_EXPIRY_MARGIN_MS } from "../lib/native-handoff-protocol";
import {
  accessSessionEnded,
  NativeSessionGuard,
  readAccessCookie,
  SESSION_CHECK_INTERVAL_MS,
} from "./native-session-guard";

const NOW = Date.UTC(2026, 11, 20, 12, 0, 0);

const jwtExpiringAt = (ms: number): string => {
  const part = (value: object) => toBase64Url(new TextEncoder().encode(JSON.stringify(value)));
  return `${part({ alg: "RS256" })}.${part({ exp: Math.floor(ms / 1000) })}.sig`;
};

// 最初の画面（native/main.ts）と同じく、Cookie は印の期限の 7 日後まで残す。
const COOKIE_GRACE_MS = 7 * 24 * 60 * 60 * 1000;

const setAccessCookie = (expiresAt: number) => {
  const expires = new Date(expiresAt + COOKIE_GRACE_MS).toUTCString();
  document.cookie = `CF_Authorization=${jwtExpiringAt(expiresAt)}; expires=${expires}; path=/`;
};

const clearCookies = () => {
  for (const part of document.cookie.split(";")) {
    const name = part.split("=")[0]?.trim();
    if (name) document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`;
  }
};

describe("Access の印の期限", () => {
  it("Cookie の並びから印を取り出す", () => {
    expect(readAccessCookie("a=1; CF_Authorization=tok.en.x; b=2")).toBe("tok.en.x");
    expect(readAccessCookie("a=1")).toBeUndefined();
  });

  it("余白を残して切れる時に切れたとみなす（最初の画面と同じ余白）", () => {
    const cookie = `CF_Authorization=${jwtExpiringAt(NOW + SESSION_EXPIRY_MARGIN_MS)}`;
    expect(accessSessionEnded(cookie, NOW)).toBe(true);
    expect(accessSessionEnded(cookie, NOW - 1000)).toBe(false);
  });

  it("印が読めない時は判断せず、何もしない", () => {
    expect(accessSessionEnded("", NOW)).toBe(false);
    expect(accessSessionEnded("CF_Authorization=broken", NOW)).toBe(false);
  });
});

describe("アプリの中でログインが切れた時", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    vi.setSystemTime(NOW);
    app.resume = null;
    app.native = true;
    app.platform = "android";
    app.remove.mockClear();
    clearCookies();
  });
  afterEach(() => {
    cleanup();
    clearCookies();
    vi.useRealTimers();
  });

  const flush = async () => {
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
  };

  it("開いた時に切れていれば、Android の最初の画面へ戻す", async () => {
    setAccessCookie(NOW - 1000);
    const leave = vi.fn();
    render(<NativeSessionGuard leave={leave} />);

    expect(leave).toHaveBeenCalledWith("https://localhost/");
  });

  it("Capacitor が入れた最初の画面の場所があれば、そこへ戻す", async () => {
    vi.stubGlobal("WEBVIEW_SERVER_URL", "https://app.local");
    setAccessCookie(NOW - 1000);
    const leave = vi.fn();
    render(<NativeSessionGuard leave={leave} />);
    vi.unstubAllGlobals();

    expect(leave).toHaveBeenCalledWith("https://app.local/");
  });

  it("iOS では iOS の最初の画面へ戻す", async () => {
    app.platform = "ios";
    setAccessCookie(NOW - 1000);
    const leave = vi.fn();
    render(<NativeSessionGuard leave={leave} />);

    expect(leave).toHaveBeenCalledWith("capacitor://localhost/");
  });

  it("開いたままの間に切れたら戻す。一度だけ", async () => {
    setAccessCookie(NOW + SESSION_EXPIRY_MARGIN_MS + 30_000);
    const leave = vi.fn();
    render(<NativeSessionGuard leave={leave} />);
    expect(leave).not.toHaveBeenCalled();

    await act(async () => {
      vi.advanceTimersByTime(SESSION_CHECK_INTERVAL_MS * 3);
    });

    expect(leave).toHaveBeenCalledTimes(1);
  });

  it("畳んでいる間に期限を何時間も過ぎて戻ってきた時も戻す", async () => {
    setAccessCookie(NOW + SESSION_EXPIRY_MARGIN_MS + 30_000);
    const leave = vi.fn();
    render(<NativeSessionGuard leave={leave} />);
    await flush();

    // 畳んでいる間は時計が進まないので、戻った時の知らせだけが頼り。Cookie はまだ読める。
    vi.setSystemTime(NOW + 6 * 60 * 60 * 1000);
    expect(document.cookie).toContain("CF_Authorization=");
    app.resume?.();

    expect(leave).toHaveBeenCalledTimes(1);
  });

  it("ウェブ版では何もしない", async () => {
    app.native = false;
    setAccessCookie(NOW - 1000);
    const leave = vi.fn();
    render(<NativeSessionGuard leave={leave} />);
    await flush();

    expect(leave).not.toHaveBeenCalled();
    expect(app.resume).toBeNull();
  });

  it("外れる時は知らせを外す", async () => {
    const view = render(<NativeSessionGuard leave={vi.fn()} />);
    await flush();
    view.unmount();

    expect(app.remove).toHaveBeenCalledTimes(1);
  });
});
