// 資料（板 Documents / Documents-2）。一覧・入切・追加・削除と、
// 板にある読み込み中・空・失敗・長引き・止めたあとの状態を出せることを確かめる。
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DocumentsScreen } from "./documents-screen";

import type { AnyRootRoute } from "@tanstack/react-router";

const CHARACTER_ID = "char-1";
const NOW = Date.parse("2026-11-12T12:00:00+09:00");

const doc = (
  id: string,
  title: string,
  status: "active" | "disabled" = "active",
  createdAt = NOW - 10 * 86_400_000,
) => ({
  id,
  title,
  mime: "text/plain",
  byteSize: 128,
  status,
  createdAt,
});

const renderScreen = async (node: React.ReactNode) => {
  // jsdom は window.scrollTo を持たず、router の scroll restoration が未実装例外を投げる。
  // 画面遷移の確認が目的なので、ブラウザ側のスクロール実行だけは黙らせる。
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  const root = createRootRoute({ component: () => <Outlet /> });
  const children = [
    createRoute({
      getParentRoute: (): AnyRootRoute => root,
      path: "/chat/$id/documents",
      component: () => node,
    }),
    createRoute({
      getParentRoute: (): AnyRootRoute => root,
      path: "/chat/$id",
      component: () => <p>talk</p>,
    }),
  ];
  const router = createRouter({
    routeTree: root.addChildren(children),
    history: createMemoryHistory({ initialEntries: ["/chat/char-1/documents"] }),
  });
  const result = render(<RouterProvider router={router} />);
  await waitFor(() => expect(screen.getByRole("link", { name: "戻る" })).toBeInTheDocument());
  return result;
};

const renderDocuments = () =>
  renderScreen(
    <DocumentsScreen characterId={CHARACTER_ID} characterName="鈴" conversationId={null} />,
  );

type FetchHandler = (url: string, init: RequestInit | undefined) => Promise<Response> | Response;

