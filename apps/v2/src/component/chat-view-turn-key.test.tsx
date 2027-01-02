import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ChatView } from "./chat-view";

const IMAGE_ROW = {
  id: "m-image",
  turn: 1,
  role: "assistant",
  content: "",
  imageUrl: "/api/media/m-image",
  mediaKind: "image",
};
const USER_ROW = { id: "m-user", turn: 2, role: "user", content: "二番目の発言" };
const REPLY_ROW = { id: "m-reply", turn: 2, role: "assistant", content: "その返事" };
const LAST_USER_ROW = { id: "m-last", turn: 3, role: "user", content: "三番目の発言" };

const FULL = [IMAGE_ROW, USER_ROW, REPLY_ROW, LAST_USER_ROW];
const WITHOUT_IMAGE = [USER_ROW, REPLY_ROW, LAST_USER_ROW];

const GALLERY_ENTRY = {
  messageId: "m-image",
  imageUrl: "/api/media/m-image",
  generationId: "g1",
  groupId: null,
  panelIndex: null,
  mediaKind: "image",
  turn: 1,
  createdAt: 100,
};

// 並びの位置がずれる操作（画像の削除）を、実際の画面操作どおりに通す。
type BackendState = { removed: boolean; switched: boolean; replied: boolean; truncated: unknown[] };
const newState = (): BackendState => ({
  removed: false,
  switched: false,
  replied: false,
  truncated: [],
});

const SWITCHED_REPLY_ROW = { ...REPLY_ROW, id: "m-reply-b", content: "別の枝の返事" };
const NEW_ROWS = [
  { id: "m-new-user", turn: 4, role: "user", content: "届いた質問" },
  { id: "m-new-reply", turn: 4, role: "assistant", content: "届いた返事" },
];

const historyOf = (state: BackendState) => {
  const base = state.removed ? WITHOUT_IMAGE : FULL;
  const rows = state.switched
    ? base.map((row) => (row === REPLY_ROW ? SWITCHED_REPLY_ROW : row))
    : base;
  return state.replied ? [...rows, ...NEW_ROWS] : rows;
};

const imagesResponse = (state: BackendState, init?: RequestInit) => {
  if (init?.method === "DELETE") {
    state.removed = true;
    return Response.json({ deleted: true });
  }
  return Response.json({ images: state.removed ? [] : [GALLERY_ENTRY] });
};

const siblingsOf = (state: BackendState, url: string) =>
  url.includes("role=assistant")
    ? [
        { id: "m-reply", branchNo: 1, active: !state.switched, content: "その返事" },
        { id: "m-reply-b", branchNo: 2, active: state.switched, content: "別の枝の返事" },
        { id: "m-reply-c", branchNo: 3, active: false, content: "三つ目の枝の返事" },
      ]
    : [{ id: "s", branchNo: 1, active: true, content: "二番目の発言" }];

const branchResponse = (state: BackendState, url: string, init?: RequestInit) => {
  if (init?.method !== "POST") return Response.json({ siblings: siblingsOf(state, url) });
  const body = JSON.parse(String(init.body)) as { action: string };
  if (body.action === "activate") state.switched = true;
  else state.truncated.push(body);
  return Response.json({ ok: true });
};

const sendResponse = (state: BackendState) => {
  state.replied = true;
  return new Response(
    'id: 1\nevent: done\ndata: {"conversationId":"conv","turn":4,"generationId":null}\n\n',
  );
};

const respond = (state: BackendState, url: string, init?: RequestInit): Response => {
  if (url.includes("/images")) return imagesResponse(state, init);
  if (url.includes("/branch")) return branchResponse(state, url, init);
  // 候補の自動取得は送りとは別口。返事を足さない。
  if (url.endsWith("/suggest")) return Response.json({ suggestions: [] });
  if (url.includes("/history")) {
    return Response.json({ turn: state.replied ? 5 : 4, history: historyOf(state) });
  }
  return init?.method === "POST" ? sendResponse(state) : Response.json({});
};

const stubBackend = (state: BackendState) =>
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      respond(state, String(input), init),
    ),
  );

const openUserActions = async () => {
  await screen.findAllByText("二番目の発言");
  const row = document.querySelector('[data-message-id="m-user"]')?.closest(".v2-turn-row");
  fireEvent.click(within(row as HTMLElement).getByRole("button", { name: /自分の発言の操作/ }));
};

