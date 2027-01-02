// 履歴（板 History の 19 状態）。状態ごとに出る文と操作を確かめる。
import { readFileSync } from "node:fs";
import path from "node:path";

import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { dismissToast } from "../lib/toast";
import type { HistoryItem } from "../server/api-history";
import { boardTexts, expectBoardCopy } from "../test/board";

import { HistoryScreen } from "./history-screen";
import { ToastHost } from "./toast";

import type { AnyRootRoute } from "@tanstack/react-router";

// 2026-12-23 12:00 JST
const NOW = Date.UTC(2026, 11, 23, 3);
const at = (day: number, hour: number, minute: number) => Date.UTC(2026, 11, day, hour - 9, minute);

const face = (id: string, name: string) => ({ id, name, avatar: null });

const item = (over: Partial<HistoryItem> = {}): HistoryItem => ({
  kind: "chat",
  id: "cafe",
  characterId: "sakura",
  faces: [face("sakura", "さくら")],
  names: "さくら",
  title: "閉店まぎわのカフェで",
  storedTitle: "閉店まぎわのカフェで",
  updatedAt: at(22, 20, 15),
  lastMessage: "また、あのカフェで",
  ...over,
});

const room = item({
  kind: "group",
  id: "room",
  characterId: null,
  faces: [face("hinata", "ひなた"), face("sakura", "さくら")],
  names: "ひなた・さくら",
  title: "夜勤明けの朝ごはん",
  storedTitle: "夜勤明けの朝ごはん",
  updatedAt: at(18, 7, 10),
  lastMessage: "パン、焼けましたよ",
});

type Reply = { status?: number; body?: unknown } | "pending";
type Call = { url: string; method: string; body: string | null };

let calls: Call[] = [];
let list: Reply = { body: { items: [item(), room] } };
let search: Reply = { body: { hits: [] } };
let write: Reply = { body: {} };

const respond = (reply: Reply) =>
  reply === "pending"
    ? new Promise<Response>(() => undefined)
    : Promise.resolve(Response.json(reply.body ?? {}, { status: reply.status ?? 200 }));

beforeEach(() => {
  calls = [];
  list = { body: { items: [item(), room] } };
  search = { body: { hits: [] } };
  write = { body: {} };
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      calls.push({ url, method, body: typeof init?.body === "string" ? init.body : null });
      if (method !== "GET") return respond(write);
      return respond(url.startsWith("/api/history?q=") ? search : list);
    }),
  );
});

afterEach(() => {
  cleanup();
  dismissToast();
  vi.unstubAllGlobals();
});

const mount = () => {
  const root = createRootRoute({
    component: () => (
      <>
        <Outlet />
        <ToastHost />
      </>
    ),
  });
  const page = (path: string, component: () => React.ReactNode) =>
    createRoute({ getParentRoute: (): AnyRootRoute => root, path, component });
  const router = createRouter({
    routeTree: root.addChildren([
      page("/history", () => <HistoryScreen now={NOW} />),
      page("/chat/$id", () => <p>chat</p>),
      page("/groups/$id", () => <p>group</p>),
      page("/catalog", () => <p>catalog</p>),
    ]),
    history: createMemoryHistory({ initialEntries: ["/history"] }),
  });
  render(<RouterProvider router={router} />);
  return router;
};

const rowMenu = () =>
  screen.findByRole("button", {
    name: "さくら「閉店まぎわのカフェで」の操作（名前を変える・削除）",
  });
const openRename = async () => {
  fireEvent.click(await rowMenu());
  fireEvent.click(screen.getByRole("button", { name: "会話の名前を変える" }));
  return screen.getByRole("textbox", { name: "会話の名前" });
};
const searchBox = () => screen.findByRole("textbox", { name: "会話を探す" });
const type = async (value: string) => fireEvent.change(await searchBox(), { target: { value } });
const listCalls = () => calls.filter((call) => call.url === "/api/history").length;
// 一覧の行は見本なので外し、その状態で増える文だけを板と比べる
const expectAddedCopy = (label: string, sample: RegExp[] = []) =>
  expectBoardCopy("History", label, [...boardTexts("History", "ふだん"), ...sample]);

