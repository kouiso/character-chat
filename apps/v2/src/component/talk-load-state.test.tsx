// 板 TalkFirst の読み込みの 4 状態。会話の履歴を読む所の出し分けを画面で確かめる。
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { writeChatSession } from "../lib/chat-session";

import { ChatView } from "./chat-view";

const history = () => Response.json({ turn: 1, history: [] });

const renderSaved = (historyResponse: () => Promise<Response>) => {
  writeChatSession("a", { version: 1, conversationId: "conversation-a", pending: null });
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: RequestInfo | URL) => {
      if (!String(url).includes("/history")) return Response.json({});
      calls.push(String(url));
      return historyResponse();
    }),
  );
  render(<ChatView characterId="a" characterName="霜月 鈴" characterGreeting="こんにちは。" />);
  return calls;
};

describe("TalkFirst 読み込み", () => {
  afterEach(() => {
    cleanup();
    localStorage.clear();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("会話を読み込んでいる時: 骨組みを出し、挨拶は出さず、頭と入力欄は残す", async () => {
    renderSaved(() => new Promise(() => {}));
    expect(await screen.findByRole("status", { name: "読み込んでいます" })).toBeInTheDocument();
    expect(screen.queryByText("こんにちは。")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "霜月 鈴" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "メッセージ" })).toBeInTheDocument();
    expect(screen.queryByText("時間がかかっています。")).not.toBeInTheDocument();
  });

  it("読み込みが長引いた時: 知らせと「もう一度」を足し、押すと読み直す", async () => {
    vi.useFakeTimers();
    const calls = renderSaved(() => new Promise(() => {}));
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(screen.getByText("時間がかかっています。")).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "もう一度" }));
    });
    expect(calls).toHaveLength(2);
    expect(screen.queryByText("時間がかかっています。")).not.toBeInTheDocument();
  });

  it("会話を読み込めなかった時: 札の「もう一度」で読み直して会話へ戻る", async () => {
    let fail = true;
    renderSaved(async () => (fail ? Response.json({}, { status: 503 }) : history()));
    expect(await screen.findByText("会話を読み込めませんでした。")).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "メッセージ" })).not.toBeInTheDocument();
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "もう一度" }));
    expect(await screen.findByRole("textbox", { name: "メッセージ" })).toBeInTheDocument();
    expect(screen.queryByText("会話を読み込めませんでした。")).not.toBeInTheDocument();
  });

  it("オフラインで読み込めなかった時: つながったら読み直せると伝える", async () => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    renderSaved(async () => {
      throw new TypeError("offline");
    });
    expect(await screen.findByText("オフラインです。")).toBeInTheDocument();
    expect(screen.getByText("つながったら、もう一度読み込めます。")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "もう一度" })).toBeEnabled();
  });
});
