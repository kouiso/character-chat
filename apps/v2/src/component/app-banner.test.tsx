// 更新と追加の帯の動き（出す場所・入れ替えの合図・読み直し・案内を閉じる）。
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { beginReply } from "../lib/reply-activity";
import { renderAt } from "../test/render-at";

import { HomeScreen } from "./home-screen";
import { AppBanner, InstallNotice, needsInstall, UPDATE_TIMEOUT_MS } from "./app-banner";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "serviceWorker");
  localStorage.clear();
});

const stubWorker = ({ waiting = true, controlled = true } = {}) => {
  const postMessage = vi.fn();
  const registration = Object.assign(new EventTarget(), {
    waiting: waiting ? { postMessage } : null,
    installing: null,
  });
  const getRegistration = vi.fn(async () => registration);
  const container = Object.assign(new EventTarget(), {
    controller: controlled ? {} : null,
    getRegistration,
  });
  Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: container });
  return { postMessage, container, getRegistration };
};

const openAt = async (path: string, reload = vi.fn()) => {
  await renderAt(
    <>
      <p>画面</p>
      <AppBanner reload={reload} />
    </>,
    path,
    ["/other"],
  );
  return reload;
};

describe("更新の帯", () => {
  it("押すと入れ替えを頼み、受け持ちが替わったら読み直す", async () => {
    const worker = stubWorker();
    const reload = await openAt("/my");
    fireEvent.click(await screen.findByRole("button", { name: "今すぐ更新" }));
    expect(worker.postMessage).toHaveBeenCalledWith({ type: "SKIP_WAITING" });
    expect(reload).not.toHaveBeenCalled();
    act(() => {
      worker.container.dispatchEvent(new Event("controllerchange"));
    });
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("合図が返らなければ失敗にして、もう一度押せる", async () => {
    const worker = stubWorker();
    await openAt("/my");
    const button = await screen.findByRole("button", { name: "今すぐ更新" });
    vi.useFakeTimers();
    fireEvent.click(button);
    act(() => {
      vi.advanceTimersByTime(UPDATE_TIMEOUT_MS);
    });
    expect(screen.getByText("アプリを更新できませんでした")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "もう一度" }));
    expect(worker.postMessage).toHaveBeenCalledTimes(2);
  });

  it("返事の受信中はボタンを出さず、届き終わると出す", async () => {
    stubWorker();
    await openAt("/my");
    await screen.findByRole("button", { name: "今すぐ更新" });
    let end = () => {};
    act(() => {
      end = beginReply();
    });
    expect(screen.queryByRole("button")).toBeNull();
    act(() => end());
    expect(screen.getByRole("button", { name: "今すぐ更新" })).toBeInTheDocument();
  });

  it.each(["/chat/c1", "/groups/g1"])("会話の画面 %s では出さない", async (path) => {
    const worker = stubWorker();
    await openAt(path);
    await waitFor(() => expect(worker.getRegistration).toHaveBeenCalled());
    await act(async () => {});
    expect(screen.queryByRole("status")).toBeNull();
  });

  it.each([{ waiting: false }, { controlled: false }])(
    "更新でない時 %o は出さない",
    async (over) => {
      const worker = stubWorker(over);
      await openAt("/my");
      await waitFor(() => expect(worker.getRegistration).toHaveBeenCalled());
      await act(async () => {});
      expect(screen.queryByRole("status")).toBeNull();
    },
  );
});

describe("版の見分けと登録", () => {
  const stubRegister = (workerBuild: string) => {
    const update = vi.fn(async () => {});
    const postMessage = vi.fn((_message: unknown, ports?: MessagePort[]) =>
      ports?.[0]?.postMessage(workerBuild),
    );
    const registration = Object.assign(new EventTarget(), {
      waiting: { postMessage },
      installing: null,
      update,
    });
    const register = vi.fn(async () => registration);
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: Object.assign(new EventTarget(), { controller: {}, register }),
    });
    vi.stubGlobal("__APP_BUILD_ID__", "now");
    return { register, update, postMessage };
  };

  it("通知を使わなくても開いた時に登録し、画面に戻ったら新しい版を確かめる", async () => {
    const worker = stubRegister("next");
    await openAt("/my");
    await screen.findByRole("button", { name: "今すぐ更新" });
    expect(worker.register).toHaveBeenCalledWith("/sw.js");
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(worker.update).toHaveBeenCalled();
  });

  it("待っているのが画面と同じ版なら知らせない", async () => {
    const worker = stubRegister("now");
    await openAt("/my");
    await waitFor(() => expect(worker.postMessage).toHaveBeenCalled());
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(screen.queryByRole("status")).toBeNull();
  });
});

describe("追加の案内", () => {
  const ios = (over: Record<string, unknown> = {}) =>
    vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 (iPhone)", ...over });

  it("ホーム画面から開いた iOS と、ほかの端末には出さない", () => {
    ios({ standalone: true });
    expect(needsInstall()).toBe(false);
    vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 (Linux; Android 15)" });
    expect(needsInstall()).toBe(false);
    ios();
    expect(needsInstall()).toBe(true);
  });

  it("閉じると、次に開いても出さない", async () => {
    ios();
    render(<InstallNotice />);
    fireEvent.click(await screen.findByRole("button", { name: "案内を閉じる" }));
    expect(screen.queryByRole("note")).toBeNull();
    cleanup();
    render(<InstallNotice />);
    expect(screen.queryByRole("note")).toBeNull();
  });
});

describe("ホームの追加の案内", () => {
  it("ホームの中に出る", async () => {
    vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 (iPhone)" });
    await renderAt(<HomeScreen hero={undefined} continuations={[]} />, "/", ["/history"]);
    expect(await screen.findByRole("note")).toHaveTextContent("通知を受け取るには");
  });
});
