// #171/#309: 会話削除の入口。板の文言・DELETE の宛先・待ちと失敗を固定する。
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { readChatSession, writeActiveConversation } from "../lib/chat-session";
import { ConversationDeleteButton } from "./conversation-delete-button";

const DELETE_URL = "/api/chat/char-1/conversation?conversationId=conv-1";

const deleteCalls = () =>
  vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === "DELETE");

const stubFetch = (remove: () => Promise<Response>) => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) =>
      init?.method === "DELETE"
        ? remove()
        : Response.json({ conversations: [{ id: "conv-1", name: "朝の散歩", updatedAt: 1 }] }),
    ),
  );
};

describe("ConversationDeleteButton", () => {
  beforeEach(() => stubFetch(async () => Response.json({ deleted: true })));
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  const openSheet = () => {
    const onDeleted = vi.fn();
    const onOpenChange = vi.fn();
    render(
      <ConversationDeleteButton
        characterId="char-1"
        characterName="鈴"
        conversationId="conv-1"
        onDeleted={onDeleted}
        onOpenChange={onOpenChange}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "会話を削除" }));
    return { onDeleted, onOpenChange };
  };

  it("会話: 会話の名前を引用して確かめる", async () => {
    const { onOpenChange } = openSheet();
    const sheet = screen.getByRole("alertdialog", { name: "この会話を削除しますか？" });
    expect(sheet.textContent).toContain("この会話の記憶・アルバムが消えます。元に戻せません。");
    await waitFor(() => expect(sheet.textContent).toContain("「朝の散歩」のやり取りと、"));
    expect(onOpenChange).toHaveBeenCalledWith(true);
    fireEvent.click(screen.getByRole("button", { name: "やめる" }));
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
    expect(deleteCalls()).toHaveLength(0);
  });

  it("削除するで会話の DELETE を出す", async () => {
    const { onDeleted } = openSheet();
    fireEvent.click(screen.getByRole("button", { name: "削除する" }));
    await waitFor(() => expect(onDeleted).toHaveBeenCalledTimes(1));
    expect(deleteCalls()).toEqual([[DELETE_URL, { method: "DELETE" }]]);
  });

  it.each([
    ["覚えている会話を消すと忘れる", "conv-1", null],
    ["ほかの会話を覚えていれば残す", "conv-2", "conv-2"],
  ])("%s", async (_name, remembered, after) => {
    writeActiveConversation("char-1", remembered);
    const { onDeleted } = openSheet();
    fireEvent.click(screen.getByRole("button", { name: "削除する" }));
    await waitFor(() => expect(onDeleted).toHaveBeenCalledTimes(1));
    expect(readChatSession("char-1").conversationId).toBe(after);
    localStorage.clear();
  });

  it("消せなかった時: 「会話は残っています。」を出し、もう一度でやり直せる", async () => {
    stubFetch(async () => Response.json({ message: "server text" }, { status: 500 }));
    const { onDeleted } = openSheet();
    fireEvent.click(screen.getByRole("button", { name: "削除する" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("会話を削除できませんでした。");
    expect(alert.textContent).toContain("会話は残っています。");
    expect(screen.queryByText("server text")).toBeNull();
    expect(screen.getByRole("button", { name: "もう一度" })).toBeEnabled();
    expect(onDeleted).not.toHaveBeenCalled();
  });

  it("消している間: 「削除しています」で二重に DELETE を出さない", async () => {
    stubFetch(() => new Promise<Response>(() => undefined));
    openSheet();
    fireEvent.click(screen.getByRole("button", { name: "削除する" }));
    fireEvent.click(screen.getByRole("button", { name: "削除しています" }));
    expect(deleteCalls()).toHaveLength(1);
  });
});