const closeUserActions = () =>
  fireEvent.click(
    within(screen.getByRole("dialog", { name: "この発言" })).getByRole("button", {
      name: "閉じる",
    }),
  );

const openRewrite = async () => {
  await openUserActions();
  fireEvent.click(await screen.findByRole("button", { name: "書き直す" }));
  return screen.findByRole("textbox", { name: "メッセージの書き直し" });
};

const turnRowOf = (element: HTMLElement) => element.closest<HTMLElement>(".v2-turn-row");

const removeFirstImage = async () => {
  closeUserActions();
  fireEvent.click(screen.getByRole("button", { name: "メニュー" }));
  fireEvent.click(screen.getByRole("button", { name: "画像履歴" }));
  fireEvent.click(await screen.findByRole("button", { name: "削除" }));
  fireEvent.click(await screen.findByRole("button", { name: "削除する" }));
  await waitFor(() => {
    expect(document.querySelector('[data-message-id="m-image"]')).toBeNull();
  });
  fireEvent.click(
    within(screen.getByRole("dialog", { name: "メニュー" })).getByRole("button", {
      name: "メニューを閉じる",
    }),
  );
  await openUserActions();
};

describe("ChatView の会話メニュー", () => {
  afterEach(() => {
    cleanup();
    localStorage.clear();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const openRestartConfirm = async (restart: () => Promise<void>) => {
    stubBackend(newState());
    render(
      <ChatView
        characterId="a"
        characterName="案内役"
        initialConversationId="conv"
        onRestart={restart}
      />,
    );
    await screen.findAllByText("二番目の発言");
    fireEvent.click(screen.getByRole("button", { name: "メニュー" }));
    fireEvent.click(
      within(screen.getByRole("dialog", { name: "メニュー" })).getByRole("button", {
        name: "はじめから話す",
      }),
    );
    return screen.getByRole("alertdialog", { name: "はじめから話します。よろしいですか？" });
  };

  it("「はじめから話す」を押した時: 確かめてから移る。やめるでは移らない", async () => {
    const restart = vi.fn(async () => {});
    const confirm = await openRestartConfirm(restart);
    expect(within(confirm).getByText("今までの会話は履歴に残ります。")).toBeInTheDocument();
    fireEvent.click(within(confirm).getByRole("button", { name: "やめる" }));
    expect(restart).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "メニュー" }));
    fireEvent.click(screen.getByRole("button", { name: "はじめから話す" }));
    fireEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "はじめから話す" }),
    );
    await waitFor(() => expect(restart).toHaveBeenCalledTimes(1));
  });

  it("はじめから話せなかった時: 今の会話を残して、もう一度できる", async () => {
    let fail = true;
    const restart = vi.fn(async () => {
      if (fail) throw new Error("offline");
    });
    const confirm = await openRestartConfirm(restart);
    fireEvent.click(within(confirm).getByRole("button", { name: "はじめから話す" }));
    expect(await screen.findByText("はじめから話せませんでした。")).toBeInTheDocument();
    expect(screen.getByText("いまの会話は残っています。")).toBeInTheDocument();
    expect(screen.getAllByText("二番目の発言").length).toBeGreaterThan(0);
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "もう一度" }));
    await waitFor(() => expect(screen.queryByText("はじめから話せませんでした。")).toBeNull());
    expect(restart).toHaveBeenCalledTimes(2);
  });
});