describe("履歴", () => {
  it("ふだん: 日付の束と会話・グループの行を出し、つづきへ行ける", async () => {
    mount();
    expect(await screen.findByRole("heading", { name: "きのう" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "金曜" })).toBeInTheDocument();
    const link = screen.getByRole("link", {
      name: "さくら「閉店まぎわのカフェで」のつづきを話す",
    });
    expect(link).toHaveAttribute("href", "/chat/sakura?conversationId=cafe");
    expect(link).toHaveTextContent("20:15");
    expect(link).toHaveTextContent("「また、あのカフェで」");
    const group = screen.getByRole("link", {
      name: "ひなた・さくら「夜勤明けの朝ごはん」のつづきを話す",
    });
    expect(group).toHaveAttribute("href", "/groups/room");
    expect(group).toHaveTextContent("グループ");
    expect(screen.getByPlaceholderText("名前や会話の中身で探す")).toBeInTheDocument();
  });

  it("行の「…」を押した時: 名前を変えると削除を出す", async () => {
    mount();
    fireEvent.click(await rowMenu());
    const sheet = screen.getByRole("dialog", { name: "さくら ・ 閉店まぎわのカフェで" });
    expectAddedCopy("行の「…」を押した時");
    expect(within(sheet).getByRole("button", { name: "会話の名前を変える" })).toBeInTheDocument();
    expect(within(sheet).getByRole("button", { name: "会話を削除" })).toBeInTheDocument();
    fireEvent.click(within(sheet).getByRole("button", { name: "操作を閉じる" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("グループの行の「…」を押した時: 削除だけを出し、グループを消せる", async () => {
    mount();
    fireEvent.click(
      await screen.findByRole("button", { name: "グループ「夜勤明けの朝ごはん」の操作（削除）" }),
    );
    const sheet = screen.getByRole("dialog", { name: "夜勤明けの朝ごはん" });
    expect(within(sheet).queryByRole("button", { name: "会話の名前を変える" })).toBeNull();
    fireEvent.click(within(sheet).getByRole("button", { name: "会話を削除" }));
    fireEvent.click(screen.getByRole("button", { name: "削除する" }));
    await waitFor(() => expect(listCalls()).toBe(2));
    expect(calls).toContainEqual({ url: "/api/groups/room", method: "DELETE", body: null });
  });

  it("会話の名前を変える: 今の名前と案内を出す", async () => {
    mount();
    expect(await openRename()).toHaveValue("閉店まぎわのカフェで");
    expect(screen.getByText("空にして保存すると「無題の会話」になります。")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "名前を変えるのをやめる" })).toBeInTheDocument();
    expectAddedCopy("会話の名前を変える");
  });

  it("名付けていない会話: 自動の名前を出し、そのまま保存しても名前を固定しない", async () => {
    list = { body: { items: [item({ title: "さくら 12月1日", storedTitle: "" })] } };
    mount();
    fireEvent.click(
      await screen.findByRole("button", {
        name: "さくら「さくら 12月1日」の操作（名前を変える・削除）",
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "会話の名前を変える" }));
    expect(screen.getByRole("textbox", { name: "会話の名前" })).toHaveValue("さくら 12月1日");
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(calls.filter((call) => call.method === "PATCH")).toEqual([]);
  });

  it("名前を保存している間: 押せない「保存しています」になる", async () => {
    write = "pending";
    mount();
    fireEvent.change(await openRename(), { target: { value: "雨の夜のカフェで" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(screen.getByRole("button", { name: "保存しています" })).toBeDisabled();
    expectAddedCopy("名前を保存している間");
  });

  it("名前を保存できなかった時: 入れた内容を残して、もう一度送れる", async () => {
    write = { status: 500 };
    mount();
    const input = await openRename();
    fireEvent.change(input, { target: { value: "雨の夜のカフェで" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(await screen.findByText("名前を保存できませんでした。")).toBeInTheDocument();
    expect(screen.getByText("入れた内容は残っています。")).toBeInTheDocument();
    // 欄の下の案内は、失敗の札に席を譲る
    expect(
      screen.queryByText("空にして保存すると「無題の会話」になります。"),
    ).not.toBeInTheDocument();
    expect(input).toHaveValue("雨の夜のカフェで");
    expectAddedCopy("名前を保存できなかった時");
    write = { body: {} };
    fireEvent.click(screen.getByRole("button", { name: "もう一度" }));
    expect(await screen.findByText("会話の名前を変えました")).toBeInTheDocument();
  });

  it("名前を変えたあと: 一覧を取り直し、元に戻すでも取り直す", async () => {
    mount();
    fireEvent.change(await openRename(), { target: { value: "雨の夜のカフェで" } });
    list = {
      body: { items: [item({ title: "雨の夜のカフェで", storedTitle: "雨の夜のカフェで" })] },
    };
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(await screen.findByText("会話の名前を変えました")).toBeInTheDocument();
    expect(await screen.findByText("雨の夜のカフェで")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expectAddedCopy("名前を変えたあと", [/雨の夜のカフェで/]);
    list = { body: { items: [item()] } };
    fireEvent.click(screen.getByRole("button", { name: "元に戻す" }));
    expect(await screen.findByText("閉店まぎわのカフェで")).toBeInTheDocument();
    expect(calls.filter((call) => call.method === "PATCH").at(-1)?.body).toBe(
      JSON.stringify({ title: "閉店まぎわのカフェで" }),
    );
  });

  it("会話を削除する前の確かめ: 名前を出し、削除したら一覧を取り直す", async () => {
    mount();
    fireEvent.click(await rowMenu());
    fireEvent.click(screen.getByRole("button", { name: "会話を削除" }));
    const sheet = screen.getByRole("alertdialog", { name: "この会話を削除しますか？" });
    expect(sheet).toHaveTextContent("「閉店まぎわのカフェで」のやり取りと、");
    expect(sheet).toHaveTextContent("この会話の記憶・アルバムが消えます。");
    expect(sheet).toHaveTextContent("元に戻せません。");
    fireEvent.click(within(sheet).getByRole("button", { name: "削除する" }));
    await waitFor(() => expect(listCalls()).toBe(2));
    expect(calls).toContainEqual({
      url: "/api/chat/sakura/conversation?conversationId=cafe",
      method: "DELETE",
      body: null,
    });
  });

  it("会話を消した後の取り直しが失敗した時: 消えた行は一覧へ戻さない", async () => {
    mount();
    expect(
      await screen.findByRole("link", { name: "さくら「閉店まぎわのカフェで」のつづきを話す" }),
    ).toBeInTheDocument();
    list = { status: 500 };
    fireEvent.click(await rowMenu());
    fireEvent.click(screen.getByRole("button", { name: "会話を削除" }));
    fireEvent.click(screen.getByRole("button", { name: "削除する" }));
    await waitFor(() => expect(listCalls()).toBe(2));
    expect(
      screen.queryByRole("link", { name: "さくら「閉店まぎわのカフェで」のつづきを話す" }),
    ).toBeNull();
    expect(
      screen.getByRole("link", { name: "ひなた・さくら「夜勤明けの朝ごはん」のつづきを話す" }),
    ).toBeInTheDocument();
  });

  it("右上の「…」を押した時: 履歴をすべて削除を出す", async () => {
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "もっと（履歴をすべて削除）" }));
    const sheet = screen.getByRole("dialog", { name: "履歴" });
    expect(within(sheet).getByRole("button", { name: "履歴をすべて削除" })).toBeInTheDocument();
  });

  it("すべて削除する前の確かめ: まとめて消して一覧を取り直す", async () => {
    write = { body: { deleted: 1, failed: [], pending: 0 } };
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "もっと（履歴をすべて削除）" }));
    fireEvent.click(screen.getByRole("button", { name: "履歴をすべて削除" }));
    const sheet = screen.getByRole("alertdialog", { name: "履歴をすべて削除しますか？" });
    expect(sheet).toHaveTextContent("会話ごとの記憶・アルバムがすべて消えます。");
    fireEvent.click(within(sheet).getByRole("button", { name: "すべて削除する" }));
    await waitFor(() => expect(listCalls()).toBe(2));
    expect(calls.some((c) => c.url === "/api/conversations" && c.method === "DELETE")).toBe(true);
  });

  it("すべて削除しても、グループの会話は一覧に残る", async () => {
    write = { body: { deleted: 1, failed: [], pending: 0 } };
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "もっと（履歴をすべて削除）" }));
    fireEvent.click(screen.getByRole("button", { name: "履歴をすべて削除" }));
    // 取り直しが落ちても、手元で外すのは 1 対 1 だけ
    list = { status: 500, body: {} };
    fireEvent.click(screen.getByRole("button", { name: "すべて削除する" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("link", { name: "さくら「閉店まぎわのカフェで」のつづきを話す" }),
      ).toBeNull(),
    );
    expect(
      screen.getByRole("link", { name: "ひなた・さくら「夜勤明けの朝ごはん」のつづきを話す" }),
    ).toBeInTheDocument();
  });

  it("グループだけの時は、消す物の無い「履歴をすべて削除」を出さない", async () => {
    list = { body: { items: [room] } };
    mount();
    await screen.findByRole("heading", { name: "金曜" });
    expect(screen.queryByRole("button", { name: "もっと（履歴をすべて削除）" })).toBeNull();
  });

  it("検索した時: 名前の当たりと本文の当たりを分けて出す", async () => {
    search = {
      body: {
        hits: [{ item: item(), before: "…あの", match: "カフェ", after: "で本を読んだよ。" }],
      },
    };
    mount();
    await type("カフェ");
    expect(screen.getByRole("heading", { name: "会話" })).toBeInTheDocument();
    expect(await screen.findByText("カフェ", { selector: "mark" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "本文の中から" })).toBeInTheDocument();
    expect(screen.getByText("さくら ・ 閉店まぎわのカフェで")).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "さくら「閉店まぎわのカフェで」のつづきを話す" }),
    ).toHaveTextContent("きのう");
    expect(screen.queryByRole("link", { name: /夜勤明け/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "検索をやめる" }));
    expect(await searchBox()).toHaveValue("");
    expect(screen.getByRole("heading", { name: "きのう" })).toBeInTheDocument();
  });

  it("本文の中を探している間: 名前の当たりは出したまま骨組みを出す", async () => {
    search = "pending";
    mount();
    await type("カフェ");
    expect(screen.getByRole("status", { name: "本文の中を探しています" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "会話" })).toBeInTheDocument();
  });

  it("本文の中を探せなかった時: もう一度で探し直す", async () => {
    search = { status: 500 };
    mount();
    await type("カフェ");
    expect(await screen.findByText("本文の中を探せませんでした。")).toBeInTheDocument();
    search = { body: { hits: [{ item: room, before: "", match: "カフェ", after: "" }] } };
    fireEvent.click(screen.getByRole("button", { name: "もう一度" }));
    expect(await screen.findByText("ひなた・さくら ・ 夜勤明けの朝ごはん")).toBeInTheDocument();
  });

  it("失敗した言葉を打ち直した時: 古い失敗の札を残さず、探している間の形にする", async () => {
    search = { status: 500 };
    mount();
    await type("カフェ");
    expect(await screen.findByText("本文の中を探せませんでした。")).toBeInTheDocument();
    search = "pending";
    await type("");
    await type("カフェ");
    expect(screen.queryByText("本文の中を探せませんでした。")).toBeNull();
    expect(screen.getByRole("status", { name: "本文の中を探しています" })).toBeInTheDocument();
  });

  it("検索して見つからない時: 何を探したかを伝える", async () => {
    mount();
    await type("プラネタリウム");
    expect(screen.queryByText("見つかりませんでした")).toBeNull();
    expect(await screen.findByText("見つかりませんでした")).toBeInTheDocument();
    expect(screen.getByText("名前・会話の名前・本文から探しました。")).toBeInTheDocument();
    expect(screen.getByText("別の言葉でも試せます。")).toBeInTheDocument();
  });

  it("前の言葉の遅い答えを、今の言葉の結果にしない", async () => {
    let finish: (response: Response) => void = () => undefined;
    const fallback = vi.mocked(fetch).getMockImplementation();
    vi.mocked(fetch).mockImplementation((input, init) => {
      if (String(input).endsWith(encodeURIComponent("カフェ")))
        return new Promise<Response>((resolve) => (finish = resolve));
      return fallback!(input, init);
    });
    mount();
    await type("カフェ");
    await waitFor(() =>
      expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes("?q="))).toBe(true),
    );
    await type("プラネタリウム");
    expect(await screen.findByText("見つかりませんでした")).toBeInTheDocument();
    finish(Response.json({ hits: [{ item: item(), before: "", match: "カフェ", after: "" }] }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.getByText("見つかりませんでした")).toBeInTheDocument();
  });

  it("まだ会話が無い時: 出会うへ進める", async () => {
    list = { body: { items: [] } };
    mount();
    expect(await screen.findByText("まだ、会話はありません")).toBeInTheDocument();
    expect(screen.getByText("話した会話は、ここに全部残ります。")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "出会うへ" })).toHaveAttribute("href", "/catalog");
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("button", { name: "もっと（履歴をすべて削除）" })).toBeNull();
  });

  it("読み込んでいる間: 欄と骨組みを出す", async () => {
    list = "pending";
    mount();
    expect(await screen.findByRole("status", { name: "読み込んでいます" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "会話を探す" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "もっと（履歴をすべて削除）" })).toBeNull();
  });

  it("履歴を読めなかった時: もう一度で読み直せる", async () => {
    list = { status: 500 };
    mount();
    expect(await screen.findByText("履歴を読み込めませんでした。")).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).toBeNull();
    list = { body: { items: [item()] } };
    fireEvent.click(screen.getByRole("button", { name: "もう一度" }));
    expect(await screen.findByRole("heading", { name: "きのう" })).toBeInTheDocument();
  });

  it("名前や会話の名前が長い時: 全文を読み上げの名前に残す", async () => {
    const names = "となりの部屋の、夜ふかしのお姉さん";
    const title = "終電を逃した夜、廊下で缶コーヒーを分けてもらった話";
    list = { body: { items: [item({ names, title, faces: [face("t", names)] })] } };
    mount();
    const link = await screen.findByRole("link", { name: `${names}「${title}」のつづきを話す` });
    expect(within(link).getByText(title)).toHaveClass("v2-history-title");
    expect(within(link).getByText(names)).toHaveClass("v2-history-name");
    expect(within(link).getByText(names)).not.toHaveClass("v2-history-name--gone");
  });

  it("グループの子が削除された時: 抜けた子は出さず、全員なら読み返すだけにする", async () => {
    list = {
      body: {
        items: [
          item({ ...room, id: "left", names: "ひなた", faces: [face("hinata", "ひなた")] }),
          item({ ...room, id: "gone", names: "", faces: [], title: "終電のあとのベンチ" }),
        ],
      },
    };
    mount();
    expect(await screen.findByText("みんな削除されました")).toHaveClass("v2-history-name--gone");
    expect(
      screen.getByRole("link", { name: "みんな削除されました「終電のあとのベンチ」を読み返す" }),
    ).toHaveAttribute("href", "/groups/gone");
    expect(
      screen.getByRole("link", { name: "ひなた「夜勤明けの朝ごはん」のつづきを話す" }),
    ).toBeInTheDocument();
  });
});

