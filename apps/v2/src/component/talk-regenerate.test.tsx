// 板 TalkWaiting 4「返事を再生成している時」。待ちの文と「止める」。
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { writeChatSession } from "../lib/chat-session";

import { ChatView } from "./chat-view";

const history = {
  turn: 2,
  history: [
    { id: "u1", turn: 1, role: "user", content: "ただいま" },
    { id: "a1", turn: 1, role: "assistant", content: "おかえり。" },
  ],
};

const stub = () => {
  writeChatSession("a", { version: 1, conversationId: "conversation-a", pending: null });
  const regenerations: { requestId?: string }[] = [];
  const stops: { requestId?: string }[] = [];
  let release: (response: Response) => void = () => {};
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const path = String(url);
      if (init?.method === "POST" && path.endsWith("/branch")) {
        regenerations.push(JSON.parse(String(init.body)));
        return new Promise<Response>((resolve) => {
          release = resolve;
        });
      }
      if (path.endsWith("/stop")) {
        stops.push(JSON.parse(String(init?.body)));
        release(Response.json({ siblings: [], stopped: true }));
        return Response.json({ code: "missing" }, { status: 404 });
      }
      if (path.includes("/branch?")) return Response.json({ siblings: [] });
      if (path.includes("/history")) return Response.json(history);
      return Response.json({ marks: [], suggestions: [] });
    }),
  );
  render(<ChatView characterId="a" characterName="鈴" />);
  return { regenerations, stops };
};

describe("TalkWaiting 再生成", () => {
  afterEach(() => {
    cleanup();
    localStorage.clear();
    vi.unstubAllGlobals();
  });

  it("返事を再生成している時: 待ちの文と「止める」を出し、止めると同じ受付を止める", async () => {
    const { regenerations, stops } = stub();
    fireEvent.click(await screen.findByRole("button", { name: "再生成" }));
    expect(await screen.findByText("別の返事を書いています")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "送信" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "返事を止める" }));
    await waitFor(() => expect(screen.queryByText("別の返事を書いています")).toBeNull());
    expect(stops[0]?.requestId).toBe(regenerations[0]?.requestId);
    expect(screen.getByRole("button", { name: "送信" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