describe("ChatView の発言の識別子", () => {
  afterEach(() => {
    cleanup();
    localStorage.clear();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("前の画像を消して並びが詰まっても、開いた書き直しは同じ発言に付いたまま", async () => {
    const state = newState();
    stubBackend(state);
    render(<ChatView characterId="a" characterName="案内役" initialConversationId="conv" />);
    const editor = await openRewrite();
    fireEvent.change(editor, { target: { value: "書きかけの下書き" } });
    expect(turnRowOf(editor)).toHaveTextContent("二番目の発言");

    await removeFirstImage();

    const after = screen.getByRole("textbox", { name: "メッセージの書き直し" });
    expect(after).toHaveValue("書きかけの下書き");
    const row = turnRowOf(after);
    expect(row).toHaveTextContent("二番目の発言");
    expect(row).not.toHaveTextContent("その返事");
    expect(
      within(row as HTMLElement).getByRole("button", { name: "書き直す" }),
    ).toBeInTheDocument();
  });

  it("詰まった後の「ここから戻る」は、開いた発言のターンから先だけを切り捨てる", async () => {
    const state = newState();
    stubBackend(state);
    render(<ChatView characterId="a" characterName="案内役" initialConversationId="conv" />);
    await openRewrite();

    await removeFirstImage();

    const row = turnRowOf(screen.getByRole("textbox", { name: "メッセージの書き直し" }));
    expect(row).toHaveTextContent("二番目の発言");
    fireEvent.click(within(row as HTMLElement).getByRole("button", { name: "ここから戻る" }));
    await waitFor(() => {
      expect(state.truncated).toEqual([
        { conversationId: "conv", action: "truncate", fromTurn: 2 },
      ]);
    });
  });

  // 位置がずれない操作でも、操作欄が同じ発言に付いたままである事を確かめる（失敗側の再現は
  // 画像削除のケースが担う）。

  it("枝を切り替えても、開いた書き直しは同じ発言に付いたまま", async () => {
    const state = newState();
    stubBackend(state);
    render(<ChatView characterId="a" characterName="案内役" initialConversationId="conv" />);
    const editor = await openRewrite();
    fireEvent.change(editor, { target: { value: "書きかけの下書き" } });

    closeUserActions();
    fireEvent.click(await screen.findByRole("button", { name: "次の枝" }));
    await screen.findByText("別の枝の返事");
    await openUserActions();

    const after = screen.getByRole("textbox", { name: "メッセージの書き直し" });
    expect(after).toHaveValue("書きかけの下書き");
    expect(turnRowOf(after)).toHaveTextContent("二番目の発言");
  });

  it("新しい返信が届いて仮の発言が保存済みに置き換わっても、開いた書き直しは動かない", async () => {
    const state = newState();
    stubBackend(state);
    render(<ChatView characterId="a" characterName="案内役" initialConversationId="conv" />);
    const editor = await openRewrite();
    fireEvent.change(editor, { target: { value: "書きかけの下書き" } });
    closeUserActions();

    fireEvent.change(screen.getByRole("textbox", { name: "メッセージ" }), {
      target: { value: "届いた質問" },
    });
    fireEvent.click(screen.getByRole("button", { name: "送信" }));
    await screen.findByText("届いた返事");
    await openUserActions();

    const after = screen.getByRole("textbox", { name: "メッセージの書き直し" });
    expect(after).toHaveValue("書きかけの下書き");
    expect(turnRowOf(after)).toHaveTextContent("二番目の発言");
  });

  it("枝を切り替えた発言自身の枝操作欄は、切り替え後も開いたまま次の枝を押せる", async () => {
    const state = newState();
    stubBackend(state);
    render(<ChatView characterId="a" characterName="案内役" initialConversationId="conv" />);
    fireEvent.click(await screen.findByRole("button", { name: "次の枝" }));
    await screen.findByText("別の枝の返事");

    expect(screen.getByRole("button", { name: "次の枝" })).toBeInTheDocument();
    expect(screen.getByText("2/3")).toBeInTheDocument();
  });

  it("枝を切り替えると伏線一覧を読み直す", async () => {
    const state = newState();
    let foreshadowLoads = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes("/foreshadows")) {
          foreshadowLoads += 1;
          return Response.json({
            foreshadows: [
              {
                id: "fs-1",
                hint: "匂わせ",
                condition: "条件",
                reveal: null,
                ord: 0,
                unlockedTurn: null,
                unlockedBy: null,
              },
            ],
          });
        }
        return respond(state, url, init);
      }),
    );
    render(<ChatView characterId="a" characterName="案内役" initialConversationId="conv" />);
    fireEvent.click(screen.getByRole("button", { name: /ひらく/ }));
    await screen.findByText("未解放");
    expect(foreshadowLoads).toBe(1);

    fireEvent.click(await screen.findByRole("button", { name: "次の枝" }));
    await screen.findByText("別の枝の返事");

    await waitFor(() => expect(foreshadowLoads).toBe(2));
  });
});
