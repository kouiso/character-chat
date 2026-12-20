import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ChatState } from "./chat-state";

import type { ReactNode } from "react";

// Link だけ素の a へ替える。router 全体はこの部品の試験には要らない。
vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...actual,
    Link: ({
      to,
      children,
      className,
    }: {
      to: string;
      children: ReactNode;
      className?: string;
    }) => (
      <a href={to} className={className}>
        {children}
      </a>
    ),
  };
});

// 板 TalkFirst の文言と一字一句同じかを確かめる。板の人名・台詞は見本なので対象外。
describe("ChatState（板 TalkFirst の読み込みと失敗）", () => {
  afterEach(() => {
    cleanup();
  });

  it("読み込めなかった時は「会話を読み込めませんでした。」と「もう一度」を出す", () => {
    render(<ChatState state="error" onRetry={() => {}} />);

    expect(screen.getByText("会話を読み込めませんでした。")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "もう一度" })).toBeInTheDocument();
    // 板に無い文は出さない
    expect(screen.queryByText(/一覧に戻ってください/)).not.toBeInTheDocument();
  });

  it("オフラインの時は板どおり「つながったら、もう一度読み込めます。」を出す", () => {
    render(<ChatState state="offline" onRetry={() => {}} />);

    expect(screen.getByText("オフラインです。")).toBeInTheDocument();
    expect(screen.getByText("つながったら、もう一度読み込めます。")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "もう一度" })).toBeInTheDocument();
    // 「接続を確認して」系は WORDING.md の使わない言い方
    expect(screen.queryByText(/接続を確認/)).not.toBeInTheDocument();
  });

  it("この子がもう居ない時は「この子は、もういません」と「ホームへ」を出す", () => {
    render(<ChatState state="unavailable" />);

    expect(screen.getByText("この子は、もういません")).toBeInTheDocument();
    expect(screen.getByText("ホームから、ほかの子と話せます。")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /ホームへ/ })).toBeInTheDocument();
  });

  it("読み込みが長引いた時は「時間がかかっています。」と「もう一度」を出す", () => {
    render(<ChatState state="loading" prolonged onRetry={() => {}} />);

    expect(screen.getByText("時間がかかっています。")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "もう一度" })).toBeInTheDocument();
  });
});
