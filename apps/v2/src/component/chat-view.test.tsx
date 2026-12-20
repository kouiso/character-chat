import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { ReactNode } from "react";

import { readChatSession, writeChatSession } from "../lib/chat-session";

import { ChatView, hasVisibleCurrentReply } from "./chat-view";

// Link だけ素の a へ替える（params は $id へ埋める）。router 全体はこの部品の試験には要らない。
vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    Link: ({
      to,
      params,
      children,
      className,
      ...rest
    }: {
      to: string;
      params?: Record<string, string>;
      children: ReactNode;
      className?: string;
    }) => {
      let href = to;
      for (const [key, value] of Object.entries(params ?? {}))
        href = href.replace(`$${key}`, value);
      return (
        <a href={href} className={className} {...rest}>
          {children}
        </a>
      );
    },
  };
});

describe("ChatView", () => {
  afterEach(() => {
    cleanup();
    localStorage.clear();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
  it("返事の本文が末尾へ出るまでは、届いた扱いにしない", () => {
    expect(
      hasVisibleCurrentReply([
        { role: "user", text: "質問" },
        { role: "assistant", text: "", pending: true },
      ]),
    ).toBe(false);
    expect(
      hasVisibleCurrentReply([
        { role: "assistant", text: "前の返事", turn: 1 },
        { role: "user", text: "質問" },
        { role: "assistant", text: "", pending: true },
      ]),
    ).toBe(false);
    expect(
      hasVisibleCurrentReply([
        { role: "user", text: "質問" },
        { role: "assistant", text: "最初の返事片" },
        { role: "assistant", text: "", pending: true },
      ]),
    ).toBe(true);
  });

  it("心の声を隠している時は、心の声だけでは届いた扱いにしない", () => {
    const innerOnly = [
      { role: "user" as const, text: "質問" },
      { role: "assistant" as const, text: "<inner>まだ何も言えない。</inner>" },
    ];

    expect(hasVisibleCurrentReply(innerOnly, false)).toBe(false);
    expect(hasVisibleCurrentReply(innerOnly, true)).toBe(true);
    expect(
      hasVisibleCurrentReply(
        [
          { role: "user", text: "質問" },
          { role: "assistant", text: "<inner>緊張する。</inner><dialogue>こんにちは。</dialogue>" },
        ],
        false,
      ),
    ).toBe(true);
  });

  it("見えた返事の後ろに隠した心の声の断片が来ても、届いた扱いを保つ", () => {
    expect(
      hasVisibleCurrentReply(
        [
          { role: "user", text: "質問" },
          { role: "assistant", text: "<dialogue>先に見えた台詞。</dialogue>" },
          { role: "assistant", text: "<inner>まだ隠している心の声。</inner>" },
          { role: "assistant", text: "", pending: true },
        ],
        false,
      ),
    ).toBe(true);
  });

  it("キャラ名と入力フォームを描画する", () => {
    render(<ChatView characterId="char-koharu-ex" characterName="小春" />);

    expect(screen.getByText("小春")).toBeInTheDocument();
    expect(screen.getByPlaceholderText("なに話す？")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "送信" })).toBeDisabled();
  });

  it("入力欄は複数行で、貼り付けた改行が保たれる", () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ turn: 1, history: [] })),
    );
    render(<ChatView characterId="a" characterName="案内役" />);
    const box = screen.getByRole("textbox", { name: "メッセージ" });

    expect(box.tagName).toBe("TEXTAREA");
    fireEvent.change(box, { target: { value: "動く。\n「こんにちは」" } });
    expect(box).toHaveValue("動く。\n「こんにちは」");
  });

  it("Enter は送信し、Shift+Enter と変換中の Enter は送信しない", async () => {
    const posts: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        void url;
        if (init?.method === "POST") {
          posts.push(String(init.body));
          return new Response(
            'id: 1\nevent: done\ndata: {"conversationId":"conversation-a","turn":1,"generationId":null}\n\n',
          );
        }
        return Response.json({ turn: 1, history: [] });
      }),
    );
    render(<ChatView characterId="a" characterName="案内役" />);
    const box = screen.getByRole("textbox", { name: "メッセージ" });

    fireEvent.keyDown(box, { key: "Enter" });
    expect(posts).toHaveLength(0);

    fireEvent.change(box, { target: { value: "一行目" } });
    fireEvent.keyDown(box, { key: "Enter", shiftKey: true });
    await act(async () => Promise.resolve());
    expect(posts).toHaveLength(0);

    fireEvent.keyDown(box, { key: "Enter", isComposing: true });
    await act(async () => Promise.resolve());
    expect(posts).toHaveLength(0);

    fireEvent.keyDown(box, { key: "Enter", keyCode: 229 });
    await act(async () => Promise.resolve());
    expect(posts).toHaveLength(0);

    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toContain("一行目");
  });

  it("上限を超えた入力では Enter を押しても送信しない", async () => {
    const posts: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        void url;
        if (init?.method === "POST") posts.push(String(init.body));
        return Response.json({ turn: 1, history: [] });
      }),
    );
    render(<ChatView characterId="a" characterName="案内役" />);
    const box = screen.getByRole("textbox", { name: "メッセージ" });
    fireEvent.change(box, { target: { value: "あ".repeat(4001) } });

    fireEvent.keyDown(box, { key: "Enter" });
    await act(async () => Promise.resolve());
    expect(posts).toHaveLength(0);
  });

  it("画像作成中は入力欄が無効で、Enter を押しても送信しない", async () => {
    writeChatSession("a", { version: 1, conversationId: "conversation-a", pending: null });
    const chatPosts: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        const path = String(url);
        if (init?.method === "POST" && path.endsWith("/images")) {
          return new Promise<Response>(() => {});
        }
        if (init?.method === "POST" && path.endsWith("/api/chat/a")) {
          chatPosts.push(String(init.body));
        }
        return Response.json({ turn: 2, history: [] });
      }),
    );
    render(
      <ChatView characterId="a" characterName="案内役" initialConversationId="conversation-a" />,
    );
    const box = screen.getByRole("textbox", { name: "メッセージ" });
    fireEvent.change(box, { target: { value: "画像の間に書く" } });

    fireEvent.click(screen.getByRole("button", { name: /ひらく/ }));
    const imageButton = screen.getByRole("button", { name: /画像をもらう/ });
    await waitFor(() => expect(imageButton).toBeEnabled());
    fireEvent.click(imageButton);
    await waitFor(() => expect(box).toBeDisabled());

    fireEvent.keyDown(box, { key: "Enter" });
    await act(async () => Promise.resolve());
    expect(chatPosts).toHaveLength(0);
  });

  it("入力欄は内容の高さへ伸び縮みし、180px を超えると内側で巻ける", () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ turn: 1, history: [] })),
    );
    render(<ChatView characterId="a" characterName="案内役" />);
    const box = screen.getByRole("textbox", { name: "メッセージ" });
    Object.defineProperty(box, "scrollHeight", { configurable: true, value: 180 });
    fireEvent.change(box, { target: { value: "ちょうど上限" } });
    expect(box).toHaveStyle({ height: "180px", overflowY: "hidden" });

    Object.defineProperty(box, "scrollHeight", { configurable: true, value: 181 });
    fireEvent.change(box, { target: { value: "長い入力" } });
    expect(box).toHaveStyle({ height: "180px", overflowY: "auto" });

    Object.defineProperty(box, "scrollHeight", { configurable: true, value: 72 });
    fireEvent.change(box, { target: { value: "短くした" } });
    expect(box).toHaveStyle({ height: "72px", overflowY: "hidden" });
  });

  it("空の会話では「初回のひとこと」が冒頭に出て、送った後も残る", async () => {
    writeChatSession("a", { version: 1, conversationId: null, pending: null });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) =>
        init?.method === "POST"
          ? new Response(
              'id: 1\nevent: done\ndata: {"conversationId":"conversation-a","turn":1,"generationId":null}\n\n',
            )
          : Response.json({
              turn: 2,
              history: [
                { id: "m1", turn: 1, role: "user", content: "よろしく" },
                { id: "m2", turn: 1, role: "assistant", content: "よろしくね" },
              ],
            }),
      ),
    );
    render(
      <ChatView
        characterId="a"
        characterName="案内役"
        characterGreeting="はじめまして、案内役です"
      />,
    );
    expect(screen.getByText("はじめまして、案内役です")).toBeInTheDocument();
    fireEvent.change(screen.getByRole("textbox", { name: "メッセージ" }), {
      target: { value: "よろしく" },
    });
    fireEvent.click(screen.getByRole("button", { name: "送信" }));
    await screen.findByText("よろしくね");
    expect(screen.getByText("はじめまして、案内役です")).toBeInTheDocument();
    expect(screen.queryByText("作成中")).not.toBeInTheDocument();
    expect(screen.queryByText(/^\d+秒$/)).not.toBeInTheDocument();
  });

  it("初回は直近の分だけ表示し、さかのぼる操作で古い分を前へ足す", async () => {
    writeChatSession("a", { version: 1, conversationId: "conversation-a", pending: null });
    const historyUrls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: RequestInfo | URL) => {
        const path = String(url);
        if (!path.includes("/history?")) return Response.json({ turn: 3, history: [] });
        historyUrls.push(path);
        const beforeTurn = new URLSearchParams(path.split("?")[1]).get("beforeTurn");
        if (beforeTurn === "3") {
          return Response.json({
            turn: 4,
            hasMore: false,
            nextBeforeTurn: null,
            history: [
              { id: "m-old-user", turn: 1, role: "user", content: "古い質問" },
              { id: "m-old-assistant", turn: 1, role: "assistant", content: "古い返事" },
              { id: "m-older-user", turn: 2, role: "user", content: "次に古い質問" },
              { id: "m-older-assistant", turn: 2, role: "assistant", content: "次に古い返事" },
            ],
          });
        }
        return Response.json({
          turn: 4,
          hasMore: true,
          nextBeforeTurn: 3,
          history: [
            { id: "m-new-user", turn: 3, role: "user", content: "新しい質問" },
            { id: "m-new-assistant", turn: 3, role: "assistant", content: "新しい返事" },
          ],
        });
      }),
    );

    render(<ChatView characterId="a" characterName="案内役" />);
    await screen.findByText("新しい返事");
    expect(screen.queryByText("古い返事")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "前の発言を読む" }));

    await screen.findByText("古い返事");
    expect(screen.queryByRole("button", { name: "前の発言を読む" })).toBeNull();
    const older = screen.getByText("古い返事");
    const newer = screen.getByText("新しい返事");
    expect(older.compareDocumentPosition(newer) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
    expect(historyUrls.some((path) => path.includes("beforeTurn=3"))).toBe(true);
  });

  it("返信後の読み直しは届いたターンだけを取り、読み済みの古い分を残す", async () => {
    writeChatSession("a", { version: 1, conversationId: "conversation-a", pending: null });
    const historyUrls: string[] = [];
    let sent = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        const path = String(url);
        if (init?.method === "POST") {
          sent = true;
          return new Response(
            'id: 1\nevent: done\ndata: {"conversationId":"conversation-a","turn":2,"generationId":null}\n\n',
          );
        }
        if (!path.includes("/history?")) return Response.json({ turn: 2, history: [] });
        historyUrls.push(path);
        const params = new URLSearchParams(path.split("?")[1]);
        if (params.get("fromTurn") === "2") {
          return Response.json({
            turn: 3,
            history: [
              { id: "m-new-user", turn: 2, role: "user", content: "新しい質問" },
              { id: "m-new-assistant", turn: 2, role: "assistant", content: "新しい返事" },
            ],
          });
        }
        return Response.json({
          turn: 2,
          hasMore: false,
          nextBeforeTurn: null,
          history: [
            { id: "m-old-user", turn: 1, role: "user", content: "古い質問" },
            { id: "m-old-assistant", turn: 1, role: "assistant", content: "古い返事" },
          ],
        });
      }),
    );

    render(<ChatView characterId="a" characterName="案内役" />);
    await screen.findByText("古い返事");
    fireEvent.change(screen.getByRole("textbox", { name: "メッセージ" }), {
      target: { value: "新しい質問" },
    });
    fireEvent.click(screen.getByRole("button", { name: "送信" }));

    await screen.findByText("新しい返事");
    expect(sent).toBe(true);
    expect(screen.getByText("古い返事")).toBeInTheDocument();
    const historiesAfterSend = historyUrls.slice(1);
    expect(historiesAfterSend).toHaveLength(1);
    expect(historiesAfterSend[0]).toContain("fromTurn=2");
    const older = screen.getByText("古い返事");
    const newer = screen.getByText("新しい返事");
    expect(older.compareDocumentPosition(newer) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
  });

  it("画像を作った後の読み直しでは、さかのぼりの入口の状態も現在のページへ合わせる", async () => {
    writeChatSession("a", { version: 1, conversationId: "conversation-a", pending: null });
    let imageCreated = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        const path = String(url);
        if (init?.method === "POST" && path.endsWith("/images")) {
          imageCreated = true;
          return Response.json({ messageId: "img1", imageUrl: "/api/media/img1" });
        }
        if (!path.includes("/history?")) return Response.json({ turn: 4, history: [] });
        const params = new URLSearchParams(path.split("?")[1]);
        if (params.get("beforeTurn") === "3") {
          return Response.json({
            turn: 4,
            hasMore: false,
            nextBeforeTurn: null,
            history: [
              { id: "m-old-user", turn: 1, role: "user", content: "古い質問" },
              { id: "m-old-assistant", turn: 1, role: "assistant", content: "古い返事" },
            ],
          });
        }
        if (imageCreated) {
          const fullRange = params.get("fromTurn") === "1";
          return Response.json({
            turn: 5,
            hasMore: false,
            nextBeforeTurn: null,
            history: [
              ...(fullRange
                ? [
                    { id: "m-old-user", turn: 1, role: "user", content: "古い質問" },
                    { id: "m-old-assistant", turn: 1, role: "assistant", content: "古い返事" },
                    { id: "m-new-user", turn: 3, role: "user", content: "新しい質問" },
                    { id: "m-new-assistant", turn: 3, role: "assistant", content: "新しい返事" },
                  ]
                : []),
              { id: "m-image", turn: 4, role: "assistant", content: "（画像を生成した）" },
            ],
          });
        }
        return Response.json({
          turn: 4,
          hasMore: true,
          nextBeforeTurn: 3,
          history: [
            { id: "m-new-user", turn: 3, role: "user", content: "新しい質問" },
            { id: "m-new-assistant", turn: 3, role: "assistant", content: "新しい返事" },
          ],
        });
      }),
    );

    render(<ChatView characterId="a" characterName="案内役" />);
    await screen.findByText("新しい返事");
    fireEvent.click(screen.getByRole("button", { name: "前の発言を読む" }));
    await screen.findByText("古い返事");
    expect(screen.queryByRole("button", { name: "前の発言を読む" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /ひらく/ }));
    fireEvent.click(screen.getByRole("button", { name: /画像をもらう/ }));

    await screen.findByText("（画像を生成した）");
    expect(screen.getByText("古い返事")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "前の発言を読む" })).toBeNull();
  });

  it("画像履歴から消した後の読み直しでも、さかのぼりの入口の状態を現在のページへ合わせる", async () => {
    writeChatSession("a", { version: 1, conversationId: "conversation-a", pending: null });
    let deleted = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        const path = String(url);
        if (path.includes("/images?")) {
          if (init?.method === "DELETE") {
            deleted = true;
            return Response.json({ ok: true });
          }
          return Response.json({
            images: deleted
              ? []
              : [
                  {
                    messageId: "m-image",
                    imageUrl: "/api/media/m-image",
                    generationId: null,
                    groupId: null,
                    panelIndex: null,
                    mediaKind: "image",
                    turn: 3,
                    createdAt: 1,
                  },
                ],
          });
        }
        if (!path.includes("/history?")) return Response.json({ turn: 4, history: [] });
        const params = new URLSearchParams(path.split("?")[1]);
        if (params.get("beforeTurn") === "3") {
          return Response.json({
            turn: 4,
            hasMore: false,
            nextBeforeTurn: null,
            history: [
              { id: "m-old-user", turn: 1, role: "user", content: "古い質問" },
              { id: "m-old-assistant", turn: 1, role: "assistant", content: "古い返事" },
            ],
          });
        }
        return Response.json({
          turn: 4,
          hasMore: true,
          nextBeforeTurn: 3,
          history: [
            { id: "m-new-user", turn: 3, role: "user", content: "新しい質問" },
            { id: "m-new-assistant", turn: 3, role: "assistant", content: "新しい返事" },
          ],
        });
      }),
    );

    render(<ChatView characterId="a" characterName="案内役" />);
    await screen.findByText("新しい返事");
    fireEvent.click(screen.getByRole("button", { name: "前の発言を読む" }));
    await screen.findByText("古い返事");
    expect(screen.queryByRole("button", { name: "前の発言を読む" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "メニュー" }));
    fireEvent.click(screen.getByRole("button", { name: "画像履歴" }));
    fireEvent.click(await screen.findByRole("button", { name: "消す" }));
    fireEvent.click(screen.getByRole("button", { name: "本当に消す" }));

    await screen.findByText("この会話で生成した画像はまだありません。");
    expect(screen.getByRole("button", { name: "前の発言を読む" })).toBeInTheDocument();
  });

  it("古いページの応答より先に履歴全体が読み直された時は、遅れた古いページで入口を戻さない", async () => {
    writeChatSession("a", { version: 1, conversationId: "conversation-a", pending: null });
    let imageCreated = false;
    let resolveOlder: ((response: Response) => void) | undefined;
    const olderResponse = new Promise<Response>((resolve) => {
      resolveOlder = resolve;
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        const path = String(url);
        if (init?.method === "POST" && path.endsWith("/images")) {
          imageCreated = true;
          return Response.json({ messageId: "img1", imageUrl: "/api/media/img1" });
        }
        if (!path.includes("/history?")) return Response.json({ turn: 4, history: [] });
        const params = new URLSearchParams(path.split("?")[1]);
        if (params.get("beforeTurn") === "3") return olderResponse;
        if (imageCreated) {
          return Response.json({
            turn: 5,
            hasMore: true,
            nextBeforeTurn: 3,
            history: [{ id: "m-image", turn: 4, role: "assistant", content: "（画像を生成した）" }],
          });
        }
        return Response.json({
          turn: 4,
          hasMore: true,
          nextBeforeTurn: 3,
          history: [
            { id: "m-new-user", turn: 3, role: "user", content: "新しい質問" },
            { id: "m-new-assistant", turn: 3, role: "assistant", content: "新しい返事" },
          ],
        });
      }),
    );

    render(<ChatView characterId="a" characterName="案内役" />);
    await screen.findByText("新しい返事");
    fireEvent.click(screen.getByRole("button", { name: "前の発言を読む" }));
    fireEvent.click(screen.getByRole("button", { name: /ひらく/ }));
    fireEvent.click(screen.getByRole("button", { name: /画像をもらう/ }));
    await screen.findByText("（画像を生成した）");

    resolveOlder?.(
      Response.json({
        turn: 4,
        hasMore: false,
        nextBeforeTurn: null,
        history: [
          { id: "m-old-user", turn: 1, role: "user", content: "古い質問" },
          { id: "m-old-assistant", turn: 1, role: "assistant", content: "古い返事" },
        ],
      }),
    );
    await act(async () => {});

    expect(screen.queryByText("古い返事")).toBeNull();
    expect(screen.getByRole("button", { name: "前の発言を読む" })).toBeInTheDocument();
  });

  it("さかのぼりの途中に新しい返信が届いても、読み込んだ古い分と新しい分の並びを残す", async () => {
    writeChatSession("a", { version: 1, conversationId: "conversation-a", pending: null });
    let resolveOlder: ((response: Response) => void) | undefined;
    let resolveTail: ((response: Response) => void) | undefined;
    const olderResponse = new Promise<Response>((resolve) => {
      resolveOlder = resolve;
    });
    const tailResponse = new Promise<Response>((resolve) => {
      resolveTail = resolve;
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        const path = String(url);
        if (init?.method === "POST") {
          return new Response(
            'id: 1\nevent: done\ndata: {"conversationId":"conversation-a","turn":4,"generationId":null}\n\n',
          );
        }
        if (!path.includes("/history?")) return Response.json({ turn: 4, history: [] });
        const params = new URLSearchParams(path.split("?")[1]);
        if (params.get("beforeTurn") === "3") return olderResponse;
        if (params.get("fromTurn") === "4") return tailResponse;
        return Response.json({
          turn: 4,
          hasMore: true,
          nextBeforeTurn: 3,
          history: [
            { id: "m-newest-user", turn: 3, role: "user", content: "直近の質問" },
            { id: "m-newest-assistant", turn: 3, role: "assistant", content: "直近の返事" },
          ],
        });
      }),
    );

    render(<ChatView characterId="a" characterName="案内役" />);
    await screen.findByText("直近の返事");
    fireEvent.click(screen.getByRole("button", { name: "前の発言を読む" }));
    fireEvent.change(screen.getByRole("textbox", { name: "メッセージ" }), {
      target: { value: "新しい質問" },
    });
    fireEvent.click(screen.getByRole("button", { name: "送信" }));
    await waitFor(() => expect(resolveTail).toBeDefined());

    resolveOlder?.(
      Response.json({
        turn: 4,
        hasMore: false,
        nextBeforeTurn: null,
        history: [
          { id: "m-old-user", turn: 1, role: "user", content: "古い質問" },
          { id: "m-old-assistant", turn: 1, role: "assistant", content: "古い返事" },
          { id: "m-older-user", turn: 2, role: "user", content: "次に古い質問" },
          { id: "m-older-assistant", turn: 2, role: "assistant", content: "次に古い返事" },
        ],
      }),
    );
    resolveTail?.(
      Response.json({
        turn: 5,
        history: [
          { id: "m-tail-user", turn: 4, role: "user", content: "新しい質問" },
          { id: "m-tail-assistant", turn: 4, role: "assistant", content: "新しい返事" },
        ],
      }),
    );

    await screen.findByText("新しい返事");
    await waitFor(() => expect(screen.getByText("古い返事")).toBeInTheDocument());
    const older = screen.getByText("古い返事");
    const newest = screen.getByText("新しい返事");
    expect(older.compareDocumentPosition(newest) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
  });

  it("未読み込みの古い発言のしおりを選ぶと、対象のページを読んでから移動する", async () => {
    writeChatSession("a", { version: 1, conversationId: "conversation-a", pending: null });
    const scrollSpy = vi.fn(function (this: HTMLElement) {
      const log = this.closest(".v2-chat-log");
      if (log instanceof HTMLElement) {
        log.scrollTop = 100;
        fireEvent.scroll(log);
      }
    });
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      value: scrollSpy,
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: RequestInfo | URL) => {
        const path = String(url);
        if (path.includes("/marks")) {
          if (path.includes("detail=bookmark")) {
            return Response.json({
              marks: [],
              bookmarks: [{ messageId: "m-old-assistant", turn: 1, excerpt: "古い返事" }],
            });
          }
          return Response.json({ marks: [] });
        }
        if (!path.includes("/history?")) return Response.json({ turn: 4, history: [] });
        const params = new URLSearchParams(path.split("?")[1]);
        if (params.get("beforeTurn") === "3") {
          return Response.json({
            turn: 4,
            hasMore: false,
            nextBeforeTurn: null,
            history: [
              { id: "m-old-user", turn: 1, role: "user", content: "古い質問" },
              { id: "m-old-assistant", turn: 1, role: "assistant", content: "古い返事" },
            ],
          });
        }
        return Response.json({
          turn: 4,
          hasMore: true,
          nextBeforeTurn: 3,
          history: [
            { id: "m-new-user", turn: 3, role: "user", content: "新しい質問" },
            { id: "m-new-assistant", turn: 3, role: "assistant", content: "新しい返事" },
          ],
        });
      }),
    );
    render(<ChatView characterId="a" characterName="案内役" />);
    await screen.findByText("新しい返事");
    const log = document.querySelector<HTMLElement>(".v2-chat-log");
    if (!log) throw new Error("会話ログがない");
    Object.defineProperty(log, "scrollHeight", { configurable: true, value: 1000 });
    Object.defineProperty(log, "clientHeight", { configurable: true, value: 200 });
    Object.defineProperty(log, "scrollTop", { configurable: true, writable: true, value: 800 });

    fireEvent.click(screen.getByRole("button", { name: /ひらく/ }));
    fireEvent.click(screen.getByRole("button", { name: /しおり/ }));
    fireEvent.click(await screen.findByRole("button", { name: "古い返事" }));

    await waitFor(() =>
      expect(document.querySelector('[data-message-id="m-old-assistant"]')).not.toBeNull(),
    );
    expect(scrollSpy).toHaveBeenCalled();
    expect(log.scrollTop).toBe(100);
  });

  it("未読み込みの古い画像を画像履歴から選ぶと、対象のページを読んでから移動する", async () => {
    writeChatSession("a", { version: 1, conversationId: "conversation-a", pending: null });
    const scrollSpy = vi.fn();
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      value: scrollSpy,
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: RequestInfo | URL) => {
        const path = String(url);
        if (path.includes("/images?")) {
          return Response.json({
            images: [
              {
                messageId: "m-old-image",
                imageUrl: "/api/media/m-old-image",
                generationId: null,
                groupId: null,
                panelIndex: null,
                mediaKind: "image",
                turn: 1,
                createdAt: 1,
              },
            ],
          });
        }
        if (path.includes("/marks")) return Response.json({ marks: [] });
        if (!path.includes("/history?")) return Response.json({ turn: 4, history: [] });
        const params = new URLSearchParams(path.split("?")[1]);
        if (params.get("beforeTurn") === "3") {
          return Response.json({
            turn: 4,
            hasMore: false,
            nextBeforeTurn: null,
            history: [
              {
                id: "m-old-image",
                turn: 1,
                role: "assistant",
                content: "（画像を生成した）",
                imageUrl: "/api/media/m-old-image",
              },
            ],
          });
        }
        return Response.json({
          turn: 4,
          hasMore: true,
          nextBeforeTurn: 3,
          history: [
            { id: "m-new-user", turn: 3, role: "user", content: "新しい質問" },
            { id: "m-new-assistant", turn: 3, role: "assistant", content: "新しい返事" },
          ],
        });
      }),
    );
    render(<ChatView characterId="a" characterName="案内役" />);
    await screen.findByText("新しい返事");

    fireEvent.click(screen.getByRole("button", { name: "メニュー" }));
    fireEvent.click(screen.getByRole("button", { name: "画像履歴" }));
    fireEvent.click(await screen.findByRole("button", { name: "会話へ" }));

    await waitFor(() =>
      expect(document.querySelector('[data-image-src="/api/media/m-old-image"]')).not.toBeNull(),
    );
    expect(scrollSpy).toHaveBeenCalled();
  });

  it("返答スタイルが選択肢なら候補の入切がオフでも返事のあとに分かれ道を出し、選んだ文を送る", async () => {
    writeChatSession("a", { version: 1, conversationId: null, pending: null });
    localStorage.setItem("v2-suggest:a", "0");
    const turnPosts: Record<string, unknown>[] = [];
    const branchPosts: Record<string, unknown>[] = [];
    let suggestCalls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        const path = String(url);
        if (path.endsWith("/branch-options")) {
          branchPosts.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
          return Response.json({ options: ["静かな部屋へ移って話を深める", "外へ出て夜道を歩く"] });
        }
        if (path.endsWith("/suggest")) {
          suggestCalls += 1;
          return Response.json({ suggestions: ["そうだね"] });
        }
        if (init?.method === "POST") {
          turnPosts.push(JSON.parse(String(init.body)) as Record<string, unknown>);
          return new Response(
            'id: 1\nevent: done\ndata: {"conversationId":"conversation-a","turn":1,"generationId":null}\n\n',
          );
        }
        return Response.json({
          turn: 2,
          history: [
            { id: "m1", turn: 1, role: "user", content: "よろしく" },
            { id: "m2", turn: 1, role: "assistant", content: "よろしくね" },
          ],
        });
      }),
    );
    render(<ChatView characterId="a" characterName="案内役" replyStyle="choices" />);

    fireEvent.change(screen.getByRole("textbox", { name: "メッセージ" }), {
      target: { value: "よろしく" },
    });
    fireEvent.click(screen.getByRole("button", { name: "送信" }));
    const choice = await screen.findByRole("button", { name: "静かな部屋へ移って話を深める" });
    await waitFor(() => expect(branchPosts).toHaveLength(1));
    expect(suggestCalls).toBe(0);

    fireEvent.click(choice);
    await waitFor(() => expect(turnPosts).toHaveLength(2));
    expect(turnPosts[1]?.text).toBe("静かな部屋へ移って話を深める");
  });

  it("返答スタイルが連続の時は分かれ道を取りに行かず、通常の候補だけを出す（#435）", async () => {
    writeChatSession("a", { version: 1, conversationId: null, pending: null });
    let branchCalls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        const path = String(url);
        if (path.endsWith("/branch-options")) {
          branchCalls += 1;
          return Response.json({ options: ["静かな部屋へ移って話を深める"] });
        }
        if (path.endsWith("/suggest")) return Response.json({ suggestions: ["そうだね"] });
        if (init?.method === "POST") {
          return new Response(
            'id: 1\nevent: done\ndata: {"conversationId":"conversation-a","turn":1,"generationId":null}\n\n',
          );
        }
        return Response.json({
          turn: 2,
          history: [
            { id: "m1", turn: 1, role: "user", content: "よろしく" },
            { id: "m2", turn: 1, role: "assistant", content: "よろしくね" },
          ],
        });
      }),
    );
    render(<ChatView characterId="a" characterName="案内役" replyStyle="burst" />);

    fireEvent.change(screen.getByRole("textbox", { name: "メッセージ" }), {
      target: { value: "よろしく" },
    });
    fireEvent.click(screen.getByRole("button", { name: "送信" }));
    await screen.findByText("よろしくね");
    await screen.findByRole("button", { name: "そうだね" });
    expect(branchCalls).toBe(0);
  });

  it("候補の入切がオンでも分かれ道を閉じるまでは通常の候補を出さず、閉じたあとに出す", async () => {
    writeChatSession("a", { version: 1, conversationId: null, pending: null });
    localStorage.setItem("v2-suggest:a", "1");
    let suggestCalls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        const path = String(url);
        if (path.endsWith("/branch-options")) {
          return Response.json({ options: ["静かな部屋へ移る"] });
        }
        if (path.endsWith("/suggest")) {
          suggestCalls += 1;
          return Response.json({ suggestions: ["そうだね"] });
        }
        if (init?.method === "POST") {
          return new Response(
            'id: 1\nevent: done\ndata: {"conversationId":"conversation-a","turn":1,"generationId":null}\n\n',
          );
        }
        return Response.json({
          turn: 2,
          history: [
            { id: "m1", turn: 1, role: "user", content: "よろしく" },
            { id: "m2", turn: 1, role: "assistant", content: "よろしくね" },
          ],
        });
      }),
    );
    render(<ChatView characterId="a" characterName="案内役" replyStyle="choices" />);

    fireEvent.change(screen.getByRole("textbox", { name: "メッセージ" }), {
      target: { value: "よろしく" },
    });
    fireEvent.click(screen.getByRole("button", { name: "送信" }));
    await screen.findByRole("button", { name: "静かな部屋へ移る" });
    expect(screen.queryByRole("button", { name: "そうだね" })).not.toBeInTheDocument();
    expect(suggestCalls).toBe(0);

    fireEvent.click(screen.getByRole("button", { name: "分かれ道を閉じる" }));
    expect(await screen.findByRole("button", { name: "そうだね" })).toBeInTheDocument();
    expect(suggestCalls).toBe(1);
  });

  it("分かれ道を選んだ次の返事でも通常候補より先に次の分かれ道を取る", async () => {
    writeChatSession("a", { version: 1, conversationId: null, pending: null });
    localStorage.setItem("v2-suggest:a", "1");
    let branchCalls = 0;
    let suggestCalls = 0;
    let turnCount = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        const path = String(url);
        if (path.endsWith("/branch-options")) {
          branchCalls += 1;
          return Response.json({ options: [branchCalls === 1 ? "分岐1" : "分岐2"] });
        }
        if (path.endsWith("/suggest")) {
          suggestCalls += 1;
          return Response.json({ suggestions: ["そうだね"] });
        }
        if (init?.method === "POST") {
          turnCount += 1;
          return new Response(
            `id: 1\nevent: done\ndata: {"conversationId":"conversation-a","turn":${turnCount},"generationId":null}\n\n`,
          );
        }
        return Response.json({
          turn: turnCount + 1,
          history: [
            { id: "m1", turn: 1, role: "user", content: "よろしく" },
            { id: "m2", turn: 1, role: "assistant", content: "よろしくね" },
          ],
        });
      }),
    );
    render(<ChatView characterId="a" characterName="案内役" replyStyle="choices" />);

    fireEvent.change(screen.getByRole("textbox", { name: "メッセージ" }), {
      target: { value: "よろしく" },
    });
    fireEvent.click(screen.getByRole("button", { name: "送信" }));
    fireEvent.click(await screen.findByRole("button", { name: "分岐1" }));

    expect(await screen.findByRole("button", { name: "分岐2" })).toBeInTheDocument();
    await waitFor(() => expect(branchCalls).toBe(2));
    expect(suggestCalls).toBe(0);
  });

  it("同じ返事の分かれ道は開き直しても取り直さない", async () => {
    writeChatSession("a", { version: 1, conversationId: null, pending: null });
    localStorage.setItem("v2-suggest:a", "0");
    let branchCalls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        const path = String(url);
        if (path.endsWith("/branch-options")) {
          branchCalls += 1;
          return Response.json({ options: ["静かな部屋へ移る"] });
        }
        if (init?.method === "POST") {
          return new Response(
            'id: 1\nevent: done\ndata: {"conversationId":"conversation-a","turn":1,"generationId":null}\n\n',
          );
        }
        return Response.json({
          turn: 2,
          history: [
            { id: "m1", turn: 1, role: "user", content: "よろしく" },
            { id: "m2", turn: 1, role: "assistant", content: "よろしくね" },
          ],
        });
      }),
    );
    const first = render(<ChatView characterId="a" characterName="案内役" replyStyle="choices" />);

    fireEvent.change(screen.getByRole("textbox", { name: "メッセージ" }), {
      target: { value: "よろしく" },
    });
    fireEvent.click(screen.getByRole("button", { name: "送信" }));
    expect(await screen.findByRole("button", { name: "静かな部屋へ移る" })).toBeInTheDocument();
    expect(branchCalls).toBe(1);

    first.unmount();
    render(<ChatView characterId="a" characterName="案内役" replyStyle="choices" />);
    expect(await screen.findByRole("button", { name: "静かな部屋へ移る" })).toBeInTheDocument();
    expect(branchCalls).toBe(1);
  });

  it("分かれ道を閉じてから履歴をさかのぼっても同じ返事の分かれ道を取り直さない", async () => {
    writeChatSession("a", { version: 1, conversationId: "conversation-a", pending: null });
    localStorage.setItem("v2-suggest:a", "0");
    let branchCalls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: RequestInfo | URL) => {
        const path = String(url);
        if (path.endsWith("/branch-options")) {
          branchCalls += 1;
          return Response.json({ options: ["静かな部屋へ移る"] });
        }
        if (path.includes("/marks")) return Response.json({ marks: [] });
        if (!path.includes("/history?")) return Response.json({ turn: 4, history: [] });
        const params = new URLSearchParams(path.split("?")[1]);
        if (params.get("beforeTurn") === "3") {
          return Response.json({
            turn: 4,
            hasMore: false,
            nextBeforeTurn: null,
            history: [
              { id: "m-old-user", turn: 1, role: "user", content: "古い質問" },
              { id: "m-old-assistant", turn: 1, role: "assistant", content: "古い返事" },
            ],
          });
        }
        return Response.json({
          turn: 4,
          hasMore: true,
          nextBeforeTurn: 3,
          history: [
            { id: "m-new-user", turn: 3, role: "user", content: "新しい質問" },
            { id: "m-new-assistant", turn: 3, role: "assistant", content: "新しい返事" },
          ],
        });
      }),
    );
    render(<ChatView characterId="a" characterName="案内役" replyStyle="choices" />);

    expect(await screen.findByRole("button", { name: "静かな部屋へ移る" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "分かれ道を閉じる" }));
    expect(screen.queryByRole("button", { name: "静かな部屋へ移る" })).not.toBeInTheDocument();
    expect(branchCalls).toBe(1);

    fireEvent.click(screen.getByRole("button", { name: "前の発言を読む" }));
    await screen.findByText("古い返事");
    await act(async () => {});

    expect(branchCalls).toBe(1);
    expect(screen.queryByRole("button", { name: "静かな部屋へ移る" })).not.toBeInTheDocument();
  });

  it("分かれ道の取得に失敗しても入力欄は塞がず、もう一度で取り直せる", async () => {
    writeChatSession("a", { version: 1, conversationId: null, pending: null });
    localStorage.setItem("v2-suggest:a", "0");
    let branchCalls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        const path = String(url);
        if (path.endsWith("/branch-options")) {
          branchCalls += 1;
          return branchCalls === 1
            ? new Response("failed", { status: 500 })
            : Response.json({ options: ["静かな部屋へ移る"] });
        }
        if (init?.method === "POST") {
          return new Response(
            'id: 1\nevent: done\ndata: {"conversationId":"conversation-a","turn":1,"generationId":null}\n\n',
          );
        }
        return Response.json({
          turn: 2,
          history: [
            { id: "m1", turn: 1, role: "user", content: "よろしく" },
            { id: "m2", turn: 1, role: "assistant", content: "よろしくね" },
          ],
        });
      }),
    );
    render(<ChatView characterId="a" characterName="案内役" replyStyle="choices" />);

    const input = screen.getByRole("textbox", { name: "メッセージ" });
    fireEvent.change(input, { target: { value: "よろしく" } });
    fireEvent.click(screen.getByRole("button", { name: "送信" }));
    expect(await screen.findByText("分かれ道を出せませんでした")).toBeInTheDocument();
    expect(input).toBeEnabled();
    fireEvent.change(input, { target: { value: "手で書ける" } });
    expect(input).toHaveValue("手で書ける");

    fireEvent.click(screen.getByRole("button", { name: "もう一度" }));
    expect(await screen.findByRole("button", { name: "静かな部屋へ移る" })).toBeInTheDocument();
    expect(branchCalls).toBe(2);
  });

  it("返答スタイルがふつうで候補の入切がオフなら候補 API を自動で呼ばない", async () => {
    writeChatSession("a", { version: 1, conversationId: null, pending: null });
    localStorage.setItem("v2-suggest:a", "0");
    let suggestCalls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        const path = String(url);
        if (path.endsWith("/suggest")) {
          suggestCalls += 1;
          return Response.json({ suggestions: ["そうだね"] });
        }
        if (init?.method === "POST") {
          return new Response(
            'id: 1\nevent: done\ndata: {"conversationId":"conversation-a","turn":1,"generationId":null}\n\n',
          );
        }
        return Response.json({
          turn: 2,
          history: [
            { id: "m1", turn: 1, role: "user", content: "よろしく" },
            { id: "m2", turn: 1, role: "assistant", content: "よろしくね" },
          ],
        });
      }),
    );
    render(<ChatView characterId="a" characterName="案内役" replyStyle="normal" />);

    fireEvent.change(screen.getByRole("textbox", { name: "メッセージ" }), {
      target: { value: "よろしく" },
    });
    fireEvent.click(screen.getByRole("button", { name: "送信" }));
    await screen.findByText("よろしくね");
    await act(async () => {});
    expect(suggestCalls).toBe(0);
  });

  it("確定済みの発言がある会話を再開すると「初回のひとこと」は出さない", async () => {
    writeChatSession("a", {
      version: 1,
      conversationId: "conversation-a",
      pending: null,
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          turn: 2,
          history: [
            { id: "m1", turn: 1, role: "user", content: "続き" },
            { id: "m2", turn: 1, role: "assistant", content: "うん" },
          ],
        }),
      ),
    );
    render(
      <ChatView
        characterId="a"
        characterName="案内役"
        characterGreeting="はじめまして、案内役です"
      />,
    );
    await screen.findByText("うん");
    expect(screen.queryByText("はじめまして、案内役です")).toBeNull();
  });

  it("音声ボタンは台詞レイヤにだけ出て、描写・心の声には出ない", async () => {
    writeChatSession("a", {
      version: 1,
      conversationId: "conversation-a",
      pending: null,
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          turn: 2,
          history: [
            { id: "m1", turn: 1, role: "user", content: "ねえ" },
            {
              id: "m2",
              turn: 1,
              role: "assistant",
              content:
                "<action>小さく笑って近づく。</action><dialogue>こっち向いて。</dialogue><inner>ドキドキする。</inner>",
            },
          ],
        }),
      ),
    );
    render(<ChatView characterId="a" characterName="案内役" />);
    await screen.findByText("こっち向いて。");
    const dialogue = screen.getByRole("group", { name: "台詞" });
    expect(dialogue.querySelector('[aria-label="この返事を声で聞く"]')).not.toBeNull();
    const narration = screen.getByRole("group", { name: "描写" });
    const inner = screen.getByRole("group", { name: "心の声" });
    expect(narration.querySelector('[aria-label="この返事を声で聞く"]')).toBeNull();
    expect(inner.querySelector('[aria-label="この返事を声で聞く"]')).toBeNull();
  });

  it("新規会話の入口では前の会話を再開せず、再読込時は新しい保留を復元する", async () => {
    writeChatSession("a", { version: 1, conversationId: "old", pending: null });
    const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      // 始まり方を読む口（板 Start）は送信失敗の検査と分けるため、空で応える。
      if (init?.method === "POST" && String(url).includes("/openings")) {
        return new Response(JSON.stringify({ openings: [] }), { status: 200 });
      }
      if (init?.method === "POST") return new Response(null, { status: 503 });
      return Response.json({ turn: 1, history: [] });
    });
    vi.stubGlobal("fetch", fetchMock);
    const first = render(
      <ChatView characterId="a" characterName="案内役" newConversationKey="fresh" />,
    );
    // 前の会話の履歴（GET）は読まない。始まり方を読む口（POST openings・板 Start）は呼ばれてよい。
    expect(
      fetchMock.mock.calls.every((call) => (call[1] as RequestInit | undefined)?.method === "POST"),
    ).toBe(true);
    fireEvent.change(screen.getByRole("textbox", { name: "メッセージ" }), {
      target: { value: "新しい会話" },
    });
    fireEvent.click(screen.getByRole("button", { name: "送信" }));
    await screen.findByRole("alert");
    const created = readChatSession("a");
    expect(created.conversationId).not.toBe("old");
    expect(localStorage.getItem("v2-new-chat:a:fresh")).toBe(created.conversationId);
    first.unmount();
    fetchMock.mockClear();
    render(<ChatView characterId="a" characterName="案内役" newConversationKey="fresh" />);
    await screen.findByRole("alert");
    expect(readChatSession("a").pending?.requestId).toBe(created.pending?.requestId);
    expect(fetchMock).toHaveBeenCalled();
  });

  it("送信失敗後に再起動しても同じ受付番号で再開する", async () => {
    const requests: Record<string, unknown>[] = [];
    const attached: string[] = [];
    const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const path = String(url);
      // 候補の自動取得は送りとは別口。受付の数えには入れん。
      if (path.endsWith("/suggest")) return Response.json({ suggestions: [] });
      if (init?.method === "POST") {
        requests.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return new Response("", { status: 503 });
      }
      // 開き直しの受付の調べ: 受付は部屋に残っとる（並んで待っとる）と答える。
      if (path.includes("/turn?")) {
        const requestId = new URLSearchParams(path.split("?")[1]).get("requestId");
        return Response.json({
          active: null,
          request: {
            requestId,
            status: "queued",
            turn: 1,
            kind: "send",
          },
        });
      }
      // つなぎ直しの GET /events: 完了だけを配る。
      if (path.includes("/events?")) {
        attached.push(path);
        return new Response(
          'id: 1\nevent: done\ndata: {"conversationId":"conversation-a","turn":1,"generationId":null}\n\n',
        );
      }
      if (requests.length === 0 || attached.length === 0) {
        return Response.json({ turn: 1, history: [] });
      }
      return Response.json({
        turn: 2,
        history: [
          { id: "m-hello-user", turn: 1, role: "user", content: "こんにちは" },
          {
            id: "m-hello-assistant",
            turn: 1,
            role: "assistant",
            content: "こんにちは、お元気ですか。",
          },
        ],
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    const first = render(<ChatView characterId="a" characterName="案内役" />);
    fireEvent.change(screen.getByRole("textbox", { name: "メッセージ" }), {
      target: { value: "こんにちは" },
    });
    fireEvent.click(screen.getByRole("button", { name: "送信" }));
    await screen.findByRole("alert");
    const saved = readChatSession("a");
    expect(saved.pending?.text).toBe("こんにちは");
    expect(screen.getByRole("button", { name: "入力に戻す" })).toBeInTheDocument();
    first.unmount();
    render(<ChatView characterId="a" characterName="案内役" />);
    await screen.findByText("こんにちは、お元気ですか。");
    await waitFor(() => expect(readChatSession("a").pending).toBeNull());
    // 開き直しは POST の送り直しやなく GET /events へのつなぎ直し。受付番号は変わらん。
    expect(requests).toHaveLength(1);
    expect(attached).toHaveLength(1);
    expect(attached[0]).toContain(`requestId=${requests[0].requestId}`);
    expect(attached[0]).toContain(`conversationId=${requests[0].conversationId}`);
    expect(screen.getAllByText("こんにちは")).toHaveLength(1);
  });
  it("挨拶と連続応答を含む既存履歴ではサーバーの次ターン番号を使う", async () => {
    localStorage.setItem(
      "v2-chat-session:a",
      JSON.stringify({ version: 1, conversationId: "another-conversation", pending: null }),
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        void url;
        if (init?.method === "POST") return new Response("", { status: 503 });
        return Response.json({
          turn: 8,
          history: [
            { id: "m-greeting", turn: 1, role: "assistant", content: "最初の挨拶" },
            { id: "m-prior-user", turn: 6, role: "user", content: "以前の質問" },
            { id: "m-prior-assistant", turn: 6, role: "assistant", content: "以前の応答" },
            { id: "m-extra-assistant", turn: 7, role: "assistant", content: "追加の応答" },
          ],
        });
      }),
    );
    render(<ChatView characterId="a" characterName="案内役" initialConversationId="legacy" />);
    await screen.findByText("追加の応答");
    fireEvent.change(screen.getByRole("textbox", { name: "メッセージ" }), {
      target: { value: "新しい質問" },
    });
    fireEvent.click(screen.getByRole("button", { name: "送信" }));
    await screen.findByRole("alert");
    expect(readChatSession("a").pending?.baseTurn).toBe(8);
    expect(readChatSession("a").pending?.conversationId).toBe("legacy");
    expect(screen.getAllByText("新しい質問")).toHaveLength(1);
    expect(screen.getByText("最初の挨拶")).toBeInTheDocument();
  });

  it("端末に再生された最終失敗を入力へ戻し同じ会話で新しい受付番号を使う", async () => {
    const pending = {
      characterId: "a",
      conversationId: "conversation-a",
      requestId: "request-old",
      text: "保留中の質問",
      baseTurn: 1,
    };
    writeChatSession("a", { version: 1, conversationId: "conversation-a", pending });
    const requests: Record<string, unknown>[] = [];
    const withdraws: Record<string, unknown>[] = [];
    let sentNew = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        const path = String(url);
        // 候補の自動取得は送りとは別口。受付の数えには入れん。
        if (path.endsWith("/suggest")) return Response.json({ suggestions: [] });
        if (init?.method === "POST" && path.endsWith("/withdraw")) {
          withdraws.push(JSON.parse(String(init.body)) as Record<string, unknown>);
          return Response.json({
            turn: 1,
            history: [],
            storedTurn: { turn: 1, user: "保留中の質問", answered: false },
          });
        }
        if (init?.method === "POST") {
          requests.push(JSON.parse(String(init.body)) as Record<string, unknown>);
          sentNew = true;
          return new Response(
            'event: done\ndata: {"conversationId":"conversation-a","turn":2,"generationId":null}\n\n',
          );
        }
        // 開き直しの受付の調べ: 確定的に断られた受付（入力に戻すの枠へ）。
        if (path.includes("/turn?")) {
          return Response.json({
            active: null,
            request: {
              requestId: "request-old",
              status: "failed",
              turn: 1,
              kind: "send",
              failureCode: "conflict",
            },
          });
        }
        if (!sentNew) return Response.json({ turn: 1, history: [] });
        return Response.json({
          turn: 2,
          history: [
            { id: "m-new-user", turn: 1, role: "user", content: "新しい質問" },
            { id: "m-new-assistant", turn: 1, role: "assistant", content: "新しい応答" },
          ],
        });
      }),
    );

    render(<ChatView characterId="a" characterName="案内役" />);
    await screen.findByRole("button", { name: "入力に戻す" });
    fireEvent.click(screen.getByRole("button", { name: "入力に戻す" }));
    await waitFor(() => expect(readChatSession("a").pending).toBeNull());
    expect(screen.getByRole("textbox", { name: "メッセージ" })).toHaveValue("保留中の質問");
    expect(withdraws).toEqual([{ conversationId: "conversation-a", requestId: "request-old" }]);

    fireEvent.change(screen.getByRole("textbox", { name: "メッセージ" }), {
      target: { value: "新しい質問" },
    });
    fireEvent.click(screen.getByRole("button", { name: "送信" }));
    await screen.findByText("新しい応答");
    await waitFor(() => expect(readChatSession("a").pending).toBeNull());
    expect(requests).toHaveLength(1);
    expect(requests[0].requestId).not.toBe("request-old");
    expect(requests[0].conversationId).toBe("conversation-a");
  });

  it("入力へ戻す保存に失敗したときは保留と復旧操作を残す", async () => {
    const pending = {
      characterId: "a",
      conversationId: "conversation-a",
      requestId: "request-old",
      text: "保留中の質問",
      baseTurn: 1,
    };
    writeChatSession("a", { version: 1, conversationId: "conversation-a", pending });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        const path = String(url);
        if (init?.method === "POST" && path.endsWith("/withdraw")) {
          return Response.json({
            turn: 1,
            history: [],
            storedTurn: { turn: 1, user: "保留中の質問", answered: false },
          });
        }
        if (path.includes("/turn?")) {
          return Response.json({
            active: null,
            request: {
              requestId: "request-old",
              status: "failed",
              turn: 1,
              kind: "send",
              failureCode: "conflict",
            },
          });
        }
        return Response.json({ turn: 1, history: [] });
      }),
    );
    // removeItem を持つ側に刺す。Node 25 の差し替え（setup.ts）は自前のプロパティで持ち、
    // jsdom の Storage は prototype で持つ。
    const owner: Storage = Object.hasOwn(localStorage, "removeItem")
      ? localStorage
      : Storage.prototype;
    const originalRemoveItem = localStorage.removeItem.bind(localStorage);
    let failPendingClear = true;
    vi.spyOn(owner, "removeItem").mockImplementation((key) => {
      if (failPendingClear && key === "v2-chat-pending:a:conversation-a") {
        failPendingClear = false;
        throw new Error("storage failure");
      }
      originalRemoveItem(key);
    });

    render(<ChatView characterId="a" characterName="案内役" />);
    await screen.findByRole("button", { name: "入力に戻す" });
    fireEvent.click(screen.getByRole("button", { name: "入力に戻す" }));
    await screen.findByText("入力を戻せませんでした。再試行してください。");
    expect(readChatSession("a").pending).toEqual(pending);
    expect(screen.getByRole("button", { name: "入力に戻す" })).toBeEnabled();

    fireEvent.click(screen.getByRole("button", { name: "入力に戻す" }));
    await waitFor(() => expect(readChatSession("a").pending).toBeNull());
  });

  it("保存済みの会話Bで送信しても会話Aの保留を失わず、それぞれの会話で再開する", async () => {
    const pendingA = {
      characterId: "a",
      conversationId: "conversation-a",
      requestId: "request-a",
      text: "Aの保留",
      baseTurn: 1,
    };
    // 旧形式（キャラ単位の1件保存）のまま残った保留も読めることを兼ねて確かめる
    localStorage.setItem(
      "v2-chat-session:a",
      JSON.stringify({ version: 1, conversationId: "conversation-a", pending: pendingA }),
    );
    const requests: Record<string, unknown>[] = [];
    const attached: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        const path = String(url);
        // 候補の自動取得は送りとは別口。受付の数えには入れん。
        if (path.endsWith("/suggest")) return Response.json({ suggestions: [] });
        if (init?.method === "POST") {
          requests.push(JSON.parse(String(init.body)) as Record<string, unknown>);
          return new Response("", { status: 503 });
        }
        // 開き直しの受付の調べ: どの受付も部屋で待っとると答える。
        if (path.includes("/turn?")) {
          const query = new URLSearchParams(path.split("?")[1]);
          return Response.json({
            active: null,
            request: {
              requestId: query.get("requestId"),
              status: "queued",
              turn: 1,
              kind: "send",
            },
          });
        }
        // つなぎ直しの GET /events: 終わりが見えんまま開いておく（SSE は空のまま）。
        if (path.includes("/events?")) {
          attached.push(path);
          return new Response(new ReadableStream<Uint8Array>({ start: () => {} }));
        }
        return Response.json({ turn: 1, history: [] });
      }),
    );

    const viewB = render(
      <ChatView characterId="a" characterName="案内役" initialConversationId="conversation-b" />,
    );
    await waitFor(() => expect(screen.getByRole("textbox", { name: "メッセージ" })).toBeEnabled());
    fireEvent.change(screen.getByRole("textbox", { name: "メッセージ" }), {
      target: { value: "Bの質問" },
    });
    fireEvent.click(screen.getByRole("button", { name: "送信" }));
    await screen.findByRole("alert");
    expect(readChatSession("a", "conversation-a").pending).toEqual(pendingA);
    expect(readChatSession("a", "conversation-b").pending?.text).toBe("Bの質問");
    viewB.unmount();

    const viewA = render(
      <ChatView characterId="a" characterName="案内役" initialConversationId="conversation-a" />,
    );
    // 開き直しは GET /events へのつなぎ直し。POST の重複送信は起きん。
    await waitFor(() => expect(attached).toHaveLength(1));
    expect(attached[0]).toContain("conversationId=conversation-a");
    expect(attached[0]).toContain("requestId=request-a");
    viewA.unmount();

    render(<ChatView characterId="a" characterName="案内役" />);
    await waitFor(() => expect(attached).toHaveLength(2));
    expect(attached[1]).toContain("conversationId=conversation-b");
    expect(attached[1]).toContain(`requestId=${requests[0].requestId}`);
    expect(requests).toHaveLength(1);
  });

  it("画面を離れた会話Aの受信が後から終わっても会話Bの保存を書き換えない", async () => {
    const pendingA = {
      characterId: "a",
      conversationId: "conversation-a",
      requestId: "request-a",
      text: "Aの保留",
      baseTurn: 1,
    };
    writeChatSession("a", { version: 1, conversationId: "conversation-a", pending: pendingA });
    const finishA: { current: (() => void) | null } = { current: null };
    let attachedA = false;
    const streamA = new ReadableStream<Uint8Array>({
      start(controller) {
        finishA.current = () => {
          controller.enqueue(
            new TextEncoder().encode(
              'event: done\ndata: {"conversationId":"conversation-a","turn":2,"generationId":null}\n\n',
            ),
          );
          controller.close();
        };
      },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        const path = String(url);
        if (init?.method === "POST") return new Response("", { status: 503 });
        if (path.includes("/turn?")) {
          const query = new URLSearchParams(path.split("?")[1]);
          return Response.json({
            active: null,
            request: {
              requestId: query.get("requestId"),
              status: "running",
              turn: 1,
              kind: "send",
            },
          });
        }
        // つなぎ直した A の受付の出来事を開いておく（終わりは試験がタイミングを決める）。
        if (path.includes("/events?") && path.includes("conversation-a")) {
          attachedA = true;
          return new Response(streamA);
        }
        if (path.includes("conversation-a"))
          return Response.json({
            turn: 2,
            history: [
              { id: "m-a-user", turn: 1, role: "user", content: "Aの保留" },
              { id: "m-a-assistant", turn: 1, role: "assistant", content: "Aの応答" },
            ],
          });
        return Response.json({ turn: 1, history: [] });
      }),
    );

    const viewA = render(<ChatView characterId="a" characterName="案内役" />);
    await waitFor(() => expect(attachedA).toBe(true));
    viewA.unmount();
    render(
      <ChatView characterId="a" characterName="案内役" initialConversationId="conversation-b" />,
    );
    await waitFor(() => expect(screen.getByRole("textbox", { name: "メッセージ" })).toBeEnabled());
    fireEvent.change(screen.getByRole("textbox", { name: "メッセージ" }), {
      target: { value: "Bの質問" },
    });
    fireEvent.click(screen.getByRole("button", { name: "送信" }));
    await screen.findByRole("alert");
    finishA.current?.();
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(readChatSession("a", "conversation-b").pending?.text).toBe("Bの質問");
    expect(readChatSession("a").conversationId).toBe("conversation-b");
    expect(readChatSession("a", "conversation-a").pending).toEqual(pendingA);
    expect(screen.queryByText("Aの応答")).not.toBeInTheDocument();
  });

  const PRIOR = [
    { id: "m-before-user", turn: 1, role: "user", content: "前の質問" },
    { id: "m-before-assistant", turn: 1, role: "assistant", content: "前の応答" },
  ];
  // 終わった失敗の受付が残った状態で開く。受付の調べは確定的な拒否（入力に戻すの枠）を返し、
  // 「入力に戻す」の取り下げ応答は試験ごとに渡す。
  const renderTerminalFailure = (
    withdraw: () => Response | Promise<Response>,
    baseTurn = 2,
  ): void => {
    const pending = {
      characterId: "a",
      conversationId: "conversation-a",
      requestId: "request-old",
      text: "失敗した質問",
      baseTurn,
    };
    writeChatSession("a", { version: 1, conversationId: "conversation-a", pending });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        const path = String(url);
        if (init?.method === "POST" && path.endsWith("/withdraw")) return withdraw();
        // 作成中へつなぎ直す時の GET /events: 終わりが見えんまま開いておく。
        if (path.includes("/events?")) {
          return new Response(new ReadableStream<Uint8Array>({ start: () => {} }));
        }
        if (path.includes("/turn?")) {
          return Response.json({
            active: null,
            request: {
              requestId: "request-old",
              status: "failed",
              turn: 1,
              kind: "send",
              failureCode: "conflict",
            },
          });
        }
        // 履歴の読込後に印（RIT-204）も読みに来る。履歴の呼び出し回数を数える試験があるので分けて返す。
        if (path.includes("/marks")) return Response.json({ marks: [] });
        return Response.json({ turn: 2, history: PRIOR });
      }),
    );
    render(<ChatView characterId="a" characterName="案内役" />);
  };

  it("最終失敗の次ターン番号が送信時と同じなら入力へ戻し、失敗ターンを履歴に残さない", async () => {
    renderTerminalFailure(() =>
      Response.json({
        turn: 2,
        history: PRIOR,
        storedTurn: { turn: 2, user: "失敗した質問", answered: false },
      }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "入力に戻す" }));
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "メッセージ" })).toHaveValue("失敗した質問"),
    );
    expect(readChatSession("a").pending).toBeNull();
    expect(screen.getByText("前の応答")).toBeInTheDocument();
    const bubbleTexts = [...document.querySelectorAll(".v2-bubble")].map(
      (bubble) => bubble.textContent,
    );
    expect(bubbleTexts.some((text) => text?.includes("失敗した質問"))).toBe(false);
    expect(document.querySelectorAll(".v2-bubble")).toHaveLength(2);
  });

  it("応答付きで保存済みなら入力へ戻さず保存済みの応答を残す", async () => {
    renderTerminalFailure(() =>
      Response.json({
        turn: 3,
        history: [
          ...PRIOR,
          { id: "m-failed-user", turn: 2, role: "user", content: "失敗した質問" },
          { id: "m-failed-assistant", turn: 2, role: "assistant", content: "届いていた応答" },
        ],
        storedTurn: { turn: 2, user: "失敗した質問", answered: true },
      }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "入力に戻す" }));
    await screen.findByText("届いていた応答");
    await waitFor(() => expect(readChatSession("a").pending).toBeNull());
    expect(screen.getByRole("textbox", { name: "メッセージ" })).toHaveValue("");
  });

  it("入力へ戻す途中で履歴を読めなければ保留を残し、再度押せば戻せる", async () => {
    let withdrawCalls = 0;
    renderTerminalFailure(() => {
      withdrawCalls += 1;
      if (withdrawCalls === 1) return new Response("", { status: 500 });
      return Response.json({
        turn: 2,
        history: PRIOR,
        storedTurn: { turn: 2, user: "失敗した質問", answered: false },
      });
    });
    fireEvent.click(await screen.findByRole("button", { name: "入力に戻す" }));
    await screen.findByText("入力を戻せませんでした。再試行してください。");
    expect(readChatSession("a").pending?.requestId).toBe("request-old");
    expect(screen.getByRole("textbox", { name: "メッセージ" })).toHaveValue("");

    fireEvent.click(screen.getByRole("button", { name: "入力に戻す" }));
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "メッセージ" })).toHaveValue("失敗した質問"),
    );
    expect(readChatSession("a").pending).toBeNull();
  });

  it("さかのぼった履歴を残したまま入力へ戻し、取り下げは読み込み済みの先頭ターンを送る", async () => {
    writeChatSession("a", {
      version: 1,
      conversationId: "conversation-a",
      pending: {
        characterId: "a",
        conversationId: "conversation-a",
        requestId: "request-old",
        text: "失敗した質問",
        baseTurn: 5,
      },
    });
    const withdrawBodies: Record<string, unknown>[] = [];
    const allRows = [
      { id: "u1", turn: 1, role: "user", content: "一番古い質問" },
      { id: "a1", turn: 1, role: "assistant", content: "一番古い返事" },
      { id: "u2", turn: 2, role: "user", content: "古い質問" },
      { id: "a2", turn: 2, role: "assistant", content: "古い返事" },
      { id: "u3", turn: 3, role: "user", content: "新しい質問" },
      { id: "a3", turn: 3, role: "assistant", content: "新しい返事" },
      { id: "u4", turn: 4, role: "user", content: "最新の質問" },
      { id: "a4", turn: 4, role: "assistant", content: "最新の返事" },
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        const path = String(url);
        if (init?.method === "POST" && path.endsWith("/withdraw")) {
          const body = JSON.parse(String(init.body)) as Record<string, unknown>;
          withdrawBodies.push(body);
          const fromTurn = typeof body.fromTurn === "number" ? body.fromTurn : 3;
          return Response.json({
            turn: 5,
            hasMore: fromTurn > 1,
            nextBeforeTurn: fromTurn > 1 ? fromTurn : null,
            history: allRows.filter((row) => row.turn >= fromTurn),
            storedTurn: { turn: 5, user: "失敗した質問", answered: false },
          });
        }
        if (path.includes("/turn?")) {
          return Response.json({
            active: null,
            request: {
              requestId: "request-old",
              status: "failed",
              turn: 5,
              kind: "send",
              failureCode: "conflict",
            },
          });
        }
        if (path.includes("/marks")) return Response.json({ marks: [] });
        if (!path.includes("/history?")) return Response.json({ turn: 5, history: [] });
        const params = new URLSearchParams(path.split("?")[1]);
        if (params.get("beforeTurn") === "3") {
          return Response.json({
            turn: 5,
            hasMore: false,
            nextBeforeTurn: null,
            history: allRows.filter((row) => row.turn < 3),
          });
        }
        return Response.json({
          turn: 5,
          hasMore: true,
          nextBeforeTurn: 3,
          history: allRows.filter((row) => row.turn >= 3),
        });
      }),
    );
    render(<ChatView characterId="a" characterName="案内役" />);
    await screen.findByText("最新の返事");
    fireEvent.click(screen.getByRole("button", { name: "前の発言を読む" }));
    await screen.findByText("一番古い返事");

    fireEvent.click(await screen.findByRole("button", { name: "入力に戻す" }));

    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "メッセージ" })).toHaveValue("失敗した質問"),
    );
    expect(withdrawBodies).toEqual([
      { conversationId: "conversation-a", requestId: "request-old", fromTurn: 1 },
    ]);
    expect(screen.getByText("一番古い返事")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "前の発言を読む" })).toBeNull();
  });

  it("番号が進んでいても、そのターンに残ったのが別の発言なら入力へ戻す", async () => {
    renderTerminalFailure(() =>
      Response.json({
        turn: 3,
        history: [
          ...PRIOR,
          { id: "m-other-tab-user", turn: 2, role: "user", content: "別のタブの質問" },
          { id: "m-other-tab-assistant", turn: 2, role: "assistant", content: "別のタブへの応答" },
        ],
        storedTurn: { turn: 2, user: "別のタブの質問", answered: true },
      }),
    );
    const fetchMock = vi.mocked(fetch);
    fireEvent.click(await screen.findByRole("button", { name: "入力に戻す" }));
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "メッセージ" })).toHaveValue("失敗した質問"),
    );
    // 取り下げは同じ受付番号で部屋へ届く。
    const withdrawBodies = fetchMock.mock.calls
      .filter(([url]) => String(url).endsWith("/withdraw"))
      .map(([, init]) => JSON.parse(String(init?.body)) as { requestId?: string });
    expect(withdrawBodies).toEqual([
      { conversationId: "conversation-a", requestId: "request-old", fromTurn: 1 },
    ]);
    expect(screen.getByText("別のタブへの応答")).toBeInTheDocument();
    expect(readChatSession("a").pending).toBeNull();
  });

  it("上限を超える長さの入力は送らず、保留にもせず入力を残す", async () => {
    const fetchMock = vi.fn(async () => Response.json({ turn: 1, history: [] }));
    vi.stubGlobal("fetch", fetchMock);
    render(<ChatView characterId="a" characterName="案内役" />);
    const long = "あ".repeat(4001);
    fireEvent.change(screen.getByRole("textbox", { name: "メッセージ" }), {
      target: { value: long },
    });
    fireEvent.click(screen.getByRole("button", { name: "送信" }));
    // 上限超えはカウンタの行が文を出す（板 TalkError・WORDING「文字数の上限」）。
    await screen.findByText(/メッセージは 4,000 文字までです。\s*いま 4,001 文字です。/);
    expect(screen.getByText("4,001 / 4,000")).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(readChatSession("a").pending).toBeNull();
    expect(screen.getByRole("textbox", { name: "メッセージ" })).toHaveValue(long);
  });

  it.each([
    [400, {}],
    [409, { code: "conflict" }],
  ])("送り直しても通らん拒否（%s）は再接続でなく入力に戻す道を出す", async (status, body) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        const path = String(url);
        if (init?.method === "POST" && path.endsWith("/withdraw")) {
          return Response.json({
            turn: 1,
            history: [],
            storedTurn: { turn: 1, user: "通らない質問", answered: false },
          });
        }
        if (init?.method === "POST") {
          return Response.json({ message: "拒否", ...body }, { status });
        }
        return Response.json({ turn: 1, history: [] });
      }),
    );
    render(<ChatView characterId="a" characterName="案内役" />);
    fireEvent.change(screen.getByRole("textbox", { name: "メッセージ" }), {
      target: { value: "通らない質問" },
    });
    fireEvent.click(screen.getByRole("button", { name: "送信" }));
    // 確定的な拒否は「もう一度送れない時」の枠。出口は「入力に戻す」だけ。
    await screen.findByText("メッセージを送れませんでした。");
    expect(screen.queryByRole("button", { name: "もう一度" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "入力に戻す" }));
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "メッセージ" })).toHaveValue("通らない質問"),
    );
    expect(readChatSession("a").pending).toBeNull();
  });

  it.each([[404], [422]])(
    "会話やキャラを読めん（%s）時も、保留に閉じ込めず送信文を入力欄へ戻せる",
    async (status) => {
      const pending = {
        characterId: "a",
        conversationId: "conversation-a",
        requestId: "request-old",
        text: "読めない会話への質問",
        baseTurn: 1,
      };
      writeChatSession("a", { version: 1, conversationId: "conversation-a", pending });
      // 本番と同じく、送信も履歴も同じ理由で同じ状態を返す。
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => Response.json({ message: "拒否" }, { status })),
      );
      render(<ChatView characterId="a" characterName="案内役" />);
      await screen.findByText("会話を再開できませんでした。再試行してください。");
      fireEvent.click(screen.getByRole("button", { name: "入力に戻す" }));
      await waitFor(() =>
        expect(screen.getByRole("textbox", { name: "メッセージ" })).toHaveValue(
          "読めない会話への質問",
        ),
      );
      expect(readChatSession("a").pending).toBeNull();
    },
  );

  it("別のタブが後から保留を入れたら、こちらの送信が終わってもその保留を消さない", async () => {
    let releasePost: () => void = () => undefined;
    const posted = new Promise<void>((resolve) => {
      releasePost = resolve;
    });
    const otherTab = {
      characterId: "a",
      conversationId: "conversation-b",
      requestId: "request-other-tab",
      text: "別のタブの質問",
      baseTurn: 1,
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        void url;
        if (init?.method === "POST") {
          await posted;
          return new Response(
            'event: done\ndata: {"conversationId":"conversation-a","turn":1,"generationId":null}\n\n',
          );
        }
        return Response.json({
          turn: 2,
          history: [
            { id: "m-here-user", turn: 1, role: "user", content: "こちらの質問" },
            { id: "m-here-assistant", turn: 1, role: "assistant", content: "こちらへの応答" },
          ],
        });
      }),
    );
    render(<ChatView characterId="a" characterName="案内役" />);
    fireEvent.change(screen.getByRole("textbox", { name: "メッセージ" }), {
      target: { value: "こちらの質問" },
    });
    fireEvent.click(screen.getByRole("button", { name: "送信" }));
    await waitFor(() => expect(readChatSession("a").pending?.text).toBe("こちらの質問"));
    writeChatSession("a", { version: 1, conversationId: "conversation-b", pending: otherTab });
    releasePost();
    await screen.findByText("こちらへの応答");
    expect(readChatSession("a")).toEqual({
      version: 1,
      conversationId: "conversation-b",
      pending: otherTab,
    });
  });

  it("同じ会話を開いた別のタブが保留を入れ直したら、こちらの送信が終わってもその保留を消さない", async () => {
    let releasePost: () => void = () => undefined;
    const posted = new Promise<void>((resolve) => {
      releasePost = resolve;
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        void url;
        if (init?.method === "POST") {
          await posted;
          return new Response(
            'event: done\ndata: {"conversationId":"conversation-a","turn":1,"generationId":null}\n\n',
          );
        }
        return Response.json({ turn: 1, history: [] });
      }),
    );
    writeChatSession("a", { version: 1, conversationId: "conversation-a", pending: null });
    render(<ChatView characterId="a" characterName="案内役" />);
    await waitFor(() => expect(screen.getByRole("textbox", { name: "メッセージ" })).toBeEnabled());
    fireEvent.change(screen.getByRole("textbox", { name: "メッセージ" }), {
      target: { value: "こちらの質問" },
    });
    fireEvent.click(screen.getByRole("button", { name: "送信" }));
    await waitFor(() => expect(readChatSession("a").pending?.text).toBe("こちらの質問"));
    const otherTab = {
      characterId: "a",
      conversationId: "conversation-a",
      requestId: "request-other-tab",
      text: "別のタブの質問",
      baseTurn: 1,
    };
    writeChatSession("a", { version: 1, conversationId: "conversation-a", pending: otherTab });
    releasePost();
    await waitFor(() => expect(screen.getByRole("textbox", { name: "メッセージ" })).toBeEnabled());
    expect(readChatSession("a", "conversation-a").pending).toEqual(otherTab);
  });

  it("完了した送信は、直後の履歴の読み直しが失敗しても保留に残さず、入力にも戻さない", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) =>
        init?.method === "POST"
          ? new Response(
              'event: chunk\ndata: {"seq":0,"text":"届いた返事"}\n\nevent: done\ndata: {"conversationId":"conversation-a","turn":1,"generationId":null}\n\n',
            )
          : Response.json({ message: "設定が壊れています" }, { status: 422 }),
      ),
    );
    render(<ChatView characterId="a" characterName="案内役" />);
    fireEvent.change(screen.getByRole("textbox", { name: "メッセージ" }), {
      target: { value: "届いた質問" },
    });
    fireEvent.click(screen.getByRole("button", { name: "送信" }));
    await screen.findByRole("alert");
    expect(readChatSession("a").pending).toBeNull();
    expect(screen.queryByRole("button", { name: "入力に戻す" })).not.toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "メッセージ" })).toHaveValue("");
    expect(screen.getByText("届いた質問")).toBeInTheDocument();
  });

  it("再接続で完了だけが届き履歴を読めなくても、空の返信枠を残さない", async () => {
    const pending = {
      characterId: "a",
      conversationId: "conversation-a",
      requestId: "request-old",
      text: "前に送った質問",
      baseTurn: 1,
    };
    writeChatSession("a", { version: 1, conversationId: "conversation-a", pending });
    let historyCalls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        const path = String(url);
        if (init?.method === "POST") return new Response("", { status: 503 });
        if (path.includes("/turn?")) {
          return Response.json({
            active: null,
            request: { requestId: "request-old", status: "running", turn: 1, kind: "send" },
          });
        }
        // つなぎ直した受付は完了だけを配る（塊は来ない）。
        if (path.includes("/events?")) {
          return new Response(
            'event: done\ndata: {"conversationId":"conversation-a","turn":1,"generationId":null}\n\n',
          );
        }
        historyCalls += 1;
        return historyCalls === 1
          ? Response.json({ turn: 1, history: [] })
          : new Response("", { status: 503 });
      }),
    );
    render(<ChatView characterId="a" characterName="案内役" />);
    await screen.findByRole("alert");
    expect(readChatSession("a").pending).toBeNull();
    expect(screen.getByText("前に送った質問")).toBeInTheDocument();
    expect(document.querySelectorAll(".v2-bubble.assistant")).toHaveLength(0);
  });

  it("まだ作成中の送信は入力へ戻さず、保留と再接続の道を残す", async () => {
    // 取り下げを作成中（409）で断られた時は、その受付へつなぎ直して待ちの表示へ戻る。
    renderTerminalFailure(() =>
      Response.json({ code: "busy", message: "作成中" }, { status: 409 }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "入力に戻す" }));
    // 待ちの表示は板どおり「点 3 つの泡」。読み上げ名が「返事を書いています」。
    await screen.findByRole("status", { name: "返事を書いています" });
    expect(screen.getByRole("textbox", { name: "メッセージ" })).toHaveValue("");
    expect(readChatSession("a").pending?.requestId).toBe("request-old");
    expect(screen.getByRole("button", { name: "返事を止める" })).toBeInTheDocument();
  });

  it("通信が切れた時はブラウザの英語の文を出さず、送れなかった枠で保留を残す", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        void url;
        if (init?.method === "POST") throw new TypeError("Failed to fetch");
        return Response.json({ turn: 1, history: [] });
      }),
    );
    render(<ChatView characterId="a" characterName="案内役" />);
    fireEvent.change(screen.getByRole("textbox", { name: "メッセージ" }), {
      target: { value: "届くかな" },
    });
    fireEvent.click(screen.getByRole("button", { name: "送信" }));
    await screen.findByText("メッセージを送れませんでした。");
    expect(screen.queryByText(/Failed to fetch/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "もう一度" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "入力に戻す" })).toBeInTheDocument();
    expect(readChatSession("a").pending?.text).toBe("届くかな");
  });

  it("作成中で断られた送信（409 busy）は文を入力へ戻してやり直せる", async () => {
    writeChatSession("a", { version: 1, conversationId: "conversation-a", pending: null });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        void url;
        if (init?.method === "POST") {
          return Response.json({ code: "busy", message: "作成中" }, { status: 409 });
        }
        return Response.json({ turn: 1, history: [] });
      }),
    );
    render(<ChatView characterId="a" characterName="案内役" />);
    await waitFor(() => expect(screen.getByRole("textbox", { name: "メッセージ" })).toBeEnabled());
    fireEvent.change(screen.getByRole("textbox", { name: "メッセージ" }), {
      target: { value: "待っている質問" },
    });
    fireEvent.click(screen.getByRole("button", { name: "送信" }));
    // 別の受付が走っとるので受理されへん。文は入力へ戻り、出口は普通の「送信」。
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "メッセージ" })).toHaveValue("待っている質問"),
    );
    expect(readChatSession("a").pending).toBeNull();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "送信" })).toBeInTheDocument();
  });

  it("途中の失敗は「届かなかった」へ出し、「もう一度」の再送が確定的に断られたら入力に戻せる", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        const path = String(url);
        if (init?.method === "POST" && path.endsWith("/withdraw")) {
          return Response.json({
            turn: 1,
            history: [],
            storedTurn: { turn: 1, user: "届かん質問", answered: false },
          });
        }
        if (init?.method === "POST") {
          const retry = JSON.parse(String(init.body)) as { retry?: boolean };
          // 初回は途中の失敗（再試行できる印）、作り直し（retry:true）は確定的な拒否。
          return new Response(
            retry.retry === true
              ? 'event: error\ndata: {"code":"conflict","message":"返信を完了できませんでした。入力に戻してください。","terminal":true}\n\n'
              : 'event: error\ndata: {"message":"返信を完了できませんでした。再試行してください。","terminal":false}\n\n',
          );
        }
        return Response.json({ turn: 1, history: [] });
      }),
    );
    render(<ChatView characterId="a" characterName="案内役" />);
    fireEvent.change(screen.getByRole("textbox", { name: "メッセージ" }), {
      target: { value: "届かん質問" },
    });
    fireEvent.click(screen.getByRole("button", { name: "送信" }));

    // 途中の失敗は 5 分待たず失敗の枠へ出る。出口は「もう一度」だけ。
    // 初手（まだ返事の無い会話）なので文言は板 TalkFirst「はじまりを書けませんでした。」。
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("はじまりを書けませんでした。");
    expect(screen.queryByRole("button", { name: "入力に戻す" })).not.toBeInTheDocument();

    // 作り直しが確定的に断られたら「もう一度」は消えて「入力に戻す」だけ残る。
    fireEvent.click(screen.getByRole("button", { name: "もう一度" }));
    const rejected = await screen.findByRole("alert");
    await waitFor(() => expect(rejected).toHaveTextContent("このままでは送れません。"));
    fireEvent.click(await screen.findByRole("button", { name: "入力に戻す" }));
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "メッセージ" })).toHaveValue("届かん質問"),
    );
    expect(screen.getByRole("textbox", { name: "メッセージ" })).toBeEnabled();
    expect(readChatSession("a").pending).toBeNull();
  });

  it("部屋の試行が始まった印（attempt）で「返事を書いています」へ進み、止めるが出る", async () => {
    const encoder = new TextEncoder();
    const chatPosts: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === "POST" && String(url).endsWith("/api/chat/a")) {
          chatPosts.push(String(init.body));
          // attempt を届けたら流れはそのまま（生成が続いている途中）。
          return new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(
                  encoder.encode('id: 1\nevent: attempt\ndata: {"attempt":1}\n\n'),
                );
              },
            }),
          );
        }
        return Response.json({ turn: 1, history: [] });
      }),
    );
    render(<ChatView characterId="a" characterName="案内役" />);
    fireEvent.change(screen.getByRole("textbox", { name: "メッセージ" }), {
      target: { value: "書いてる途中" },
    });
    fireEvent.click(screen.getByRole("button", { name: "送信" }));

    await screen.findByRole("status", { name: "返事を書いています" });
    // 初手（まだ返事の無い会話）の待ちは板 TalkFirst「はじまりを書いています」。
    expect(screen.getByText("はじまりを書いています")).toBeInTheDocument();
    // 待ちの間は送信ボタンではなく「返事を止める」が出る。
    expect(screen.getByRole("button", { name: "返事を止める" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "送信" })).not.toBeInTheDocument();

    // 返事待ちでは Enter で次を送らない。書きかけの文は入力へ残る。
    const box = screen.getByRole("textbox", { name: "メッセージ" });
    fireEvent.change(box, { target: { value: "返事の後に送る" } });
    fireEvent.keyDown(box, { key: "Enter" });
    await act(async () => Promise.resolve());
    expect(chatPosts).toHaveLength(1);
    expect(box).toHaveValue("返事の後に送る");
  });

  it("塊が届いた後の失敗は「途中で止まった」へ出る（cut_off）", async () => {
    const judge = JSON.stringify({
      ok: true,
      reasons: [],
      warnings: [],
      checks: {
        ngram: { ok: true, ratio: 0, matchedPhrases: [], exactRepeat: false },
        nearDuplicate: { ok: true, matches: [] },
        voice: { ok: true, endingsMismatch: false },
        format: { ok: true },
        empty: { ok: true },
      },
    });
    const chunk = `event: chunk\ndata: {"seq":0,"text":"届きかけの返事","judge":${judge},"attempt":1,"preExtend":true}\n\n`;
    const failure =
      'event: error\ndata: {"code":"generation_failed","message":"返信を完了できませんでした。再試行してください。","terminal":false}\n\n';
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) =>
        init?.method === "POST"
          ? new Response(chunk + failure)
          : Response.json({ turn: 1, history: [] }),
      ),
    );
    render(<ChatView characterId="a" characterName="案内役" />);
    fireEvent.change(screen.getByRole("textbox", { name: "メッセージ" }), {
      target: { value: "途中で切れる質問" },
    });
    fireEvent.click(screen.getByRole("button", { name: "送信" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("返事が途中で止まりました。");
    // 届きかけの返事の救い方は「もう一度」（作り直し）だけ。
    expect(alert.querySelectorAll("button")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "もう一度" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "入力に戻す" })).not.toBeInTheDocument();
    expect(screen.queryByText("作成中")).not.toBeInTheDocument();
    expect(screen.queryByText(/^\d+秒$/)).not.toBeInTheDocument();
  });

  it("試行の上限（attempt_limit）の失敗は「もう一度送れない時」へ出る", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) =>
        init?.method === "POST"
          ? new Response(
              'event: error\ndata: {"code":"attempt_limit","message":"返信を完了できませんでした。入力に戻してください。","terminal":true}\n\n',
            )
          : Response.json({ turn: 1, history: [] }),
      ),
    );
    render(<ChatView characterId="a" characterName="案内役" />);
    fireEvent.change(screen.getByRole("textbox", { name: "メッセージ" }), {
      target: { value: "何度送っても届かん質問" },
    });
    fireEvent.click(screen.getByRole("button", { name: "送信" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("メッセージを送れませんでした。");
    expect(alert).toHaveTextContent("このままでは送れません。");
    expect(alert).toHaveTextContent("入力に戻して、書き直してください。");
    // 「もう一度」は出さん（試行の上限に達した受付を送り直しても同じ結果）。
    expect(screen.queryByRole("button", { name: "もう一度" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "入力に戻す" })).toBeInTheDocument();
    expect(screen.getByText("まだ送れていません")).toBeInTheDocument();
  });

  it("止めて保存された時の読み直しは届いたターンだけで、読み込んだ古い発言を残す", async () => {
    const historyQueries: string[] = [];
    const encoder = new TextEncoder();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        const path = String(url);
        if (init?.method === "POST" && path.endsWith("/stop")) {
          return Response.json({ outcome: "saved", turn: 3 });
        }
        if (init?.method === "POST") {
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(
                encoder.encode('event: chunk\ndata: {"seq":0,"text":"途中の返事","attempt":1}\n\n'),
              );
            },
          });
          return new Response(stream);
        }
        const query = new URL(path, "http://localhost").search;
        historyQueries.push(query);
        if (query.includes("fromTurn=3")) {
          return Response.json({
            turn: 4,
            history: [
              { id: "m5", turn: 3, role: "user", content: "止める質問" },
              { id: "m6", turn: 3, role: "assistant", content: "保存された返事" },
            ],
          });
        }
        return Response.json({
          turn: 3,
          history: [
            { id: "m1", turn: 1, role: "user", content: "前の質問1" },
            { id: "m2", turn: 1, role: "assistant", content: "前の返事1" },
            { id: "m3", turn: 2, role: "user", content: "前の質問2" },
            { id: "m4", turn: 2, role: "assistant", content: "前の返事2" },
          ],
        });
      }),
    );
    render(
      <ChatView characterId="a" characterName="案内役" initialConversationId="conversation-a" />,
    );
    await screen.findByText("前の返事1");
    fireEvent.change(screen.getByRole("textbox", { name: "メッセージ" }), {
      target: { value: "止める質問" },
    });
    fireEvent.click(screen.getByRole("button", { name: "送信" }));
    fireEvent.click(await screen.findByRole("button", { name: "返事を止める" }));

    await screen.findByText("保存された返事");
    expect(screen.getByText("前の返事1")).toBeInTheDocument();
    expect(screen.getByText("前の返事2")).toBeInTheDocument();
    expect(historyQueries.some((query) => query.includes("fromTurn=3"))).toBe(true);
  });

  it("小出しの途中で止めの POST が届かん時は、残りの塊を全部出して通常へ戻る", async () => {
    // FR-9/S-14b。小出しの予定時刻を先へ伸ばし、出し切る前の途中状態を作る。
    const judge = JSON.stringify({
      ok: true,
      reasons: [],
      warnings: [],
      checks: {
        ngram: { ok: true, ratio: 0, matchedPhrases: [], exactRepeat: false },
        nearDuplicate: { ok: true, matches: [] },
        voice: { ok: true, endingsMismatch: false },
        format: { ok: true },
        empty: { ok: true },
      },
    });
    const chunk = (seq: number, text: string) =>
      `event: chunk\ndata: {"seq":${seq},"text":"${text}","judge":${judge},"attempt":1,"preExtend":true}\n\n`;
    const far = Date.now() + 60_000;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        const path = String(url);
        if (init?.method === "POST" && path.endsWith("/stop")) {
          throw new TypeError("Failed to fetch");
        }
        if (init?.method === "POST") {
          return new Response(
            chunk(0, "一つ目の返事") +
              chunk(1, "二つ目の返事") +
              chunk(2, "三つ目の返事") +
              `event: done\ndata: {"conversationId":"conversation-a","turn":1,"generationId":null,"sendAt":[0,${far},${far}]}\n\n`,
          );
        }
        return Response.json({
          turn: 2,
          history: [
            { id: "m1", turn: 1, role: "user", content: "途中で止める質問" },
            { id: "m2", turn: 1, role: "assistant", content: "保存済みの返事" },
          ],
        });
      }),
    );
    render(<ChatView characterId="a" characterName="案内役" />);
    fireEvent.change(screen.getByRole("textbox", { name: "メッセージ" }), {
      target: { value: "途中で止める質問" },
    });
    fireEvent.click(screen.getByRole("button", { name: "送信" }));

    // 先頭の塊だけ出て、残りは予定時刻待ち（小出しの途中）。返事は届き始めたので、
    // 待ちの「作成中」と経過は重ねない。
    await screen.findByText("一つ目の返事");
    expect(screen.queryByText("二つ目の返事")).not.toBeInTheDocument();
    expect(screen.queryByText("作成中")).not.toBeInTheDocument();
    expect(screen.queryByText(/^\d+秒$/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "返事を止める" }));

    // 届かんかったので、残りを全部出して入力へ戻る（作成中の「…」も消える）。
    await screen.findByText("三つ目の返事");
    expect(screen.getByText("二つ目の返事")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "送信" })).toBeInTheDocument();
    expect(document.querySelectorAll(".v2-message-turn.assistant.pending")).toHaveLength(0);
  });

  it("字数カウンタは上限の 8 割を超えた時だけ出て、超過で失敗の文と「!」を足す", () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ turn: 1, history: [] })),
    );
    render(<ChatView characterId="a" characterName="案内役" />);
    const box = screen.getByRole("textbox", { name: "メッセージ" });
    // 8 割（3,200）までは出さん。
    fireEvent.change(box, { target: { value: "あ".repeat(3200) } });
    expect(screen.queryByText(/\/ 4,000/)).not.toBeInTheDocument();
    // 8 割超で数えだけ出る（失敗の文はまだ出さん）。
    fireEvent.change(box, { target: { value: "あ".repeat(3201) } });
    expect(screen.getByText("3,201 / 4,000")).toBeInTheDocument();
    expect(screen.queryByText(/メッセージは/)).not.toBeInTheDocument();
    // 超過で失敗の文と「!」の印を足す。送信ボタンは止まる。
    fireEvent.change(box, { target: { value: "あ".repeat(4001) } });
    expect(screen.getByText(/いま 4,001 文字です。/)).toBeInTheDocument();
    expect(screen.getByText("4,001 / 4,000")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "送信" })).toBeDisabled();
  });

  it("携帯幅で持つ手が左でも、入力欄は先頭行で操作行だけ左右入れ替えになる", () => {
    const css = readFileSync(resolve(__dirname, "talk-screen.css"), "utf8");
    const mediaStart = css.indexOf("@media (max-width: 520px)");
    const mediaEnd = css.indexOf("/* 字数カウンタ", mediaStart);
    const mobileCss = css.slice(mediaStart, mediaEnd);
    expect(mobileCss).toMatch(/\.v2-chat-form\[data-hand="left"\] textarea \{\s+order: 1;/);
    expect(mobileCss).toMatch(
      /\.v2-chat-form\[data-hand="left"\] button\[type="submit"\],\s+\.v2-talk-footer \.v2-chat-form\[data-hand="left"\] \.v2-turn-stop \{\s+order: 2;/,
    );
    expect(mobileCss).toMatch(/\.v2-chat-form\[data-hand="left"\] \.v2-talk-plus \{\s+order: 3;/);
  });

  it("持つ手が左の時は、＋と入力・送信の並びを左右入れ替える（板 TalkLeft）", () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ turn: 1, history: [] })),
    );
    render(<ChatView characterId="a" characterName="案内役" handedness="left" />);
    const form = screen.getByRole("textbox", { name: "メッセージ" }).closest("form");
    expect(form).toHaveAttribute("data-hand", "left");
    // DOM の順は＋・入力・送信のまま保ち、並び替えは CSS の order に任せる。
    const children = Array.from(form?.querySelectorAll("button, textarea") ?? []);
    expect(children.indexOf(form?.querySelector(".v2-talk-plus") as Element)).toBeLessThan(
      children.indexOf(form?.querySelector('button[type="submit"]') as Element),
    );
  });

  it("「＋」のトレイは板どおりの構成で、返事の候補の入切は端末に残る", () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ turn: 1, history: [] })),
    );
    render(<ChatView characterId="a" characterName="案内役" />);
    fireEvent.click(screen.getByRole("button", { name: /ひらく/ }));
    const tray = document.querySelector(".v2-talk-tray");
    expect(tray).toHaveTextContent("よく使う");
    expect(tray).toHaveTextContent("画像をもらう");
    // 非対応端末でも「電話する」の札は出し、押した先の通話の画面で使えないと伝える（板 Call）。
    expect(tray).toHaveTextContent("電話する");
    expect(tray).toHaveTextContent("この会話");
    expect(tray).toHaveTextContent("雰囲気");
    expect(tray).toHaveTextContent("心の声");
    const suggestRow = within(tray as HTMLElement).getByRole("button", {
      name: /返事の候補/,
    });
    expect(suggestRow).toHaveTextContent("オン");
    expect(tray).toHaveTextContent("場面");
    expect(tray).toHaveTextContent("いまの場面");
    expect(tray).toHaveTextContent("しおり");
    expect(tray).toHaveTextContent("もらう画像の設定");
    // 切った選択は端末へ残る。
    fireEvent.click(suggestRow);
    expect(suggestRow).toHaveTextContent("オフ");
    expect(localStorage.getItem("v2-suggest:a")).toBe("0");
  });
  // メソッドを持つ側に spy を刺す。setup.ts の差し替えは自前のプロパティで持ち、
  // jsdom の Storage は prototype で持つので、prototype 固定だと spy が呼ばれない。
  const storageOwner = (method: "getItem" | "setItem"): Storage =>
    Object.hasOwn(localStorage, method) ? localStorage : Storage.prototype;

  it("心の声の入切は端末に残り、開き直しても保たれる", () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ turn: 1, history: [] })),
    );
    localStorage.removeItem("v2-inner-voice");
    const first = render(<ChatView characterId="a" characterName="案内役" />);
    fireEvent.click(screen.getByRole("button", { name: /ひらく/ }));
    const row = () =>
      within(document.querySelector(".v2-talk-tray") as HTMLElement).getByRole("button", {
        name: /心の声/,
      });
    expect(row()).toHaveTextContent("オン");
    fireEvent.click(row());
    expect(row()).toHaveTextContent("オフ");
    expect(localStorage.getItem("v2-inner-voice")).toBe("0");
    first.unmount();

    // 保存がキャラ単位に戻ると別のキャラでオンに戻るので、その回帰を検出する。
    render(<ChatView characterId="b" characterName="案内役" />);
    fireEvent.click(screen.getByRole("button", { name: /ひらく/ }));
    expect(row()).toHaveTextContent("オフ");
    expect(document.querySelector(".v2-chat")).toHaveAttribute("data-hide-inner", "true");
    fireEvent.click(row());
    expect(row()).toHaveTextContent("オン");
    expect(localStorage.getItem("v2-inner-voice")).toBe("1");
  });

  it("心の声の保存を読めない・書けない時もオンのまま動く", () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ turn: 1, history: [] })),
    );
    const getItem = vi.spyOn(storageOwner("getItem"), "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    const setItem = vi.spyOn(storageOwner("setItem"), "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    try {
      render(<ChatView characterId="a" characterName="案内役" />);
      fireEvent.click(screen.getByRole("button", { name: /ひらく/ }));
      const row = within(document.querySelector(".v2-talk-tray") as HTMLElement).getByRole(
        "button",
        { name: /心の声/ },
      );
      expect(row).toHaveTextContent("オン");
      fireEvent.click(row);
      expect(row).toHaveTextContent("オフ");
      // 読み書きの両方が実際に失敗経路を通ったことを確かめる。
      expect(getItem).toHaveBeenCalledWith("v2-inner-voice");
      expect(setItem).toHaveBeenCalledWith("v2-inner-voice", "0");
    } finally {
      getItem.mockRestore();
      setItem.mockRestore();
    }
  });

  it("保存したオフは SSR の HTML から hydrate した後も効く", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ turn: 1, history: [] })),
    );
    localStorage.setItem("v2-inner-voice", "0");
    const { renderToString } = await import("react-dom/server");
    const { hydrateRoot } = await import("react-dom/client");
    const container = document.createElement("div");
    document.body.appendChild(container);
    // サーバーには localStorage が無いので、HTML は既定の「表示」で出る。
    const serverStorage = vi.spyOn(storageOwner("getItem"), "getItem").mockImplementation(() => {
      throw new Error("no localStorage on server");
    });
    try {
      container.innerHTML = renderToString(<ChatView characterId="a" characterName="案内役" />);
    } finally {
      serverStorage.mockRestore();
    }
    expect(container.querySelector(".v2-chat")).toHaveAttribute("data-hide-inner", "false");
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    let root: ReturnType<typeof hydrateRoot> | undefined;
    try {
      await act(async () => {
        root = hydrateRoot(container, <ChatView characterId="a" characterName="案内役" />);
      });
      expect(errors).not.toHaveBeenCalled();
      expect(container.querySelector(".v2-chat")).toHaveAttribute("data-hide-inner", "true");
    } finally {
      errors.mockRestore();
      // effect の購読を解除してから DOM を消す。
      await act(async () => {
        root?.unmount();
      });
      container.remove();
    }
  });

  it("通話の札は端末の能力で変えず、SSR との差で hydration 警告を出さない", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ turn: 1, history: [] })),
    );
    const { renderToString } = await import("react-dom/server");
    const { hydrateRoot } = await import("react-dom/client");
    const container = document.createElement("div");
    document.body.appendChild(container);
    const speechWindow = window as unknown as {
      SpeechRecognition?: unknown;
      webkitSpeechRecognition?: unknown;
    };
    const originalSpeechRecognition = speechWindow.SpeechRecognition;
    const originalWebkitSpeechRecognition = speechWindow.webkitSpeechRecognition;
    delete speechWindow.SpeechRecognition;
    delete speechWindow.webkitSpeechRecognition;
    // サーバーは SpeechRecognition を持たないが、通話ボタンは能力で出し分けない。
    const onCallOpen = vi.fn();
    container.innerHTML = renderToString(
      <ChatView characterId="a" characterName="案内役" onCallOpen={onCallOpen} />,
    );
    expect(container.querySelector('[aria-label="通話"]')).not.toBeNull();
    class FakeSpeechRecognition {}
    speechWindow.SpeechRecognition = FakeSpeechRecognition;
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    let root: ReturnType<typeof hydrateRoot> | undefined;
    try {
      await act(async () => {
        root = hydrateRoot(
          container,
          <ChatView characterId="a" characterName="案内役" onCallOpen={onCallOpen} />,
        );
      });
      expect(errors).not.toHaveBeenCalled();
      const button = container.querySelector<HTMLButtonElement>('[aria-label="通話"]');
      expect(button).not.toBeNull();
      await act(async () => {
        button?.click();
      });
      expect(onCallOpen).toHaveBeenCalledTimes(1);
    } finally {
      errors.mockRestore();
      await act(async () => {
        root?.unmount();
      });
      container.remove();
      if (originalSpeechRecognition === undefined) delete speechWindow.SpeechRecognition;
      else speechWindow.SpeechRecognition = originalSpeechRecognition;
      if (originalWebkitSpeechRecognition === undefined)
        delete speechWindow.webkitSpeechRecognition;
      else speechWindow.webkitSpeechRecognition = originalWebkitSpeechRecognition;
    }
  });
});

