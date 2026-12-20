import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ChatWaiting } from "./chat-waiting";

describe("ChatWaiting", () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it.each(["sending", "writing", "slow", "arriving"] as const)(
    "待ちの段階 %s を検証用の印へ残す",
    (phase) => {
      render(<ChatWaiting phase={phase} />);

      expect(screen.getByRole("status")).toHaveAttribute("data-phase", phase);
    },
  );

  it("返信を待っている間は「作成中」と経過秒数を出し、60秒を超えても崩れない", () => {
    vi.useFakeTimers();
    render(<ChatWaiting phase="writing" />);

    expect(screen.getByText("作成中")).toBeInTheDocument();
    expect(screen.getByText("0秒")).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(screen.getByText("3秒")).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(58000);
    });
    expect(screen.getByText("61秒")).toBeInTheDocument();
  });

  it("初手の返事を書いている時は「はじまりを書いています」を出す（板 TalkFirst）", () => {
    render(<ChatWaiting phase="writing" opening />);

    expect(screen.getByText("はじまりを書いています")).toBeInTheDocument();
  });

  it("初手で長引く時は「少し時間がかかっています」も出る", () => {
    render(<ChatWaiting phase="slow" opening />);

    expect(screen.getByText("はじまりを書いています")).toBeInTheDocument();
    expect(screen.getByText("少し時間がかかっています")).toBeInTheDocument();
  });
});

