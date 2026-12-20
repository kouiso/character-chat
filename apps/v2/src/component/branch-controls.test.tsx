import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BranchControls } from "./branch-controls";

// 板 TalkWaiting「返事を再生成している時」。再生成の間は前の返事のそばに
// 「別の返事を書いています」と「止める」を出す。
describe("BranchControls 再生成の待ち（板 TalkWaiting）", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const sibling = { id: "message-1", active: true, turn: 1 };

  const stubFetch = (postImpl: (signal: AbortSignal | null) => Promise<Response>) =>
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === "POST") return postImpl(init.signal ?? null);
        // 系列の読み出し（GET）
        return Response.json({ siblings: [sibling] });
      }),
    );

  const renderControls = () =>
    render(
      <BranchControls
        embedded
        characterId="chara"
        conversationId="conv"
        role="assistant"
        turn={1}
        busy={false}
        onChanged={async () => {}}
        onRewound={() => {}}
      />,
    );

  it("再生成の間は「別の返事を書いています」と「止める」を出す", async () => {
    stubFetch(() => new Promise<Response>(() => {}));
    renderControls();
    fireEvent.click(await screen.findByRole("button", { name: "再生成" }));

    await waitFor(() => screen.getByText("別の返事を書いています"));
    expect(screen.getByRole("button", { name: "止める" })).toBeInTheDocument();
  });

  it("「止める」を押すと再生成を止めて操作へ戻る", async () => {
    stubFetch(
      (signal) =>
        new Promise<Response>((_resolve, reject) => {
          signal?.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError")),
          );
        }),
    );
    renderControls();
    fireEvent.click(await screen.findByRole("button", { name: "再生成" }));
    await waitFor(() => screen.getByText("別の返事を書いています"));

    fireEvent.click(screen.getByRole("button", { name: "止める" }));
    await waitFor(() => expect(screen.queryByText("別の返事を書いています")).toBeNull());
    expect(await screen.findByRole("button", { name: "再生成" })).toBeInTheDocument();
  });
});
