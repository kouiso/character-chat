// #309 板「この子との会話をすべて」「履歴をすべて」「一部が残った時」「グループ」。
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  ConversationBulkDeleteSheet,
  type BulkDeleteScope,
} from "./conversation-bulk-delete-sheet";
import { readChatSession, writeActiveConversation } from "../lib/chat-session";
import { GroupDeleteSheet } from "./group-delete-sheet";

const child: BulkDeleteScope = {
  kind: "character",
  characterId: "c1",
  characterName: "霜月 鈴",
  count: 2,
};

const stubResults = (...results: unknown[]) => {
  const fetchMock = vi.fn<typeof fetch>(async () => Response.json(results.shift()));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
};

const renderSheet = (scope: BulkDeleteScope) => {
  const onDone = vi.fn();
  render(<ConversationBulkDeleteSheet scope={scope} onDone={onDone} onClose={vi.fn()} />);
  return onDone;
};

describe("ConversationBulkDeleteSheet", () => {
  afterEach(() => {
    cleanup();
    sessionStorage.clear();
    vi.unstubAllGlobals();
  });

  it("この子との会話をすべて: 件数を出し、残りが無くなるまで続けて消す", async () => {
    const fetchMock = stubResults(
      { deleted: 10, failed: [], pending: 1 },
      { deleted: 1, failed: [], pending: 0 },
    );
    const onDone = renderSheet(child);
    const sheet = screen.getByRole("alertdialog", {
      name: "霜月 鈴との会話を、すべて削除しますか？",
    });
    expect(sheet.textContent).toContain(
      "会話 2 件と、その記憶・アルバムが消えます。元に戻せません。",
    );
    fireEvent.click(screen.getByRole("button", { name: "すべて削除する" }));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/characters/c1/conversations");
  });

  // 消した会話を覚えたままだと「話す」がその会話を開き、送ると 404 になる
  it.each([
    ["この子との会話をすべて", child, null],
    ["履歴をすべて", { kind: "all" } as const, null],
  ])("%s: 消した後は、次に開く会話を覚えていない", async (_name, scope, other) => {
    writeActiveConversation("c1", "old-1");
    writeActiveConversation("c2", "old-2");
    stubResults({ deleted: 1, failed: [], pending: 0 });
    const onDone = renderSheet(scope);
    fireEvent.click(screen.getByRole("button", { name: "すべて削除する" }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(readChatSession("c1").conversationId).toBe(other);
    expect(readChatSession("c2").conversationId).toBe(scope.kind === "all" ? null : "old-2");
    localStorage.clear();
  });

  it("途中の区切りで失敗しても、次に開く会話を覚えていない", async () => {
    writeActiveConversation("c1", "old-1");
    vi.stubGlobal(
      "fetch",
      vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(Response.json({ deleted: 10, failed: [], pending: 1 }))
        .mockResolvedValue(new Response("{}", { status: 500 })),
    );
    renderSheet(child);
    fireEvent.click(screen.getByRole("button", { name: "すべて削除する" }));
    await screen.findByRole("alert");
    expect(readChatSession("c1").conversationId).toBeNull();
    localStorage.clear();
  });

  it("履歴をすべて: 全部の会話の口を呼ぶ", async () => {
    const fetchMock = stubResults({ deleted: 3, failed: [], pending: 0 });
    const onDone = renderSheet({ kind: "all" });
    const sheet = screen.getByRole("alertdialog", { name: "履歴をすべて削除しますか？" });
    expect(sheet.textContent).toContain(
      "これまでの会話と、会話ごとの記憶・アルバムがすべて消えます。元に戻せません。",
    );
    fireEvent.click(screen.getByRole("button", { name: "すべて削除する" }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/conversations");
  });

  it("まとめて消して、一部が残った時: 残った件数を出し、その id を渡してやり直す", async () => {
    const fetchMock = stubResults(
      { deleted: 1, failed: ["v2"], pending: 0 },
      { deleted: 1, failed: [], pending: 0 },
    );
    const onDone = renderSheet(child);
    fireEvent.click(screen.getByRole("button", { name: "すべて削除する" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("会話 1 件を削除できませんでした。");
    expect(alert.textContent).toContain("その会話は残っています。");
    expect(screen.getByRole("alertdialog").textContent).toContain(
      "残っている会話 1 件が消えます。元に戻せません。",
    );
    fireEvent.click(screen.getByRole("button", { name: "もう一度" }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(String(fetchMock.mock.calls[1]?.[1]?.body)).toContain('"retry":["v2"]');
  });

  it("一部が残った後に開き直しても、その id をやり直しへ渡す", async () => {
    stubResults({ deleted: 1, failed: ["v2"], pending: 0 });
    const firstDone = vi.fn();
    const first = render(
      <ConversationBulkDeleteSheet scope={child} onDone={firstDone} onClose={vi.fn()} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "すべて削除する" }));
    await screen.findByRole("alert");
    first.unmount();

    const fetchMock = stubResults({ deleted: 1, failed: [], pending: 0 });
    const secondDone = vi.fn();
    render(<ConversationBulkDeleteSheet scope={child} onDone={secondDone} onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "すべて削除する" }));
    await waitFor(() => expect(secondDone).toHaveBeenCalled());
    expect(String(fetchMock.mock.calls[0]?.[1]?.body)).toContain('"retry":["v2"]');
    expect(sessionStorage.getItem("v2:bulk-delete-failed")).toBeNull();
  });

  it("この子の削除で残った id は、履歴の全消しでもやり直しへ渡す", async () => {
    stubResults({ deleted: 1, failed: ["v2"], pending: 0 });
    const first = render(
      <ConversationBulkDeleteSheet scope={child} onDone={vi.fn()} onClose={vi.fn()} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "すべて削除する" }));
    await screen.findByRole("alert");
    first.unmount();

    const fetchMock = stubResults({ deleted: 1, failed: [], pending: 0 });
    const allDone = vi.fn();
    render(
      <ConversationBulkDeleteSheet scope={{ kind: "all" }} onDone={allDone} onClose={vi.fn()} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "すべて削除する" }));
    await waitFor(() => expect(allDone).toHaveBeenCalled());
    expect(String(fetchMock.mock.calls[0]?.[1]?.body)).toContain('"retry":["v2"]');
    expect(sessionStorage.getItem("v2:bulk-delete-failed")).toBeNull();
  });

  it("この子のやり直しには、ほかの口で残った id を混ぜない", async () => {
    sessionStorage.setItem(
      "v2:bulk-delete-failed",
      JSON.stringify({
        other: "/api/characters/c2/conversations",
      }),
    );
    stubResults({ deleted: 1, failed: [], pending: 0 });
    render(<ConversationBulkDeleteSheet scope={child} onDone={vi.fn()} onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "すべて削除する" }));
    await waitFor(() =>
      expect(sessionStorage.getItem("v2:bulk-delete-failed")).toBe(
        JSON.stringify({ other: "/api/characters/c2/conversations" }),
      ),
    );
  });
});

describe("GroupDeleteSheet", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("グループ: 題を引用して確かめ、DELETE を出す", async () => {
    const fetchMock = stubResults({ deleted: true });
    const onDone = vi.fn();
    render(<GroupDeleteSheet groupId="g1" title="宅飲みの夜" onDone={onDone} onClose={vi.fn()} />);
    const sheet = screen.getByRole("alertdialog", { name: "このグループを削除しますか？" });
    expect(sheet.textContent).toContain("「宅飲みの夜」が消えます。元に戻せません。");
    fireEvent.click(screen.getByRole("button", { name: "削除する" }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(fetchMock).toHaveBeenCalledWith("/api/groups/g1", { method: "DELETE" });
  });
});