describe("履歴の見た目の決まり", () => {
  // 画面が読む CSS を画面と同じ順で全部入れる。jsdom は指定の強さを比べないので、
  // 先に読むファイルの強い指定による上書きは見つけられない
  const screenCss = [
    "../design-token.css",
    "../style.css",
    "app-tab-bar.css",
    "screen-state.css",
    "toast.css",
    "gone-face.css",
    "home-screen.css",
    "confirm-sheet.css",
    "make-screen.css",
    "char-count.css",
    "talk-screen.css",
    "talk-menu.css",
    "history-screen.css",
  ];
  const useScreenCss = () => {
    for (const file of screenCss) {
      const style = document.createElement("style");
      style.textContent = readFileSync(path.join(import.meta.dirname, file), "utf8");
      document.head.appendChild(style);
      onTestFinished(() => {
        style.remove();
      });
    }
  };

  it("見つからない時の説明は、控えめな色にする", async () => {
    useScreenCss();
    mount();
    await type("プラネタリウム");
    const note = await screen.findByText("名前・会話の名前・本文から探しました。");
    expect(getComputedStyle(note.closest("p") as Element).color).toBe("var(--color-text-sub)");
  });

  it("共通のシートは、頭の高さと閉じるの色を板の値にする", async () => {
    useScreenCss();
    mount();
    await openRename();
    const close = screen.getByRole("button", { name: "名前を変えるのをやめる" });
    expect(getComputedStyle(close).color).toBe("var(--color-text-sub)");
    expect(getComputedStyle(close.closest("header") as Element).minHeight).toBe(
      "var(--height-setting-row)",
    );
  });
});
