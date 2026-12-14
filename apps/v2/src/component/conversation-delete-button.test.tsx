// #171: 会話削除の入口。確認の文言・DELETE の宛先・失敗時の行き止まり回避を固定する。
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ConversationDeleteButton } from "./conversation-delete-button";

describe("ConversationDeleteButton", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ deleted: true })));
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  const renderButton = (onDeleted = vi.fn()) => {
    render(
      <ConversationDeleteButton
        characterId="char-1"
        characterName="鈴"
        conversationId="conv-1"
        onDeleted={onDeleted}
      />,
    );
    return onDeleted;
  };

  it("入口から確認を開き、板の文言を出す", () => {
    renderButton();
    fireEvent.click(screen.getByRole("button", { name: "会話を削除" }));
    expect(screen.getByText("この会話を削除しますか？")).toBeDefined();
    expect(screen.getByText(/やり取りと、この会話の記憶・アルバムが消えます。/)).toBeDefined();
    expect(screen.getByText("元に戻せません。")).toBeDefined();
    expect(screen.getByRole("button", { name: "やめる" })).toBeDefined();
    expect(screen.getByRole("button", { name: "削除する" })).toBeDefined();
  });

  it("やめるでは消えず、削除するで会話の DELETE を出す", async () => {
    const onDeleted = renderButton();
    fireEvent.click(screen.getByRole("button", { name: "会話を削除" }));
    fireEvent.click(screen.getByRole("button", { name: "やめる" }));
    expect(vi.mocked(fetch)).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "会話を削除" }));
    fireEvent.click(screen.getByRole("button", { name: "削除する" }));
    await waitFor(() => {
      expect(vi.mocked(fetch)).toHaveBeenCalledWith(
        "/api/chat/char-1/conversation?conversationId=conv-1",
        { method: "DELETE" },
      );
    });
    await waitFor(() => expect(onDeleted).toHaveBeenCalledTimes(1));
  });

  it("失敗では板の文を出し、確認を開いたままやり直せる", async () => {
    vi.mocked(fetch).mockResolvedValue(Response.json({ message: "failed" }, { status: 500 }));
    renderButton();
    fireEvent.click(screen.getByRole("button", { name: "会話を削除" }));
    fireEvent.click(screen.getByRole("button", { name: "削除する" }));

    await waitFor(() => {
      expect(screen.getByText("failed")).toBeDefined();
    });
    expect(screen.getByText("削除をやり直せます。")).toBeDefined();
    expect(screen.queryByText("会話は残っています。")).toBeNull();
    expect(screen.getByRole("button", { name: "削除する" })).toBeDefined();
  });

  it("busy の間は二重に DELETE を出さない", async () => {
    let release: (value: Response) => void = () => undefined;
    vi.mocked(fetch).mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
    );
    renderButton();
    fireEvent.click(screen.getByRole("button", { name: "会話を削除" }));
    fireEvent.click(screen.getByRole("button", { name: "削除する" }));
    fireEvent.click(screen.getByRole("button", { name: "削除しています" }));
    release(Response.json({ deleted: true }));
    await waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1));
  });
});
