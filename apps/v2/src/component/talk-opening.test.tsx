// 板 TalkFirst 3〜5。始まり方を選んだあと、はじまりの返事を待つ・書けなかった時。
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { readChatSession } from "../lib/chat-session";

import { ChatView } from "./chat-view";
import { clearOpeningsCache } from "./start-sheet";

const DIRECTION = "（夜の居酒屋で。ふたりの関係は飲み友だち）";
const sse = (event: string, data: Record<string, unknown>) =>
  `id: 1\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

// 受付の印（attempt）だけ流して開いたままにする。部屋が書き始めた形。
const writingResponse = () =>
  new Response(
    new ReadableStream({
      start: (controller) => {
        controller.enqueue(new TextEncoder().encode(sse("attempt", { attempt: 1 })));
      },
    }),
  );

const failedResponse = () =>
  new Response(sse("error", { code: "generation_failed", message: "x", terminal: false }));

const doneResponse = () =>
  new Response(sse("done", { conversationId: "c", turn: 1, generationId: null }));

type Sent = { requestId: string; text: string };

const stub = (reply: (sent: Sent[]) => Response) => {
  const sent: Sent[] = [];
  const stops: string[] = [];
  const withdrawals: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const path = String(url);
      if (path.includes("/openings")) {
        return Response.json({ openings: [{ scene: "夜の居酒屋で", relation: "飲み友だち" }] });
      }
      if (path === "/api/chat/a") {
        sent.push(JSON.parse(String(init?.body)));
        return reply(sent);
      }
      if (path.endsWith("/stop")) {
        stops.push(String(init?.body));
        return Response.json({ outcome: "stopped", turn: 1 });
      }
      if (path.endsWith("/withdraw")) {
        withdrawals.push(String(init?.body));
        return Response.json({ turn: 1, history: [], storedTurn: null });
      }
      if (path.includes("/conversations")) return Response.json({ conversations: [] });
      return Response.json({ turn: 1, history: [] });
    }),
  );
  return { sent, stops, withdrawals };
};

const start = async () => {
  render(
    <ChatView characterId="a" characterName="ひなた" newConversationKey={crypto.randomUUID()} />,
  );
  await screen.findByText("夜の居酒屋で");
  fireEvent.click(screen.getByRole("button", { name: "話す" }));
};

const input = () => screen.getByRole("textbox", { name: "メッセージ" });

describe("TalkFirst はじまり", () => {
  afterEach(() => {
    clearOpeningsCache();
    cleanup();
    localStorage.clear();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("はじまりを書いている時: 受け付けられたらシートを閉じ、待ちの文と「止める」を出す", async () => {
    stub(writingResponse);
    await start();
    expect(await screen.findByText("はじまりを書いています")).toBeInTheDocument();
    expect(screen.queryByText("始まり方を選ぶ")).not.toBeInTheDocument();
    expect(screen.queryByText("作成中")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "返事を止める" })).toBeEnabled();
  });

  it("はじまりを書いている時: 「止める」を押しても、始まり方の文は入力欄へ入れない", async () => {
    const { stops } = stub(writingResponse);
    await start();
    await screen.findByText("はじまりを書いています");
    fireEvent.click(screen.getByRole("button", { name: "返事を止める" }));
    await waitFor(() => expect(screen.queryByText("はじまりを書いています")).toBeNull());
    expect(stops).toHaveLength(1);
    expect(input()).toHaveValue("");
    expect(screen.queryByText(DIRECTION)).not.toBeInTheDocument();
    expect(readChatSession("a").pending).toBeNull();
  });

  it("はじまりを書くのに時間がかかっている時: 文を差し替える", async () => {
    vi.useFakeTimers();
    stub(writingResponse);
    render(
      <ChatView characterId="a" characterName="ひなた" newConversationKey={crypto.randomUUID()} />,
    );
    await act(() => vi.advanceTimersByTimeAsync(0));
    fireEvent.click(screen.getByRole("button", { name: "話す" }));
    await act(() => vi.advanceTimersByTimeAsync(15_000));
    expect(screen.getByText("少し時間がかかっています")).toBeInTheDocument();
    expect(screen.queryByText("はじまりを書いています")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "返事を止める" })).toBeInTheDocument();
  });

  it("はじまりを書けなかった時: 「もう一度」で同じ受付を作り直す", async () => {
    const { sent } = stub((all) => (all.length === 1 ? failedResponse() : doneResponse()));
    await start();
    expect(await screen.findByText("はじまりを書けませんでした。")).toBeInTheDocument();
    expect(screen.getByText("先に話しかけても始められます。")).toBeInTheDocument();
    expect(screen.queryByText("返事が届きませんでした。")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "もう一度" }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1].requestId).toBe(sent[0].requestId);
  });

  it("はじまりを書けなかった時: 先に話しかけると、はじまりを取り下げてから送る", async () => {
    const { sent, withdrawals } = stub((all) =>
      all.length === 1 ? failedResponse() : doneResponse(),
    );
    await start();
    await screen.findByText("はじまりを書けませんでした。");
    fireEvent.change(input(), { target: { value: "こんばんは" } });
    fireEvent.click(screen.getByRole("button", { name: "送信" }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(withdrawals).toHaveLength(1);
    expect(sent[1].text).toBe("こんばんは");
    expect(sent[1].requestId).not.toBe(sent[0].requestId);
    await waitFor(() => expect(screen.queryByText("はじまりを書けませんでした。")).toBeNull());
    expect(screen.queryByText(DIRECTION)).not.toBeInTheDocument();
  });
});