describe("ChatView 小出しの最中の送信（#196）", () => {
  afterEach(() => {
    cleanup();
    localStorage.clear();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const judge = JSON.stringify({
    ok: true,
    reasons: [],
    warnings: [],
    checks: {
      ngram: { ok: true, ratio: 0, matchedPhrases: [], exactRepeat: false },
      nearDuplicate: { ok: true, matches: [] },
      voice: { ok: true, endingsMismatch: false },
      format: { ok: true },
      empty: { ok: true },
    },
  });
  const chunk = (seq: number, text: string) =>
    `event: chunk\ndata: {"seq":${seq},"text":"${text}","judge":${judge},"attempt":1,"preExtend":true}\n\n`;
  const done = (turn: number, sendAt: string) =>
    `event: done\ndata: {"conversationId":"conversation-a","turn":${turn},"generationId":null${sendAt}}\n\n`;
  // 先頭だけ即出し、残りは遠い先（小出しの途中で止まる）。
  const slowReply = (label: string, turn: number) =>
    chunk(0, `${label}一`) +
    chunk(1, `${label}二`) +
    chunk(2, `${label}三`) +
    done(turn, ',"sendAt":[0,60000,60000]');
  const quickReply = (text: string, turn: number) => chunk(0, text) + done(turn, "");

  const deferred = () => {
    let release = () => {};
    const promise = new Promise<void>((resolve) => {
      release = resolve;
    });
    return { promise, release };
  };

  const bubbleTexts = () =>
    Array.from(document.querySelectorAll(".v2-message-turn")).map((node) => node.textContent ?? "");

  const expectOrder = (expected: string[]) => {
    const texts = bubbleTexts();
    const order = expected.map((part) => texts.findIndex((text) => text.includes(part)));
    expect(order.every((index) => index >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  };

  // 送った本文ごとに返す流れを決める（再接続で POST が重なっても取り違えんため）。
  const posted: string[] = [];
  // 履歴は送った分だけ積む（固定の台詞を返すと並びの比較が飾りになる）。
  // hold に入れた発言は、その Promise が解けるまで返事を返さん（返事待ちの最中の画面を覗くため）。
  const stubReplies = (
    replies: Record<string, string>,
    hold: Record<string, Promise<void>> = {},
  ) => {
    posted.length = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        // 返事の候補の自動取得（/suggest）も POST。送信の数えには入れん（本文を持たん別口）。
        if (String(url).endsWith("/suggest")) return Response.json({ suggestions: [] });
        if (init?.method === "POST") {
          const body = JSON.parse(String(init.body)) as { text: string };
          posted.push(body.text);
          await hold[body.text];
          return new Response(replies[body.text]);
        }
        const history = posted.flatMap((text, index) => [
          { id: `u${index}`, turn: index + 1, role: "user", content: text },
          {
            id: `a${index}`,
            turn: index + 1,
            role: "assistant",
            content: [...replies[text].matchAll(/"text":"([^"]*)"/g)].map((m) => m[1]).join(""),
          },
        ]);
        return Response.json({ turn: posted.length + 1, history });
      }),
    );
  };

  const sendMessage = (text: string) => {
    fireEvent.change(screen.getByRole("textbox", { name: "メッセージ" }), {
      target: { value: text },
    });
    // 小出しの最中は送信ボタンが「止める」に替わるので、Enter 相当のフォーム送信で送る。
    const form = screen.getByRole("textbox", { name: "メッセージ" }).closest("form");
    if (form === null) throw new Error("フォームが無い");
    fireEvent.submit(form);
  };

  it("小出しの最中に次を送ると、前の返信の残りは新しい発言の前に出て、「…」の枠も残らない", async () => {
    const gate = deferred();
    stubReplies(
      { 最初の発言: slowReply("前", 1), 次の発言: quickReply("次の返事", 2) },
      { 次の発言: gate.promise },
    );
    render(<ChatView characterId="a" characterName="案内役" />);
    sendMessage("最初の発言");
    await screen.findByText("前一");
    expect(screen.queryByText("前二")).not.toBeInTheDocument();

    sendMessage("次の発言");
    // 返事が返る前の時点で、残りの塊は新しい発言より前に出し切られている。
    await screen.findByText("前三");
    expectOrder(["前一", "前二", "前三", "次の発言"]);
    gate.release();
    await screen.findByText("次の返事");

    expectOrder(["前一", "前二", "前三", "次の発言", "次の返事"]);
    expect(document.querySelectorAll(".v2-message-turn.assistant.pending")).toHaveLength(0);
  });

  it("小出しの最中に全部表示を押すと、残りが一度に出て待ちの表示へ戻らない", async () => {
    stubReplies({ 最初の発言: slowReply("前", 1) });
    render(<ChatView characterId="a" characterName="案内役" />);
    sendMessage("最初の発言");
    await screen.findByText("前一");
    expect(screen.queryByText("前二")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "全部表示" }));

    expect(screen.getByText("前二")).toBeInTheDocument();
    expect(screen.getByText("前三")).toBeInTheDocument();
    expect(document.querySelectorAll(".v2-message-turn.assistant.pending")).toHaveLength(0);
    expect(screen.queryByRole("button", { name: "返事を止める" })).not.toBeInTheDocument();
  });

  it("最後の1塊だけ残った所で全部表示を押しても、残りを出して待ちを終える", async () => {
    const almostDone =
      chunk(0, "前一") + chunk(1, "前二") + chunk(2, "前三") + done(1, ',"sendAt":[0,0,60000]');
    stubReplies({ 最初の発言: almostDone });
    render(<ChatView characterId="a" characterName="案内役" />);
    sendMessage("最初の発言");
    await screen.findByText("前二");
    expect(screen.queryByText("前三")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "全部表示" }));

    expect(screen.getByText("前三")).toBeInTheDocument();
    expect(document.querySelectorAll(".v2-message-turn.assistant.pending")).toHaveLength(0);
  });

  it("全部表示の直後に次を送っても、出し切った塊が重ならない", async () => {
    const gate = deferred();
    stubReplies(
      { 最初の発言: slowReply("前", 1), 次の発言: quickReply("次の返事", 2) },
      { 次の発言: gate.promise },
    );
    render(<ChatView characterId="a" characterName="案内役" />);
    sendMessage("最初の発言");
    await screen.findByText("前一");
    fireEvent.click(screen.getByRole("button", { name: "全部表示" }));

    sendMessage("次の発言");
    gate.release();
    await screen.findByText("次の返事");

    expectOrder(["前一", "前二", "前三", "次の発言", "次の返事"]);
    expect(bubbleTexts().filter((text) => text.includes("前二"))).toHaveLength(1);
    expect(document.querySelectorAll(".v2-message-turn.assistant.pending")).toHaveLength(0);
  });

  it("小出しの最中に 2 回続けて送っても、並びは送った順のまま「…」も残らない", async () => {
    const gate2 = deferred();
    const gate3 = deferred();
    stubReplies(
      {
        発言1: slowReply("前", 1),
        発言2: slowReply("中", 2),
        発言3: quickReply("最後の返事", 3),
      },
      { 発言2: gate2.promise, 発言3: gate3.promise },
    );
    render(<ChatView characterId="a" characterName="案内役" />);
    sendMessage("発言1");
    await screen.findByText("前一");
    sendMessage("発言2");
    // 2 回目の返事が返る前に、1 つ目の返信の残り（2 つ）が発言2 の前に出し切られている。
    await screen.findByText("前三");
    expectOrder(["前一", "前二", "前三", "発言2"]);
    gate2.release();
    await screen.findByText("中一");
    sendMessage("発言3");
    await screen.findByText("中三");
    expectOrder(["前三", "発言2", "中一", "中二", "中三", "発言3"]);
    gate3.release();
    await screen.findByText("最後の返事");

    expectOrder(["前一", "前二", "前三", "発言2", "中一", "中二", "中三", "発言3", "最後の返事"]);
    // 送信は 1 発言につき 1 回だけ（再送・二重送信が無い）。
    expect(posted).toEqual(["発言1", "発言2", "発言3"]);
    expect(document.querySelectorAll(".v2-message-turn.assistant.pending")).toHaveLength(0);
  });

  it("小出しの最中に画面を開き直すと、並びは保存どおりで「…」も残らない", async () => {
    stubReplies({ 最初の発言: slowReply("前", 1) });
    const first = render(<ChatView characterId="a" characterName="案内役" />);
    sendMessage("最初の発言");
    await screen.findByText("前一");
    first.unmount();

    render(<ChatView characterId="a" characterName="案内役" />);
    await screen.findByText("前一前二前三");
    expectOrder(["最初の発言", "前一前二前三"]);
    expect(document.querySelectorAll(".v2-message-turn.assistant.pending")).toHaveLength(0);
  });

  it("小出しの最中に画像を頼んでも、履歴で置き換えたあとに前の返信の残りが重ならん", async () => {
    const reply =
      chunk(0, "前一") + chunk(1, "前二") + chunk(2, "前三") + done(1, ',"sendAt":[0,300,300]');
    stubReplies({ 最初の発言: reply });
    const base = globalThis.fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: RequestInfo | URL, init?: RequestInit) =>
        String(url).endsWith("/images")
          ? Response.json({ messageId: "img1", imageUrl: "/api/media/img1" })
          : base(url, init),
      ),
    );
    render(<ChatView characterId="a" characterName="案内役" />);
    sendMessage("最初の発言");
    await screen.findByText("前一");
    expect(screen.queryByText("前二")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /ひらく/ }));
    fireEvent.click(screen.getByRole("button", { name: /画像をもらう/ }));
    await screen.findByText("前一前二前三");
    // 残りを出し切ったあとは phase が idle に戻り、送信ボタンが「止める」のまま残らん。
    expect(screen.getByRole("button", { name: "送信" })).toBeInTheDocument();
    const before = bubbleTexts();
    // 予定（300ms）が過ぎても、残りの塊が履歴の後ろへ足されたり「…」が出たりせん。
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(bubbleTexts()).toEqual(before);
    expect(screen.queryByText("前二")).not.toBeInTheDocument();
    expect(document.querySelectorAll(".v2-message-turn.assistant.pending")).toHaveLength(0);
  });

  it("返信を2回読み終えて画像を作っても、最初のやり取りが残る", async () => {
    stubReplies({
      最初の発言: quickReply("最初の返事", 1),
      次の発言: quickReply("次の返事", 2),
    });
    const base = globalThis.fetch;
    let imageCreated = false;
    const rowsFor = (firstTurn: number) => {
      const rows = [
        { id: "u1", turn: 1, role: "user", content: "最初の発言" },
        { id: "a1", turn: 1, role: "assistant", content: "最初の返事" },
        { id: "u2", turn: 2, role: "user", content: "次の発言" },
        { id: "a2", turn: 2, role: "assistant", content: "次の返事" },
      ];
      return rows.filter((row) => row.turn >= firstTurn && row.turn <= posted.length);
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        const path = String(url);
        if (init?.method === "POST" && path.endsWith("/images")) {
          imageCreated = true;
          return Response.json({ messageId: "img1", imageUrl: "/api/media/img1" });
        }
        if (path.includes("/history?")) {
          const firstTurn = Number(new URLSearchParams(path.split("?")[1]).get("fromTurn") ?? "1");
          return Response.json({
            turn: imageCreated ? 4 : posted.length + 1,
            hasMore: false,
            nextBeforeTurn: null,
            history: [
              ...rowsFor(firstTurn),
              ...(imageCreated
                ? [{ id: "img1", turn: 3, role: "assistant", content: "（画像を生成した）" }]
                : []),
            ],
          });
        }
        return base(url, init);
      }),
    );
    render(<ChatView characterId="a" characterName="案内役" />);
    sendMessage("最初の発言");
    await screen.findByText("最初の返事");
    sendMessage("次の発言");
    await screen.findByText("次の返事");

    fireEvent.click(screen.getByRole("button", { name: /ひらく/ }));
    fireEvent.click(screen.getByRole("button", { name: /画像をもらう/ }));

    await screen.findByText("（画像を生成した）");
    expect(screen.getByText("最初の発言")).toBeInTheDocument();
    expect(screen.getByText("最初の返事")).toBeInTheDocument();
    expect(screen.getByText("次の返事")).toBeInTheDocument();
  });

  describe("参照画像から画像を作る", () => {
    const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
    const startChat = async (imageResponse: () => Response) => {
      stubReplies({ 最初の発言: quickReply("前一", 1) });
      const base = globalThis.fetch;
      const bodies: Record<string, unknown>[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
          if (!String(url).endsWith("/images") || init?.method !== "POST") return base(url, init);
          bodies.push(JSON.parse(String(init.body)));
          return imageResponse();
        }),
      );
      render(<ChatView characterId="a" characterName="案内役" />);
      sendMessage("最初の発言");
      await screen.findByText("前一");
      fireEvent.click(screen.getByRole("button", { name: /ひらく/ }));
      return bodies;
    };
    const attach = async (name = "ref.png", type = "image/png") => {
      const file = new File([PNG_BYTES], name, { type });
      fireEvent.change(screen.getByLabelText("参照画像から作る"), { target: { files: [file] } });
      await screen.findByRole("img", { name: `参照画像: ${name}` });
    };

    it("上げた画像と依頼文が画像の依頼へ載り、作れたら外れる", async () => {
      const bodies = await startChat(() =>
        Response.json({ messageId: "img1", imageUrl: "/api/media/img1" }),
      );
      await attach();
      fireEvent.change(screen.getByLabelText("参照画像への依頼"), {
        target: { value: "夕方の窓辺" },
      });
      fireEvent.click(screen.getByRole("button", { name: /画像をもらう/ }));
      await waitFor(() => expect(bodies).toHaveLength(1));
      expect(bodies[0]).toMatchObject({
        instruction: "夕方の窓辺",
        referenceImage: { mediaType: "image/png", data: btoa(String.fromCharCode(...PNG_BYTES)) },
      });
      await waitFor(() =>
        expect(screen.queryByRole("img", { name: /参照画像/ })).not.toBeInTheDocument(),
      );
    });

    it("作れなかった時は参照画像と依頼文が残り、そのまま押し直せる", async () => {
      const bodies = await startChat(() =>
        Response.json({ message: "画像を生成できませんでした。" }, { status: 502 }),
      );
      await attach();
      fireEvent.change(screen.getByLabelText("参照画像への依頼"), {
        target: { value: "夕方の窓辺" },
      });
      fireEvent.click(screen.getByRole("button", { name: /画像をもらう/ }));
      await screen.findByText("画像を生成できませんでした。");
      expect(screen.getByRole("img", { name: "参照画像: ref.png" })).toBeInTheDocument();
      expect(screen.getByLabelText("参照画像への依頼")).toHaveValue("夕方の窓辺");
      fireEvent.click(screen.getByRole("button", { name: /画像をもらう/ }));
      await waitFor(() => expect(bodies).toHaveLength(2));
    });

    it("作れたのに履歴の読み直しだけ失敗しても、参照画像は外れて二重に作らない", async () => {
      const bodies = await startChat(() =>
        Response.json({ messageId: "img1", imageUrl: "/api/media/img1" }),
      );
      await attach();
      const stubbed = globalThis.fetch;
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
          if (String(url).includes("/history") || (init?.method ?? "GET") === "GET") {
            throw new TypeError("Failed to fetch");
          }
          return stubbed(url, init);
        }),
      );
      fireEvent.click(screen.getByRole("button", { name: /画像をもらう/ }));
      await waitFor(() =>
        expect(screen.queryByRole("img", { name: /参照画像/ })).not.toBeInTheDocument(),
      );
      expect(bodies).toHaveLength(1);
    });

    it("読込中に選んだ別の画像は、前の画像の生成が成功しても消えない", async () => {
      let release: () => void = () => {};
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const bodies = await startChat(() =>
        Response.json({ messageId: "img1", imageUrl: "/api/media/img1" }),
      );
      await attach("a.png");
      fireEvent.change(screen.getByLabelText("参照画像への依頼"), {
        target: { value: "夕方の窓辺" },
      });
      const gated = globalThis.fetch;
      let postDone = false;
      let historyReloaded = false;
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
          const isPost = String(url).endsWith("/images") && init?.method === "POST";
          if (isPost) await gate;
          const response = await gated(url, init);
          if (isPost) postDone = true;
          else if (postDone) historyReloaded = true;
          return response;
        }),
      );
      const pending: { finish: () => void }[] = [];
      vi.stubGlobal(
        "FileReader",
        class {
          onerror: (() => void) | null = null;
          onload: (() => void) | null = null;
          result = "";
          readAsDataURL(file: File) {
            this.result = `data:${file.type};base64,${btoa("b")}`;
            pending.push({ finish: () => this.onload?.() });
          }
        },
      );
      const second = new File([PNG_BYTES], "b.png", { type: "image/png" });
      fireEvent.change(screen.getByLabelText("参照画像から作る"), { target: { files: [second] } });
      fireEvent.click(screen.getByRole("button", { name: /画像をもらう/ }));
      await waitFor(() => expect(bodies).toHaveLength(0));
      expect(pending).toHaveLength(1);
      await act(async () => {
        pending[0]?.finish();
        release();
        // 生成の成功と履歴の再読み込みが終わるまで、描画を挟まずに待つ。
        while (!historyReloaded) await new Promise((resolve) => setTimeout(resolve, 5));
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(bodies).toHaveLength(1);
      expect(screen.getByRole("img", { name: "参照画像: b.png" })).toBeInTheDocument();
      expect(screen.getByLabelText("参照画像への依頼")).toHaveValue("夕方の窓辺");
    });

    it("対応外の種類は選んだ時点で理由が出て、参照画像にならない", async () => {
      await startChat(() => Response.json({}));
      const file = new File(["x"], "a.gif", { type: "image/gif" });
      fireEvent.change(screen.getByLabelText("参照画像から作る"), { target: { files: [file] } });
      await screen.findByText("PNG・JPEG・WebP の画像を選んでください。");
      expect(screen.queryByRole("img", { name: /参照画像/ })).not.toBeInTheDocument();
    });

    it("外すと画像の依頼に参照画像が載らない", async () => {
      const bodies = await startChat(() =>
        Response.json({ messageId: "img1", imageUrl: "/api/media/img1" }),
      );
      await attach();
      fireEvent.click(screen.getByRole("button", { name: "参照画像を外す" }));
      fireEvent.click(screen.getByRole("button", { name: /画像をもらう/ }));
      await waitFor(() => expect(bodies).toHaveLength(1));
      expect(bodies[0]).not.toHaveProperty("referenceImage");
    });
  });

  // 開き直し: サーバが保存してから十分たった done は、経過（serverNow - savedAt）ぶん過ぎた扱いで
  // 予定の長い塊も待たずに出る。端末の時計は使わん（RIT-69・#195）。
  describe("保存済みの返事への再接続", () => {
    const savedPending = () =>
      writeChatSession("a", {
        version: 1,
        conversationId: "conversation-a",
        pending: {
          characterId: "a",
          conversationId: "conversation-a",
          requestId: "request-a",
          text: "最初の発言",
          baseTurn: 1,
          accepted: true,
        },
      });
    const attachWith = (doneTail: string) => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: RequestInfo | URL) => {
          const path = String(url);
          if (path.endsWith("/suggest")) return Response.json({ suggestions: [] });
          if (path.includes("/turn?")) {
            return Response.json({
              active: null,
              request: { requestId: "request-a", status: "succeeded", turn: 1, kind: "send" },
            });
          }
          if (path.includes("/events?")) {
            return new Response(
              chunk(0, "前一") + chunk(1, "前二") + chunk(2, "前三") + done(1, doneTail),
            );
          }
          return Response.json({
            turn: 2,
            history: [
              { id: "u0", turn: 1, role: "user", content: "最初の発言" },
              { id: "a0", turn: 1, role: "assistant", content: "前一前二前三" },
            ],
          });
        }),
      );
    };

    it("保存から 2 分たっていれば、10 秒おきの予定でも 1 秒以内に全部出る", async () => {
      savedPending();
      attachWith(',"sendAt":[0,10000,20000],"savedAt":1000000,"serverNow":1120000');
      render(
        <ChatView characterId="a" characterName="案内役" initialConversationId="conversation-a" />,
      );
      await waitFor(() => expect(screen.getByText("前三")).toBeInTheDocument(), { timeout: 1000 });
      expect(screen.getByText("前二")).toBeInTheDocument();
    });

    it("保存の直後に配られた done なら、予定どおり後の塊は待たされる", async () => {
      savedPending();
      attachWith(',"sendAt":[0,10000,20000],"savedAt":1000000,"serverNow":1000020');
      render(
        <ChatView characterId="a" characterName="案内役" initialConversationId="conversation-a" />,
      );
      await screen.findByText("前一");
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(screen.queryByText("前二")).not.toBeInTheDocument();
    });
  });
});

