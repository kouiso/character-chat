import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ConversationForeshadowPanel } from "./chat-foreshadow";

const lockedRow = {
  id: "fs-1",
  hint: "古い手紙",
  condition: "約束に触れた時",
  reveal: null,
  ord: 0,
  unlockedTurn: null,
  unlockedBy: null,
};
const unlockedRow = {
  ...lockedRow,
  reveal: "差出人は姉",
  unlockedTurn: 3,
  unlockedBy: "manual" as const,
};

const listResponse = (rows: unknown[]) => Response.json({ foreshadows: rows });

describe("ConversationForeshadowPanel", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("未解放は reveal を見せず、手で解放すると次の状態へ替わる", async () => {
    const posts: unknown[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === "POST") {
          posts.push(JSON.parse(String(init.body)));
          return listResponse([unlockedRow]);
        }
        return listResponse([lockedRow]);
      }),
    );
    render(
      <ConversationForeshadowPanel
        characterId="char"
        conversationId="conv"
        disabled={false}
        refreshKey={1}
      />,
    );

    expect(await screen.findByText("古い手紙")).toBeInTheDocument();
    expect(screen.queryByText("差出人は姉")).not.toBeInTheDocument();
    expect(screen.getByText("未解放")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "解放する" }));
    await waitFor(() => expect(screen.getByText("差出人は姉")).toBeInTheDocument());
    expect(posts).toEqual([{ action: "unlock", conversationId: "conv", foreshadowId: "fs-1" }]);
    expect(screen.getByText("手で解放済み")).toBeInTheDocument();
  });

  it("解放済みは取り消せる", async () => {
    const posts: unknown[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === "POST") {
          posts.push(JSON.parse(String(init.body)));
          return listResponse([lockedRow]);
        }
        return listResponse([unlockedRow]);
      }),
    );
    render(
      <ConversationForeshadowPanel
        characterId="char"
        conversationId="conv"
        disabled={false}
        refreshKey={1}
      />,
    );

    expect(await screen.findByText("差出人は姉")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "解放を取り消す" }));
    await waitFor(() => expect(screen.getByText("未解放")).toBeInTheDocument());
    expect(posts).toEqual([{ action: "lock", conversationId: "conv", foreshadowId: "fs-1" }]);
    expect(screen.queryByText("差出人は姉")).not.toBeInTheDocument();
  });

  it("最初の読み込みに失敗した時は失敗を出す", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ code: "server_error" }, { status: 500 })),
    );
    render(
      <ConversationForeshadowPanel
        characterId="char"
        conversationId="conv"
        disabled={false}
        refreshKey={1}
      />,
    );
    expect(await screen.findByRole("alert")).toHaveTextContent("伏線を読み込めませんでした。");
  });

  it("ストーリーの無い会話ではパネルを出さない", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ code: "not_found" }, { status: 404 })),
    );
    const { container } = render(
      <ConversationForeshadowPanel
        characterId="char"
        conversationId="conv"
        disabled={false}
        refreshKey={1}
      />,
    );
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });
});
