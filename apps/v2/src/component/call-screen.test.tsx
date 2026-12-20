// 通話の画面の見た目（板 Call）。状態ごとの文言とボタンの並びが板からずれると、
// 押す所の無い画面や、使えない端末で何も起きない画面になる。
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CallScreen, type CallScreenProps } from "./call-screen";

class FakeRecognition {
  lang = "";
  continuous = false;
  interimResults = false;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null =
    null;
  onstart: (() => void) | null = null;
  onend: (() => void) | null = null;
  onerror: ((event: { error?: string }) => void) | null = null;
  start = vi.fn();
  stop = vi.fn();
  abort = vi.fn();
}

const deps = (): CallScreenProps["deps"] => ({
  sendText: vi.fn(async () => "sent" as const),
  retryReply: vi.fn(async () => "sent" as const),
  replyFailed: () => false,
  latestAssistant: () => ({ text: "「ん、起きてる」", id: "m1", turn: 1 }),
  playVoice: vi.fn(),
  stopVoice: vi.fn(),
});

describe("通話の画面", () => {
  let recognitions: FakeRecognition[];

  beforeEach(() => {
    recognitions = [];
    (window as unknown as { SpeechRecognition: unknown }).SpeechRecognition = class {
      constructor() {
        const rec = new FakeRecognition();
        recognitions.push(rec);
        return rec;
      }
    };
  });

  afterEach(() => {
    cleanup();
    delete (window as unknown as { SpeechRecognition?: unknown }).SpeechRecognition;
  });

  it("聞いている間は呼び名で消音を案内し、通話中の札と 2 つのボタンを出す", async () => {
    const onClose = vi.fn();
    render(<CallScreen characterName="霜月 鈴" deps={deps()} onClose={onClose} />);
    expect(screen.getByRole("status").textContent).toContain("つないでいます");

    await act(async () => {
      recognitions[0]?.onstart?.();
    });
    expect(screen.getByRole("status").textContent).toContain("聞いています");
    expect(screen.getByText("通話中")).toBeTruthy();
    expect(screen.getByText("「ん、起きてる」")).toBeTruthy();
    expect(screen.getByText("車やイヤホンのボタンでも、消音と終了ができます")).toBeTruthy();

    const mute = screen.getByRole("button", { name: "消音" });
    expect(mute.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(mute);
    expect(screen.getByRole("status").textContent).toContain("鈴には聞こえていません。");
    expect(screen.getByRole("button", { name: "消音中" }).getAttribute("aria-pressed")).toBe(
      "true",
    );

    fireEvent.click(screen.getByRole("button", { name: "通話を終える" }));
    expect(onClose).toHaveBeenCalled();
  });

  it("開くと手元を通話の操作へ移し、Escape でも閉じられる", async () => {
    const onClose = vi.fn();
    render(
      <div>
        <button type="button">下のトーク</button>
        <CallScreen characterName="霜月 鈴" deps={deps()} onClose={onClose} />
      </div>,
    );
    expect(document.activeElement?.textContent).toContain("通話を終える");
    expect(screen.getByText("下のトーク").closest("[inert]")).not.toBeNull();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
  });

  it("閉じると聞き取りを止める", async () => {
    const view = render(<CallScreen characterName="霜月 鈴" deps={deps()} onClose={vi.fn()} />);
    await act(async () => {
      recognitions[0]?.onstart?.();
    });
    view.unmount();
    expect(recognitions[0]?.abort).toHaveBeenCalled();
  });

  it("使えない端末では、トークに戻るだけを出す", () => {
    delete (window as unknown as { SpeechRecognition?: unknown }).SpeechRecognition;
    const onClose = vi.fn();
    render(<CallScreen characterName="霜月 鈴" deps={deps()} onClose={onClose} />);
    expect(screen.getByRole("status").textContent).toContain("ここでは通話を使えません");
    expect(screen.queryByText("通話中")).toBeNull();
    expect(screen.queryByRole("button", { name: "通話を終える" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "トークに戻る" }));
    expect(onClose).toHaveBeenCalled();
  });

  it("マイクを断られたら、もう一度と通話を終えるを出す", async () => {
    render(<CallScreen characterName="霜月 鈴" deps={deps()} onClose={vi.fn()} />);
    await act(async () => {
      recognitions[0]?.onerror?.({ error: "not-allowed" });
      await Promise.resolve();
    });
    expect(screen.getByRole("status").textContent).toContain(
      "スマホの設定で許可すると、話せます。",
    );
    expect(screen.getByRole("button", { name: "もう一度" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "通話を終える" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "消音" })).toBeNull();
  });
});