describe("ChatView 全画面の通話（RIT-213）", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("開いている間だけ通話の画面を重ね、トークに戻るで閉じ方を呼ぶ", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ turn: 1, history: [] })),
    );
    const onCallClose = vi.fn();
    const view = render(
      <ChatView characterId="a" characterName="霜月 鈴" onCallClose={onCallClose} />,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    view.rerender(
      <ChatView characterId="a" characterName="霜月 鈴" callOpen onCallClose={onCallClose} />,
    );
    const dialog = screen.getByRole("dialog", { name: "霜月 鈴と通話" });
    // jsdom は音声認識を持たないので、使えない時の画面になる。
    expect(dialog).toHaveTextContent("ここでは通話を使えません");
    fireEvent.click(within(dialog).getByRole("button", { name: "トークに戻る" }));
    expect(onCallClose).toHaveBeenCalledTimes(1);
  });
});

describe("始まり方を選ぶシートの配線（板 Start）", () => {
  afterEach(() => {
    cleanup();
    localStorage.clear();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const openingsBody = {
    openings: [{ scene: "夜勤明けの朝、駅前のベンチで", relation: "初めて会う人" }],
  };

  const stubChatFetch = (posts: string[]) =>
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        const path = String(url);
        if (init?.method === "POST" && path.includes("/openings")) {
          return new Response(JSON.stringify(openingsBody), { status: 200 });
        }
        if (init?.method === "POST") {
          posts.push(String(init.body));
          return new Response(
            'id: 1\nevent: done\ndata: {"conversationId":"conversation-new","turn":1,"generationId":null}\n\n',
          );
        }
        return Response.json({ turn: 1, history: [] });
      }),
    );

  it("新しい会話の鍵で開いた時: 始まり方を選ぶシートが出る", async () => {
    stubChatFetch([]);
    render(
      <ChatView characterId="a" characterName="ひなた" newConversationKey={crypto.randomUUID()} />,
    );
    await waitFor(() => screen.getByText("始まり方を選ぶ"));
  });

  it("場面を選んで話すと、場面を畳んだ文が初手として送られる", async () => {
    const posts: string[] = [];
    stubChatFetch(posts);
    render(
      <ChatView characterId="a" characterName="ひなた" newConversationKey={crypto.randomUUID()} />,
    );
    await waitFor(() => screen.getByText("夜勤明けの朝、駅前のベンチで"));
    fireEvent.click(screen.getByText("夜勤明けの朝、駅前のベンチで"));
    fireEvent.click(screen.getByText("話す"));
    await waitFor(() => expect(posts.length).toBeGreaterThan(0));
    expect(posts[0]).toContain("（夜勤明けの朝、駅前のベンチで。ふたりの関係は初めて会う人）");
    await waitFor(() => expect(screen.queryByText("始まり方を選ぶ")).toBeNull());
  });

  it("場面を選んで始めた初手は、場面と関係が POST の本体に乗る（板 TalkFirst のヘッダ用）", async () => {
    const posts: string[] = [];
    stubChatFetch(posts);
    render(
      <ChatView characterId="a" characterName="ひなた" newConversationKey={crypto.randomUUID()} />,
    );
    await waitFor(() => screen.getByText("夜勤明けの朝、駅前のベンチで"));
    fireEvent.click(screen.getByText("夜勤明けの朝、駅前のベンチで"));
    fireEvent.click(screen.getByText("話す"));
    await waitFor(() => expect(posts.length).toBeGreaterThan(0));
    const body = JSON.parse(posts[0]) as Record<string, unknown>;
    expect(body.openingScene).toBe("夜勤明けの朝、駅前のベンチで");
    expect(body.openingRelation).toBe("初めて会う人");
  });

  it("初手の返事が届かなかった時は「はじまりを書けませんでした。」を出す（板 TalkFirst）", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        void url;
        if (init?.method === "POST") {
          return new Response(
            'event: error\ndata: {"message":"返信を完了できませんでした。再試行してください。","terminal":false}\n\n',
          );
        }
        return Response.json({ turn: 1, history: [] });
      }),
    );
    render(<ChatView characterId="a" characterName="ひなた" />);
    fireEvent.change(screen.getByRole("textbox", { name: "メッセージ" }), {
      target: { value: "はじめまして" },
    });
    fireEvent.click(screen.getByRole("button", { name: "送信" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("はじまりを書けませんでした。");
    expect(alert).toHaveTextContent("先に話しかけても始められます。");
    expect(screen.getByRole("button", { name: "もう一度" })).toBeInTheDocument();
  });

  it("初手を書いている間は「はじまりを書いています」を出す（板 TalkFirst）", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        void url;
        if (init?.method === "POST") {
          return new Promise<Response>(() => {});
        }
        return Response.json({ turn: 1, history: [] });
      }),
    );
    render(<ChatView characterId="a" characterName="ひなた" />);
    fireEvent.change(screen.getByRole("textbox", { name: "メッセージ" }), {
      target: { value: "はじめまして" },
    });
    fireEvent.click(screen.getByRole("button", { name: "送信" }));

    await waitFor(() => screen.getByText("はじまりを書いています"));
    // 待っている間も「止める」は押せる（板 TalkFirst）。
    expect(screen.getByRole("button", { name: "返事を止める" })).toBeInTheDocument();
  });

  it("ふつうに話しかける: シートは閉じるが初手は送らない", async () => {
    const posts: string[] = [];
    stubChatFetch(posts);
    render(
      <ChatView characterId="a" characterName="ひなた" newConversationKey={crypto.randomUUID()} />,
    );
    await waitFor(() => screen.getByText("ふつうに話しかける"));
    fireEvent.click(screen.getByText("ふつうに話しかける"));
    fireEvent.click(screen.getByText("話す"));
    await waitFor(() => expect(screen.queryByText("始まり方を選ぶ")).toBeNull());
    expect(posts).toHaveLength(0);
  });

  it("初手が送れなかった時: シートは閉じず「始められなかった時」の文が出る（板 Start）", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        const path = String(url);
        if (init?.method === "POST" && path.includes("/openings")) {
          return new Response(JSON.stringify(openingsBody), { status: 200 });
        }
        if (init?.method === "POST") {
          // 受付前の接続失敗。送れなかった時（板 Start「話し始められなかった時」）へ。
          throw new TypeError("fetch failed");
        }
        return Response.json({ turn: 1, history: [] });
      }),
    );
    render(
      <ChatView characterId="a" characterName="ひなた" newConversationKey={crypto.randomUUID()} />,
    );
    await waitFor(() => screen.getByText("夜勤明けの朝、駅前のベンチで"));
    fireEvent.click(screen.getByText("夜勤明けの朝、駅前のベンチで"));
    fireEvent.click(screen.getByText("話す"));
    await waitFor(() => screen.getByText("会話を始められませんでした。入れた内容は残っています。"));
    expect(screen.queryByText("始まり方を選ぶ")).not.toBeNull();
  });

  it("始められなかった時: 直るともう一度で始められる（板 Start）", async () => {
    let fail = true;
    const posts: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        const path = String(url);
        if (init?.method === "POST" && path.includes("/openings")) {
          return new Response(JSON.stringify(openingsBody), { status: 200 });
        }
        if (init?.method === "POST") {
          if (fail) throw new TypeError("fetch failed");
          posts.push(String(init.body));
          return new Response(
            'id: 1\nevent: done\ndata: {"conversationId":"conversation-new","turn":1,"generationId":null}\n\n',
          );
        }
        return Response.json({ turn: 1, history: [] });
      }),
    );
    render(
      <ChatView characterId="a" characterName="ひなた" newConversationKey={crypto.randomUUID()} />,
    );
    await waitFor(() => screen.getByText("夜勤明けの朝、駅前のベンチで"));
    fireEvent.click(screen.getByText("夜勤明けの朝、駅前のベンチで"));
    fireEvent.click(screen.getByText("話す"));
    await waitFor(() => screen.getByText("会話を始められませんでした。入れた内容は残っています。"));
    // 板 Start「話し始められなかった時」のボタンは「もう一度」（シートの側。後ろのトークの枠と区別する）
    fail = false;
    const sheet = document.querySelector("dialog");
    expect(sheet).not.toBeNull();
    fireEvent.click(within(sheet as HTMLElement).getByText("もう一度"));
    await waitFor(() => expect(posts.length).toBeGreaterThan(0));
    await waitFor(() => expect(screen.queryByText("始まり方を選ぶ")).toBeNull());
  });

  it("鍵が使い済みの会話ではシートは出ない", async () => {
    const key = crypto.randomUUID();
    localStorage.setItem(`v2-new-chat:a:${key}`, "conversation-a");
    writeChatSession("a", { version: 1, conversationId: "conversation-a", pending: null });
    stubChatFetch([]);
    render(<ChatView characterId="a" characterName="ひなた" newConversationKey={key} />);
    await act(async () => Promise.resolve());
    expect(screen.queryByText("始まり方を選ぶ")).toBeNull();
  });

  it("鍵が無い時（保存済みの会話）もシートは出ない", async () => {
    writeChatSession("a", { version: 1, conversationId: "conversation-a", pending: null });
    stubChatFetch([]);
    render(
      <ChatView characterId="a" characterName="ひなた" initialConversationId="conversation-a" />,
    );
    await act(async () => Promise.resolve());
    expect(screen.queryByText("始まり方を選ぶ")).toBeNull();
  });
});

