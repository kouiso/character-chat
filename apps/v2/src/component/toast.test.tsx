// #309: 下に出る知らせ（KIT 6.30）。画面をまたいで出せて、数秒で消える。
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { dismissToast, showToast, showToastAfterReload, TOAST_MS } from "../lib/toast";
import { ToastHost } from "./toast";

describe("ToastHost", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    cleanup();
    dismissToast();
    sessionStorage.clear();
    vi.useRealTimers();
  });

  it("出した文を数秒だけ出す。次の知らせは重ねず入れ替える", () => {
    render(<ToastHost />);
    act(() => showToast({ text: "画像を削除しました" }));
    act(() => showToast({ text: "記憶を削除しました" }));
    expect(screen.getAllByRole("status")).toHaveLength(1);
    expect(screen.getByRole("status").textContent).toBe("記憶を削除しました");
    act(() => vi.advanceTimersByTime(TOAST_MS));
    expect(screen.queryByText("記憶を削除しました")).toBeNull();
  });

  it("元に戻す を押すと戻す処理を呼んで閉じる", () => {
    const run = vi.fn();
    render(<ToastHost />);
    act(() => showToast({ text: "記憶を削除しました", action: { label: "元に戻す", run } }));
    fireEvent.click(screen.getByRole("button", { name: "元に戻す" }));
    expect(run).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("記憶を削除しました")).toBeNull();
  });

  it("消したあと（トークの外）: 読み直しを挟んでも 1 回だけ出る", () => {
    showToastAfterReload("会話を削除しました");
    const first = render(<ToastHost />);
    expect(screen.getByRole("status").textContent).toBe("会話を削除しました");
    first.unmount();
    dismissToast();
    render(<ToastHost />);
    expect(screen.queryByText("会話を削除しました")).toBeNull();
  });
});