const stubFetch = (handler: FetchHandler) => {
  const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
    Promise.resolve(handler(String(input), init)),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

const listResponse = (documents: unknown[]) => json({ documents });

const stubList = (documents: unknown[]) =>
  stubFetch((url, init) => {
    if (url.includes("/documents") && (!init?.method || init.method === "GET")) {
      return listResponse(documents);
    }
    return json({}, 500);
  });

const setChosenFile = (container: HTMLElement, file: File) => {
  const input = container.querySelector<HTMLInputElement>('input[type="file"]');
  expect(input).not.toBeNull();
  fireEvent.change(input as HTMLInputElement, { target: { files: [file] } });
};

const chooseFile = async (container: HTMLElement, file: File) => {
  setChosenFile(container, file);
  await waitFor(() =>
    expect(screen.getByRole("dialog", { name: "資料を足す" })).toBeInTheDocument(),
  );
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("DocumentsScreen（板 Documents）", () => {
  it("資料がある時: 導入・列名・題・日付・返事で使うの切替を出す", async () => {
    stubList([
      doc("doc-1", "締め切りの予定表", "active", Date.parse("2026-10-12T00:00:00+09:00")),
      doc("doc-2", "行きつけの喫茶店のこと", "disabled", NOW - 2 * 86_400_000),
    ]);
    await renderDocuments();

    expect(await screen.findByText(/に読ませておく資料です。/)).toBeInTheDocument();
    expect(screen.getByText(/返事の時、関係のある所を読んで答えます。/)).toBeInTheDocument();
    expect(screen.getByText("返事で使う")).toBeInTheDocument();
    expect(screen.getByText("締め切りの予定表")).toBeInTheDocument();
    expect(screen.getByText("10月12日")).toBeInTheDocument();
    expect(
      screen.getByRole("switch", { name: "「締め切りの予定表」を返事で使う" }),
    ).toHaveAttribute("aria-checked", "true");
    expect(
      screen.getByRole("switch", { name: "「行きつけの喫茶店のこと」を返事で使う" }),
    ).toHaveAttribute("aria-checked", "false");
    expect(screen.getByRole("button", { name: "資料を足す" })).toBeInTheDocument();
    expect(screen.getByText(/記憶と食い違う時は、資料のほうを使います。/)).toBeInTheDocument();
  });

  it("資料がたくさんある時（長い題）: 長い題も行の中に収める", async () => {
    const longTitle = "個展の搬入の段取りと、当日の流れの覚え書き".repeat(3);
    stubList(
      Array.from({ length: 9 }, (_, index) =>
        doc(`doc-${index}`, index === 3 ? longTitle : `資料 ${index}`),
      ),
    );
    const { container } = await renderDocuments();

    expect(await screen.findByText(longTitle)).toBeInTheDocument();
    expect(screen.getAllByRole("switch")).toHaveLength(9);
    expect(container.querySelectorAll(".v2-documents-row-title")).toHaveLength(9);
  });

  it("資料がまだない時: 空の題・案内・足すボタンを出す", async () => {
    stubList([]);
    await renderDocuments();

    expect(await screen.findByText("まだ、資料はありません")).toBeInTheDocument();
    expect(screen.getByText(/に読ませたい資料を足すと、/)).toBeInTheDocument();
    expect(screen.getByText("文書を置けます。")).toBeInTheDocument();
  });

  it("読み込んでいる時: 骨組みを出し、読み込めなかった時は「もう一度」で読み直す", async () => {
    let resolveList: ((response: Response) => void) | null = null;
    const first = new Promise<Response>((resolve) => {
      resolveList = resolve;
    });
    let calls = 0;
    stubFetch(() => {
      calls += 1;
      return calls === 1 ? first : listResponse([]);
    });
    await renderDocuments();
    expect(screen.getByRole("status", { name: "読み込んでいます" })).toBeInTheDocument();

    await act(async () => {
      resolveList?.(json({ message: "failed" }, 500));
      await first;
    });
    expect(await screen.findByText("資料を読み込めませんでした。")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "もう一度" }));
    expect(await screen.findByText("まだ、資料はありません")).toBeInTheDocument();
  });

  it("オフラインの時: オフラインの札を出し、つながったら読み直す", async () => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    let calls = 0;
    stubFetch(() => {
      calls += 1;
      if (calls === 1) throw new TypeError("fetch failed");
      return listResponse([]);
    });
    await renderDocuments();

    expect(await screen.findByText("オフラインです。")).toBeInTheDocument();
    expect(screen.getByText("つながったら、もう一度読み込めます。")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "もう一度" }));
    expect(await screen.findByText("まだ、資料はありません")).toBeInTheDocument();
  });

  it("切り替えると PATCH し、失敗時は元へ戻して「もう一度」を出す", async () => {
    let patchCalls = 0;
    const bodies: unknown[] = [];
    stubFetch((_url, init) => {
      if (!init?.method || init.method === "GET") return listResponse([doc("doc-1", "予定表")]);
      if (init.method === "PATCH") {
        patchCalls += 1;
        bodies.push(JSON.parse(String(init.body)));
        return json({ message: "failed" }, patchCalls === 1 ? 500 : 200);
      }
      return json({}, 500);
    });
    await renderDocuments();
    const switchButton = await screen.findByRole("switch", { name: "「予定表」を返事で使う" });

    fireEvent.click(switchButton);
    expect(switchButton).toHaveAttribute("aria-checked", "false");
    expect(
      await screen.findByText("保存できませんでした。前の設定のままです。"),
    ).toBeInTheDocument();
    expect(switchButton).toHaveAttribute("aria-checked", "true");

    fireEvent.click(screen.getByRole("button", { name: "もう一度" }));
    await waitFor(() => expect(patchCalls).toBe(2));
    expect(bodies).toEqual([{ status: "disabled" }, { status: "disabled" }]);
  });

  it("切り替えを連打して両方失敗した時: 直前の楽観値ではなく確定した状態へ戻す", async () => {
    const patchResolvers: Array<(response: Response) => void> = [];
    stubFetch((_url, init) => {
      if (!init?.method || init.method === "GET") return listResponse([doc("doc-1", "予定表")]);
      if (init.method === "PATCH") {
        return new Promise<Response>((resolve) => {
          patchResolvers.push(resolve);
        });
      }
      return json({}, 500);
    });
    await renderDocuments();
    const switchButton = await screen.findByRole("switch", { name: "「予定表」を返事で使う" });

    fireEvent.click(switchButton);
    expect(switchButton).toHaveAttribute("aria-checked", "false");
    fireEvent.click(switchButton);
    expect(switchButton).toHaveAttribute("aria-checked", "true");
    await waitFor(() => expect(patchResolvers).toHaveLength(1));
    patchResolvers[0](json({ message: "failed" }, 500));
    await waitFor(() => expect(patchResolvers).toHaveLength(2));
    patchResolvers[1](json({ message: "failed" }, 500));

    expect(
      await screen.findByText("保存できませんでした。前の設定のままです。"),
    ).toBeInTheDocument();
    await waitFor(() => expect(switchButton).toHaveAttribute("aria-checked", "true"));
  });

  it("資料の行を押した時: 詳細シートに題・足した日・削除の入口を出す", async () => {
    stubList([doc("doc-1", "締め切りの予定表", "active", Date.parse("2026-10-12T00:00:00+09:00"))]);
    await renderDocuments();

    fireEvent.click(await screen.findByRole("button", { name: "「締め切りの予定表」をひらく" }));
    expect(screen.getByRole("dialog", { name: "締め切りの予定表" })).toBeInTheDocument();
    expect(screen.getByText("10月12日に足しました。")).toBeInTheDocument();
    expect(screen.getByText("128 B")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "資料を削除" })).toBeInTheDocument();
  });

  it("削除の確かめ・消している間・削除したあとを通る", async () => {
    let deleteResolve: ((response: Response) => void) | null = null;
    stubFetch((_url, init) => {
      if (!init?.method || init.method === "GET") return listResponse([doc("doc-1", "予定表")]);
      if (init.method === "DELETE") {
        return new Promise<Response>((resolve) => {
          deleteResolve = resolve;
        });
      }
      return json({}, 500);
    });
    await renderDocuments();
    fireEvent.click(await screen.findByRole("button", { name: "「予定表」をひらく" }));
    fireEvent.click(screen.getByRole("button", { name: "資料を削除" }));

    expect(screen.getByRole("alertdialog")).toHaveTextContent("「予定表」を削除しますか？");
    expect(screen.getByRole("alertdialog")).toHaveTextContent("読み取った内容も消えます。");
    fireEvent.click(screen.getByRole("button", { name: "削除する" }));
    expect(screen.getByRole("button", { name: "削除しています" })).toBeDisabled();

    await act(async () => {
      deleteResolve?.(json({ deleted: true }));
    });
    expect(await screen.findByText("「予定表」を削除しました")).toBeInTheDocument();
    expect(screen.queryByText("予定表")).not.toBeInTheDocument();
  });

  it("削除できなかった時: 確かめの中に失敗を出し、「もう一度」で再送する", async () => {
    let deletes = 0;
    stubFetch((_url, init) => {
      if (!init?.method || init.method === "GET") return listResponse([doc("doc-1", "予定表")]);
      if (init.method === "DELETE") {
        deletes += 1;
        return deletes === 1 ? json({ message: "failed" }, 500) : json({ deleted: true });
      }
      return json({}, 500);
    });
    await renderDocuments();
    fireEvent.click(await screen.findByRole("button", { name: "「予定表」をひらく" }));
    fireEvent.click(screen.getByRole("button", { name: "資料を削除" }));
    fireEvent.click(screen.getByRole("button", { name: "削除する" }));

    expect(await screen.findByText("資料を削除できませんでした。")).toBeInTheDocument();
    expect(screen.getByText("資料は残っています。")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "もう一度" }));
    expect(await screen.findByText("「予定表」を削除しました")).toBeInTheDocument();
    expect(deletes).toBe(2);
  });

  it("資料が見つからなかった時: 404 を全面の札で受けて資料へ戻る", async () => {
    stubFetch((_url, init) => {
      if (!init?.method || init.method === "GET") return listResponse([doc("doc-1", "予定表")]);
      if (init.method === "PATCH") return json({ message: "missing" }, 404);
      return json({}, 500);
    });
    await renderDocuments();
    fireEvent.click(await screen.findByRole("switch", { name: "「予定表」を返事で使う" }));

    expect(await screen.findByText("この資料が見つかりませんでした。")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "資料へ戻る" })).toBeInTheDocument();
  });

  it("文書を選んだあと: 題の欄と案内を出し、足すと multipart で送る", async () => {
    const posts: RequestInit[] = [];
    stubFetch((_url, init) => {
      if (!init?.method || init.method === "GET") return listResponse([]);
      if (init.method === "POST") {
        posts.push(init);
        return json(
          { id: "new", title: "秋のスケッチ旅行", mime: "text/plain", byteSize: 3, chunkCount: 1 },
          201,
        );
      }
      return json({}, 500);
    });
    const { container } = await renderDocuments();
    fireEvent.click(await screen.findByRole("button", { name: "資料を足す" }));
    await chooseFile(container, new File(["abc"], "秋のスケッチ旅行.txt", { type: "text/plain" }));

    expect(screen.getByText("選んだ文書：秋のスケッチ旅行")).toBeInTheDocument();
    expect(screen.getByLabelText("題（なくてもかまいません）")).toHaveAttribute(
      "placeholder",
      "秋のスケッチ旅行",
    );
    expect(screen.getByText("題を入れない時は、文書の名前になります。")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "足す" }));

    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0].body).toBeInstanceOf(FormData);
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "資料を足す" })).toBeNull());
  });

  it("追加後の読み直しの途中で削除した時: 古い一覧で削除済みの資料を戻さない", async () => {
    let listCalls = 0;
    let resolveStaleList: ((response: Response) => void) | null = null;
    stubFetch((_url, init) => {
      if (!init?.method || init.method === "GET") {
        listCalls += 1;
        if (listCalls === 1) return listResponse([doc("doc-1", "予定表")]);
        if (listCalls === 2) {
          return new Promise<Response>((resolve) => {
            resolveStaleList = resolve;
          });
        }
        return listResponse([doc("new", "新しい資料")]);
      }
      if (init.method === "POST") {
        return json(
          { id: "new", title: "新しい資料", mime: "text/plain", byteSize: 3, chunkCount: 1 },
          201,
        );
      }
      if (init.method === "DELETE") return json({ deleted: true });
      return json({}, 500);
    });
    const { container } = await renderDocuments();
    expect(await screen.findByText("予定表")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "資料を足す" }));
    await chooseFile(container, new File(["abc"], "新しい資料.txt", { type: "text/plain" }));
    fireEvent.click(screen.getByRole("button", { name: "足す" }));
    await waitFor(() => expect(resolveStaleList).not.toBeNull());

    fireEvent.click(screen.getByRole("button", { name: "「予定表」をひらく" }));
    fireEvent.click(screen.getByRole("button", { name: "資料を削除" }));
    fireEvent.click(screen.getByRole("button", { name: "削除する" }));
    await waitFor(() => expect(screen.queryByText("予定表")).not.toBeInTheDocument());

    await act(async () => {
      resolveStaleList?.(listResponse([doc("doc-1", "予定表"), doc("new", "新しい資料")]));
    });

    expect(await screen.findByText("新しい資料")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText("予定表")).not.toBeInTheDocument());
    expect(listCalls).toBeGreaterThanOrEqual(3);
  });

  it("読み直しの保留中に切替が失敗した時: 確定後へ一覧を読み直す", async () => {
    let listCalls = 0;
    let resolveStaleList: ((response: Response) => void) | null = null;
    let resolvePatch: ((response: Response) => void) | null = null;
    stubFetch((_url, init) => {
      if (!init?.method || init.method === "GET") {
        listCalls += 1;
        if (listCalls === 1) return listResponse([doc("doc-1", "予定表")]);
        if (listCalls === 2) {
          return new Promise<Response>((resolve) => {
            resolveStaleList = resolve;
          });
        }
        return listResponse([doc("doc-1", "予定表"), doc("new", "新しい資料")]);
      }
      if (init.method === "POST") {
        return json(
          { id: "new", title: "新しい資料", mime: "text/plain", byteSize: 3, chunkCount: 1 },
          201,
        );
      }
      if (init.method === "PATCH") {
        return new Promise<Response>((resolve) => {
          resolvePatch = resolve;
        });
      }
      return json({}, 500);
    });
    const { container } = await renderDocuments();
    const switchButton = await screen.findByRole("switch", { name: "「予定表」を返事で使う" });

    fireEvent.click(screen.getByRole("button", { name: "資料を足す" }));
    await chooseFile(container, new File(["abc"], "新しい資料.txt", { type: "text/plain" }));
    fireEvent.click(screen.getByRole("button", { name: "足す" }));
    await waitFor(() => expect(resolveStaleList).not.toBeNull());

    fireEvent.click(switchButton);
    await waitFor(() => expect(resolvePatch).not.toBeNull());
    await act(async () => {
      resolveStaleList?.(listResponse([doc("doc-1", "予定表")]));
    });
    expect(listCalls).toBe(2);

    await act(async () => {
      resolvePatch?.(json({ message: "failed" }, 500));
    });

    await waitFor(() => expect(listCalls).toBeGreaterThanOrEqual(3));
    expect(await screen.findByText("新しい資料")).toBeInTheDocument();
  });

  it("足せなかった時: シートの中に失敗を残し、「もう一度」で再送する", async () => {
    let posts = 0;
    stubFetch((_url, init) => {
      if (!init?.method || init.method === "GET") return listResponse([]);
      if (init.method === "POST") {
        posts += 1;
        return json({ message: "failed" }, 503);
      }
      return json({}, 500);
    });
    const { container } = await renderDocuments();
    fireEvent.click(await screen.findByRole("button", { name: "資料を足す" }));
    await chooseFile(container, new File(["abc"], "旅行.txt", { type: "text/plain" }));
    fireEvent.click(screen.getByRole("button", { name: "足す" }));

    expect(await screen.findByText("資料を足せませんでした。")).toBeInTheDocument();
    expect(screen.getByText("入れた内容は残っています。")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "もう一度" }));
    await waitFor(() => expect(posts).toBe(2));
  });

  it("足せなかった時（大きすぎる・読めない形・中身が空）: それぞれの札と「選び直す」を出す", async () => {
    stubList([]);
    const { container } = await renderDocuments();
    fireEvent.click(await screen.findByRole("button", { name: "資料を足す" }));

    setChosenFile(
      container,
      new File([new Uint8Array(5 * 1024 * 1024 + 1)], "big.txt", { type: "text/plain" }),
    );
    expect(screen.getByText("足せませんでした。")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "選び直す" })).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "資料を足す" })).toBeNull();

    setChosenFile(container, new File(["abc"], "image.png", { type: "image/png" }));
    expect(screen.getByText("この形は読めませんでした。")).toBeInTheDocument();
    expect(screen.getAllByText("ほかの文書を選んでください。").length).toBeGreaterThan(0);

    setChosenFile(container, new File([], "empty.txt", { type: "text/plain" }));
    expect(screen.getByText("中身が空の文書でした。")).toBeInTheDocument();
  });

  it("足せなかった時（文字を読めない）: サーバの 422 を板の文で出す", async () => {
    stubFetch((_url, init) => {
      if (!init?.method || init.method === "GET") return listResponse([]);
      if (init.method === "POST") {
        return json(
          { message: "PDF から文字を抜けませんでした。鍵つき・画像だけの PDF は読めません。" },
          422,
        );
      }
      return json({}, 500);
    });
    const { container } = await renderDocuments();
    fireEvent.click(await screen.findByRole("button", { name: "資料を足す" }));
    await chooseFile(container, new File(["%PDF"], "locked.pdf", { type: "application/pdf" }));
    fireEvent.click(screen.getByRole("button", { name: "足す" }));

    expect(await screen.findByText("読めない文書でした。")).toBeInTheDocument();
    expect(screen.getByText("画像だけの文書は読めません。")).toBeInTheDocument();
  });

  it("読み込みに時間がかかっている資料: 題・止める・待てる案内を出す", async () => {
    stubFetch((_url, init) => {
      if (!init?.method || init.method === "GET") return listResponse([doc("doc-1", "予定表")]);
      if (init.method === "POST") return new Promise<Response>(() => {});
      return json({}, 500);
    });
    const { container } = await renderDocuments();
    fireEvent.click(await screen.findByRole("button", { name: "資料を足す" }));
    await chooseFile(container, new File(["abc"], "先月の日記.txt", { type: "text/plain" }));
    vi.useFakeTimers();
    fireEvent.click(screen.getByRole("button", { name: "足す" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6_100);
    });

    expect(screen.getByText("先月の日記")).toBeInTheDocument();
    expect(screen.getByText("まだ読み込んでいます")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "「先月の日記」を読み込むのを止める" }),
    ).toBeInTheDocument();
    expect(screen.getByText("このまま待てます。")).toBeInTheDocument();
  });

  it("読み込むのを止めた資料: 止めた札と「もう一度」を出す", async () => {
    stubFetch((_url, init) => {
      if (!init?.method || init.method === "GET") return listResponse([doc("doc-1", "予定表")]);
      if (init.method === "POST") {
        return new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => {
            reject(new DOMException("Aborted", "AbortError"));
          });
        });
      }
      return json({}, 500);
    });
    const { container } = await renderDocuments();
    fireEvent.click(await screen.findByRole("button", { name: "資料を足す" }));
    await chooseFile(container, new File(["abc"], "先月の日記.txt", { type: "text/plain" }));
    vi.useFakeTimers();
    fireEvent.click(screen.getByRole("button", { name: "足す" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6_100);
    });
    fireEvent.click(screen.getByRole("button", { name: "「先月の日記」を読み込むのを止める" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(screen.getByText("「先月の日記」は止めました")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "もう一度" })).toBeInTheDocument();
  });

  it("読み込めなかった資料がある時: 行の失敗と「選び直す」を出す", async () => {
    let failPost: (() => void) | null = null;
    stubFetch((_url, init) => {
      if (!init?.method || init.method === "GET") return listResponse([doc("doc-1", "予定表")]);
      if (init.method === "POST") {
        return new Promise<Response>((resolve) => {
          failPost = () => resolve(json({ message: "failed" }, 503));
        });
      }
      return json({}, 500);
    });
    const { container } = await renderDocuments();
    fireEvent.click(await screen.findByRole("button", { name: "資料を足す" }));
    await chooseFile(container, new File(["abc"], "先月の日記.txt", { type: "text/plain" }));
    fireEvent.click(screen.getByRole("button", { name: "足す" }));
    fireEvent.click(screen.getByRole("button", { name: "資料を足すのをやめる" }));
    await act(async () => {
      failPost?.();
    });

    expect(await screen.findByText("読み込めませんでした")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "選び直す" })).toBeInTheDocument();
  });
});