// 板 TalkFirst「はじめての会話」のヘッダ。開き口で始めた会話は、上のバーの下に
// 場面の行と 役割＋#関係 の行が出る。
describe("はじめての会話のヘッダ（板 TalkFirst）", () => {
  afterEach(() => {
    cleanup();
    localStorage.clear();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const stubHeaderFetch = (extra: Record<string, unknown>) =>
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          turn: 2,
          history: [
            { id: "m1", turn: 1, role: "user", content: "（朝・駅前のベンチで）" },
            { id: "m2", turn: 1, role: "assistant", content: "おはようございます" },
          ],
          ...extra,
        }),
      ),
    );

  it("開き口で始めた会話は場面と役割と#関係がヘッダに出る", async () => {
    stubHeaderFetch({
      openingScene: "朝・駅前のベンチ",
      openingRelation: "初対面",
      characterBio: "夜勤明けの看護師",
    });
    render(<ChatView characterId="a" characterName="ひなた" initialConversationId="conv-x" />);

    await waitFor(() => screen.getByText("朝・駅前のベンチ"));
    expect(screen.getByText("夜勤明けの看護師")).toBeInTheDocument();
    expect(screen.getByText("# 初対面")).toBeInTheDocument();
  });

  it("ふつうに始めた会話は場面の行が出ない", async () => {
    stubHeaderFetch({});
    render(<ChatView characterId="a" characterName="ひなた" initialConversationId="conv-x" />);
    await waitFor(() => screen.getByText("おはようございます"));
    expect(screen.queryByText("# 初対面")).toBeNull();
  });

  it("前に話した子との会話は「ゆうべのつづき」カードが出て役割行は出ない（板 TalkFirst）", async () => {
    stubHeaderFetch({
      openingScene: "土曜の昼・鈴の部屋",
      openingRelation: "知り合い",
      characterBio: "絵を描く学生",
      continuation: { conversationId: "conv-prev", preview: "起きてる？鍵、開けとくね" },
    });
    render(<ChatView characterId="a" characterName="すず" initialConversationId="conv-x" />);

    await waitFor(() => screen.getByText("ゆうべのつづき"));
    // 場面の行は開き口どおり出る
    expect(screen.getByText("土曜の昼・鈴の部屋")).toBeInTheDocument();
    // 前の会話の最後の文が見える
    expect(screen.getByText(/起きてる/)).toBeInTheDocument();
    // 役割行は出ない（板ではカードに置き換わる）
    expect(screen.queryByText("絵を描く学生")).toBeNull();
    expect(screen.queryByText("# 知り合い")).toBeNull();
    // カードは前の会話へのリンク
    const link = screen.getByRole("link", { name: /ゆうべのつづき/ });
    expect(link.getAttribute("href")).toContain("conv-prev");
  });
});
