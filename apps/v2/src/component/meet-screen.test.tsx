// 出会う（板 Meet・MeetList・MeetEmpty）。デッキの操作（飛ばす・元に戻す・とっておく）、
// 一覧の札・見たい子・名前さがし、空の状態を板どおりに出せることを確かめる。
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { MeetScreen } from "./meet-screen";

import type { AnyRootRoute } from "@tanstack/react-router";
import type { MeetCharacter } from "../server/api-meet";
import type { CatalogItem } from "../server/api-publish";

const meet = (over: Partial<MeetCharacter> = {}): MeetCharacter => ({
  id: crypto.randomUUID(),
  name: "鈴",
  avatar: null,
  greeting: "今夜ひま？",
  tags: ["幼なじみ", "甘々", "同棲"],
  official: false,
  own: true,
  lastTalkedAt: null,
  keptAt: null,
  ...over,
});

const catalogItem = (over: Partial<CatalogItem> = {}): CatalogItem => ({
  characterId: crypto.randomUUID(),
  name: "ミア",
  avatar: null,
  greeting: "おはよう",
  tags: ["職場"],
  summary: "同僚の子",
  authorUserId: "local",
  publishedAt: 1,
  playCount: 8,
  ...over,
});

const renderScreen = async (items: MeetCharacter[], { firstVisit = false } = {}) => {
  if (!firstVisit && localStorage.getItem("v2-meet-taste") === null) {
    localStorage.setItem("v2-meet-taste", JSON.stringify({ tags: [] }));
  }
  const root = createRootRoute({ component: () => <Outlet /> });
  const children = [
    createRoute({
      getParentRoute: (): AnyRootRoute => root,
      path: "/",
      component: () => <MeetScreen items={items} />,
    }),
    createRoute({
      getParentRoute: (): AnyRootRoute => root,
      path: "/characters/$id",
      component: () => <p>profile</p>,
    }),
    createRoute({
      getParentRoute: (): AnyRootRoute => root,
      path: "/characters/new",
      component: () => <p>new</p>,
    }),
    createRoute({
      getParentRoute: (): AnyRootRoute => root,
      path: "/chat/$id",
      component: () => <p>chat</p>,
    }),
  ];
  const router = createRouter({
    routeTree: root.addChildren(children),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const rendered = render(<RouterProvider router={router} />);
  await waitFor(() => expect(screen.getByText("出会う")).toBeInTheDocument());
  return rendered;
};

// jsdom は pointer capture も PointerEvent も持たんので、ドラッグ試験の前に
// 空の身代わりを足し、座標つきの出来事は MouseEvent で投げる
beforeAll(() => {
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
});

let restoreDeniedSetItem: (() => void) | undefined;

// Node 版と jsdom の組合せで、実体へ効くのが instance 側か prototype 側か変わる。
// 片方だけ刺すと CI と手元で結果が分かれるので、壊す試験では両方へ同じ失敗を入れる。
const denySetItem = (): (() => void) => {
  const spies = [localStorage, Storage.prototype].map((target) =>
    vi.spyOn(target, "setItem").mockImplementation(() => {
      throw new Error("denied");
    }),
  );
  return () => spies.forEach((spy) => spy.mockRestore());
};

const firePointer = (el: Element, type: string, clientX: number) => {
  act(() => {
    el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX }));
  });
};

afterEach(() => {
  restoreDeniedSetItem?.();
  restoreDeniedSetItem = undefined;
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("出会う（デッキ）", () => {
  it("名前・状態・セリフ・札・操作を板どおり出す", async () => {
    const item = meet({ name: "鈴" });
    await renderScreen([item]);
    expect(screen.getByRole("heading", { name: "鈴" })).toBeInTheDocument();
    expect(screen.getByText("起きてる")).toBeInTheDocument();
    expect(screen.getByText("つくった子")).toBeInTheDocument();
    expect(screen.getByText("「今夜ひま？」")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "鈴のプロフィール" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "鈴を飛ばす" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "鈴をとっておく" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "鈴と話す" })).toBeInTheDocument();
    // 見え方の切替（板のアクセシビリティ名）
    expect(screen.getByRole("button", { name: "1 人ずつ見る" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "一覧で見る" })).toBeInTheDocument();
  });

  it("初めての時だけ「左右に送れます」を出す", async () => {
    await renderScreen([meet()]);
    expect(screen.getByText("左右に送れます")).toBeInTheDocument();
    localStorage.setItem("v2-meet-swipe-hint", "1");
    cleanup();
    await renderScreen([meet()]);
    expect(screen.queryByText("左右に送れます")).not.toBeInTheDocument();
  });

  it("左右に引くと向きの印が出て、閾値を超えると送る", async () => {
    const { container } = await renderScreen([meet({ name: "鈴" }), meet({ name: "茜" })]);
    const stage = container.querySelector(".v2-meet-stage");
    if (!stage) throw new Error("stage not found");
    // 右へ引く → とっておくの印
    firePointer(stage, "pointerdown", 195);
    firePointer(stage, "pointermove", 260);
    expect(container.querySelector(".v2-meet-stamp.keep")).not.toBeNull();
    firePointer(stage, "pointermove", 120);
    expect(container.querySelector(".v2-meet-stamp.skip")).not.toBeNull();
    // 閾値を超えて離す → 飛ばす
    firePointer(stage, "pointerup", 110);
    expect(await screen.findByText("飛ばしました")).toBeInTheDocument();
    // 短い引きは戻る（鈴は送ったあとなので、先頭は茜のまま）
    firePointer(stage, "pointerdown", 195);
    firePointer(stage, "pointermove", 215);
    firePointer(stage, "pointerup", 215);
    expect(screen.getByRole("button", { name: "茜を飛ばす" })).toBeInTheDocument();
  });

  it("飛ばすと次の子に進み、元に戻すで戻れる", async () => {
    await renderScreen([meet({ name: "鈴" }), meet({ name: "茜" })]);
    fireEvent.click(screen.getByRole("button", { name: "鈴を飛ばす" }));
    expect(await screen.findByText("飛ばしました")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "元に戻す" }));
    expect(await screen.findByRole("button", { name: "鈴を飛ばす" })).toBeInTheDocument();
  });

  it("最後まで送ると空の状態と「はじめから見る」を出す", async () => {
    await renderScreen([meet({ name: "鈴" })]);
    fireEvent.click(screen.getByRole("button", { name: "鈴を飛ばす" }));
    expect(await screen.findByText("ひととおり会いました")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "はじめから見る" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "自分でつくる" })).toBeInTheDocument();
  });

  it("とっておくとAPIを呼び、知らせと「とっておいた子を見る」を出す", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push(`${init?.method ?? "GET"} ${String(input)}`);
      return new Response("{}", { status: 200 });
    });
    const item = meet({ name: "鈴" });
    await renderScreen([item]);
    fireEvent.click(screen.getByRole("button", { name: "鈴をとっておく" }));
    expect(await screen.findByText("とっておきました")).toBeInTheDocument();
    await waitFor(() => expect(calls).toContain(`PUT /api/characters/${item.id}/keep`));
    fireEvent.click(screen.getByRole("button", { name: "とっておいた子を見る" }));
    // 一覧に切り替わり「とっておいた子」が選ばれている
    expect(await screen.findByRole("button", { name: /いまはとっておいた子/ })).toBeInTheDocument();
  });

  it("とっておけない時は知らせを出す", async () => {
    vi.stubGlobal("fetch", async () => new Response("x", { status: 500 }));
    await renderScreen([meet({ name: "鈴" })]);
    fireEvent.click(screen.getByRole("button", { name: "鈴をとっておく" }));
    expect(await screen.findByText("この子をとっておけませんでした")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "もう一度" })).toBeInTheDocument();
  });

  it("読み込んだ keptAt は一覧の「とっておいた子」に出る", async () => {
    const kept = meet({ name: "鈴", keptAt: Date.now() });
    await renderScreen([kept]);
    fireEvent.click(screen.getByRole("button", { name: "一覧で見る" }));
    fireEvent.click(screen.getByRole("button", { name: "会える子" }));
    const want = await screen.findByRole("button", { name: /見たい子を選ぶ/ });
    fireEvent.click(want);
    const dialog = await screen.findByRole("dialog", { name: "見たい子" });
    fireEvent.click(within(dialog).getByRole("button", { name: /とっておいた子/ }));
    expect(await screen.findByRole("link", { name: "鈴のプロフィール" })).toBeInTheDocument();
  });
});

describe("出会う（一覧）", () => {
  it("札・見たい子・さがすの導線と 2 列の札付きカードを出す", async () => {
    await renderScreen([
      meet({ name: "鈴", lastTalkedAt: Date.now() }),
      meet({ name: "茜", official: true, own: false }),
    ]);
    fireEvent.click(screen.getByRole("button", { name: "一覧で見る" }));
    fireEvent.click(screen.getByRole("button", { name: "会える子" }));
    expect(await screen.findByRole("group", { name: "状況・関係で絞る" })).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "相手の態度で絞る" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /見たい子を選ぶ/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "名前でさがす" })).toBeInTheDocument();
    expect(screen.getByText("話したことがある")).toBeInTheDocument();
  });

  it("名前でさがすと絞れる。合う子がいない時は空の状態を出す", async () => {
    await renderScreen([meet({ name: "鈴" }), meet({ name: "茜" })]);
    fireEvent.click(screen.getByRole("button", { name: "一覧で見る" }));
    fireEvent.click(screen.getByRole("button", { name: "会える子" }));
    fireEvent.click(await screen.findByRole("button", { name: "名前でさがす" }));
    const input = screen.getByRole("textbox", { name: "名前でさがす" });
    fireEvent.change(input, { target: { value: "鈴" } });
    expect(screen.getByRole("link", { name: "鈴のプロフィール" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "茜のプロフィール" })).not.toBeInTheDocument();
    fireEvent.change(input, { target: { value: "ななし" } });
    expect(await screen.findByText("「ななし」に合う子は、まだいません")).toBeInTheDocument();
    const createLink = screen.getByRole("link", { name: "「ななし」のままつくる" });
    expect(createLink).toBeInTheDocument();
    expect(createLink.getAttribute("href")).toContain("name=");
  });

  it("札で絞れて、外せば全部に戻る", async () => {
    await renderScreen([
      meet({ name: "鈴", tags: ["幼なじみ", "同棲"] }),
      meet({ name: "茜", tags: ["同僚", "職場"] }),
    ]);
    fireEvent.click(screen.getByRole("button", { name: "一覧で見る" }));
    fireEvent.click(screen.getByRole("button", { name: "会える子" }));
    fireEvent.click(await screen.findByRole("button", { name: "職場" }));
    expect(screen.getByRole("link", { name: "茜のプロフィール" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "鈴のプロフィール" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "職場" }));
    expect(await screen.findByRole("link", { name: "鈴のプロフィール" })).toBeInTheDocument();
  });

  it("見たい子シートで「公式の子」に絞れる", async () => {
    await renderScreen([
      meet({ name: "鈴", own: true }),
      meet({ name: "茜", official: true, own: false }),
    ]);
    fireEvent.click(screen.getByRole("button", { name: "一覧で見る" }));
    fireEvent.click(screen.getByRole("button", { name: "会える子" }));
    fireEvent.click(await screen.findByRole("button", { name: /見たい子を選ぶ/ }));
    const dialog = await screen.findByRole("dialog", { name: "見たい子" });
    fireEvent.click(within(dialog).getByRole("button", { name: "公式の子" }));
    expect(screen.getByRole("link", { name: "茜のプロフィール" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "鈴のプロフィール" })).not.toBeInTheDocument();
  });

  it("公開キャラはAPIの言葉・タグ・並べ替えで絞り込める", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      calls.push(decodeURIComponent(String(input)));
      return Response.json({ items: [catalogItem({ name: "ミア", tags: ["職場"] })] });
    });
    await renderScreen([meet({ name: "鈴" })]);
    fireEvent.click(screen.getByRole("button", { name: "一覧で見る" }));
    fireEvent.click(screen.getByRole("button", { name: "公開キャラ" }));

    expect(await screen.findByRole("link", { name: "ミアのプロフィール" })).toBeInTheDocument();
    await waitFor(() => expect(calls.some((url) => url.includes("sort=new"))).toBe(true));

    fireEvent.click(screen.getByRole("button", { name: "言葉でさがす" }));
    fireEvent.change(screen.getByRole("textbox", { name: "言葉でさがす" }), {
      target: { value: "ミア" },
    });
    await waitFor(() => expect(calls.some((url) => url.includes("q=ミア"))).toBe(true));

    fireEvent.click(screen.getByRole("button", { name: "職場" }));
    await waitFor(() => expect(calls.some((url) => url.includes("tag=職場"))).toBe(true));

    fireEvent.click(screen.getByRole("button", { name: "公開キャラの並び順 いまは新着順" }));
    fireEvent.click(await screen.findByRole("button", { name: "人気順" }));
    await waitFor(() =>
      expect(
        calls.some(
          (url) =>
            url.includes("sort=popular") && url.includes("q=ミア") && url.includes("tag=職場"),
        ),
      ).toBe(true),
    );
  });
  it("公開キャラの読み込みに失敗した時はやり直せる", async () => {
    let calls = 0;
    vi.stubGlobal("fetch", async () => {
      calls += 1;
      return calls === 1 ? new Response("x", { status: 500 }) : Response.json({ items: [] });
    });
    await renderScreen([meet({ name: "鈴" })]);
    fireEvent.click(screen.getByRole("button", { name: "一覧で見る" }));
    fireEvent.click(screen.getByRole("button", { name: "公開キャラ" }));

    expect(await screen.findByText("公開キャラを読み込めませんでした")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "もう一度" }));
    expect(await screen.findByText("公開キャラは、まだいません")).toBeInTheDocument();
    expect(calls).toBe(2);
  });
  it("公開キャラが0件でも絞り込みを外して戻れる", async () => {
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "http://localhost");
      return Response.json({
        items: url.searchParams.get("q") ? [] : [catalogItem({ name: "ミア" })],
      });
    });
    await renderScreen([meet({ name: "鈴" })]);
    fireEvent.click(screen.getByRole("button", { name: "一覧で見る" }));
    fireEvent.click(screen.getByRole("button", { name: "公開キャラ" }));
    expect(await screen.findByRole("link", { name: "ミアのプロフィール" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "言葉でさがす" }));
    fireEvent.change(screen.getByRole("textbox", { name: "言葉でさがす" }), {
      target: { value: "ななし" },
    });
    expect(
      await screen.findByText("「ななし」に合う公開キャラは、まだいません"),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "絞り込みを外す" }));
    expect(await screen.findByRole("link", { name: "ミアのプロフィール" })).toBeInTheDocument();
  });
  it("公開キャラの言葉が100字を超える時はAPIを呼ばず修正を促す", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      calls.push(String(input));
      return Response.json({ items: [catalogItem()] });
    });
    await renderScreen([meet({ name: "鈴" })]);
    fireEvent.click(screen.getByRole("button", { name: "一覧で見る" }));
    fireEvent.click(screen.getByRole("button", { name: "公開キャラ" }));
    expect(await screen.findByRole("link", { name: "ミアのプロフィール" })).toBeInTheDocument();
    const before = calls.length;

    fireEvent.click(screen.getByRole("button", { name: "言葉でさがす" }));
    fireEvent.change(screen.getByRole("textbox", { name: "言葉でさがす" }), {
      target: { value: "あ".repeat(101) },
    });

    expect(await screen.findByText("言葉は100字以内になるよう直してください")).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 220));
    expect(calls).toHaveLength(before);

    fireEvent.change(screen.getByRole("textbox", { name: "言葉でさがす" }), {
      target: { value: "あ".repeat(100) },
    });
    await waitFor(() => expect(calls.length).toBeGreaterThan(before));
    expect(screen.queryByText("言葉は100字以内になるよう直してください")).not.toBeInTheDocument();
  });
  it("公開キャラの札はAPIと同じ完全一致で選ぶ", async () => {
    const item = catalogItem({ tags: ["職場", "甘々な性格"] });
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      calls.push(decodeURIComponent(String(input)));
      const url = new URL(String(input), "http://localhost");
      const tag = url.searchParams.get("tag");
      const items = tag
        ? [item].filter((candidate) => candidate.tags.some((value) => value === tag))
        : [item];
      return Response.json({ items });
    });
    await renderScreen([meet({ name: "鈴" })]);
    fireEvent.click(screen.getByRole("button", { name: "一覧で見る" }));
    fireEvent.click(screen.getByRole("button", { name: "公開キャラ" }));
    expect(await screen.findByRole("link", { name: "ミアのプロフィール" })).toBeInTheDocument();

    expect(screen.queryByRole("button", { name: "甘々" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "甘々な性格" }));
    await waitFor(() => expect(calls.some((url) => url.includes("tag=甘々な性格"))).toBe(true));
    expect(await screen.findByRole("link", { name: "ミアのプロフィール" })).toBeInTheDocument();
    const callsBeforeToggle = calls.length;
    fireEvent.click(screen.getByRole("button", { name: "甘々な性格" }));
    await waitFor(() => expect(calls.length).toBeGreaterThan(callsBeforeToggle));
    expect(calls.at(-1)).not.toContain("tag=");
  });
  it("公開キャラの空の言葉では空の検索語として扱わない", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      calls.push(String(input));
      return Response.json({ items: [] });
    });
    await renderScreen([meet({ name: "鈴" })]);
    fireEvent.click(screen.getByRole("button", { name: "一覧で見る" }));
    fireEvent.click(screen.getByRole("button", { name: "公開キャラ" }));
    fireEvent.click(screen.getByRole("button", { name: "言葉でさがす" }));
    fireEvent.change(screen.getByRole("textbox", { name: "言葉でさがす" }), {
      target: { value: "   " },
    });

    expect(await screen.findByText("公開キャラは、まだいません")).toBeInTheDocument();
    expect(screen.queryByText("「」に合う公開キャラは、まだいません")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "絞り込みを外す" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "自分でつくる" })).toBeInTheDocument();
    expect(calls.every((url) => !url.includes("q="))).toBe(true);
  });
  it("とっておいた子がいない時は空の状態と「1 人ずつ見る」を出す", async () => {
    await renderScreen([meet({ name: "鈴" })]);
    fireEvent.click(screen.getByRole("button", { name: "一覧で見る" }));
    fireEvent.click(screen.getByRole("button", { name: "会える子" }));
    fireEvent.click(await screen.findByRole("button", { name: /見たい子を選ぶ/ }));
    const dialog = await screen.findByRole("dialog", { name: "見たい子" });
    fireEvent.click(within(dialog).getByRole("button", { name: /とっておいた子/ }));
    expect(await screen.findByText("まだ、とっておいた子はいません")).toBeInTheDocument();
    // 空の状態の「1 人ずつ見る」（見え方トグルにも同名があるので aria-pressed の無い側を押す）
    const singles = screen
      .getAllByRole("button", { name: "1 人ずつ見る" })
      .filter((button) => button.getAttribute("aria-pressed") === null);
    expect(singles).toHaveLength(1);
    fireEvent.click(singles[0]);
    expect(await screen.findByRole("button", { name: "鈴を飛ばす" })).toBeInTheDocument();
  });
});

describe("出会う（公開キャラ）", () => {
  const catalogItem = (over: Record<string, unknown> = {}) => ({
    characterId: crypto.randomUUID(),
    name: "鈴",
    avatar: null,
    greeting: "今夜ひま？",
    summary: "幼なじみの公開キャラ",
    authorUserId: "local",
    publishedAt: 1,
    tags: ["幼なじみ", "甘々"],
    playCount: 12,
    ...over,
  });

  const stubCatalog = (items: unknown[] = [catalogItem()]) => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      calls.push(String(input));
      return Response.json({ items });
    });
    return calls;
  };

  it("公開キャラを API から読み、札・人気順・新着順を出す", async () => {
    const item = catalogItem();
    const calls = stubCatalog([item]);
    await renderScreen([]);
    fireEvent.click(screen.getByRole("button", { name: "一覧で見る" }));
    fireEvent.click(screen.getByRole("button", { name: "公開キャラ" }));
    expect(await screen.findByRole("link", { name: "鈴のプロフィール" })).toBeInTheDocument();
    expect(screen.getByText("12 回再生")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "言葉でさがす" })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "公開キャラの並び順 いまは新着順" }),
    ).toBeInTheDocument();
    expect(calls.some((url) => url.includes("/api/catalog"))).toBe(true);
  });

  it("検索は板どおりアイコンで開き、閉じると入力を消す", async () => {
    stubCatalog();
    await renderScreen([]);
    fireEvent.click(screen.getByRole("button", { name: "一覧で見る" }));
    fireEvent.click(screen.getByRole("button", { name: "公開キャラ" }));
    expect(await screen.findByRole("link", { name: "鈴のプロフィール" })).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "言葉でさがす" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "言葉でさがす" }));
    fireEvent.change(screen.getByRole("textbox", { name: "言葉でさがす" }), {
      target: { value: "鈴" },
    });
    fireEvent.click(screen.getByRole("button", { name: "さがすのをやめる" }));

    expect(screen.queryByRole("textbox", { name: "言葉でさがす" })).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "公開キャラの並び順 いまは新着順" }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "言葉でさがす" }));
    expect(screen.getByRole("textbox", { name: "言葉でさがす" })).toHaveValue("");
  });

  it("言葉・札・並び順を GET /api/catalog の q・tag・sort へ渡す", async () => {
    const calls = stubCatalog();
    await renderScreen([]);
    fireEvent.click(screen.getByRole("button", { name: "一覧で見る" }));
    fireEvent.click(screen.getByRole("button", { name: "公開キャラ" }));
    expect(await screen.findByRole("link", { name: "鈴のプロフィール" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "公開キャラの並び順 いまは新着順" }));
    fireEvent.click(await screen.findByRole("button", { name: "人気順" }));
    await waitFor(() => expect(calls.some((url) => url.includes("sort=popular"))).toBe(true));

    fireEvent.click(screen.getByRole("button", { name: "甘々" }));
    await waitFor(() =>
      expect(calls.some((url) => url.includes("tag=%E7%94%98%E3%80%85"))).toBe(true),
    );

    fireEvent.click(screen.getByRole("button", { name: "言葉でさがす" }));
    fireEvent.change(screen.getByRole("textbox", { name: "言葉でさがす" }), {
      target: { value: "幼なじみ" },
    });
    await waitFor(
      () =>
        expect(calls.some((url) => url.includes("q=%E5%B9%BC%E3%81%AA%E3%81%98%E3%81%BF"))).toBe(
          true,
        ),
      { timeout: 1000 },
    );
  });

  it("公開キャラの読み込み中を出す", async () => {
    let resolveCatalog: ((response: Response) => void) | undefined;
    vi.stubGlobal(
      "fetch",
      async () =>
        new Promise<Response>((resolve) => {
          resolveCatalog = resolve;
        }),
    );
    await renderScreen([]);
    fireEvent.click(screen.getByRole("button", { name: "一覧で見る" }));
    fireEvent.click(screen.getByRole("button", { name: "公開キャラ" }));
    expect(await screen.findByText("公開キャラを読み込んでいます")).toBeInTheDocument();
    await waitFor(() => expect(resolveCatalog).toBeDefined());
    resolveCatalog?.(Response.json({ items: [catalogItem()] }));
    expect(await screen.findByRole("link", { name: "鈴のプロフィール" })).toBeInTheDocument();
  });

  it("入力中の古い応答で新しい絞り込み結果が上書きされない", async () => {
    const pending = new Map<string, (response: Response) => void>();
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url = decodeURIComponent(String(input));
      if (!url.includes("q=")) return Response.json({ items: [catalogItem({ name: "元の子" })] });
      return new Promise<Response>((resolve) => pending.set(url, resolve));
    });
    await renderScreen([]);
    fireEvent.click(screen.getByRole("button", { name: "一覧で見る" }));
    fireEvent.click(screen.getByRole("button", { name: "公開キャラ" }));
    expect(await screen.findByRole("link", { name: "元の子のプロフィール" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "言葉でさがす" }));
    const inputBox = screen.getByRole("textbox", { name: "言葉でさがす" });
    fireEvent.change(inputBox, { target: { value: "古い" } });
    await waitFor(() =>
      expect([...pending.keys()].some((url) => url.includes("q=古い"))).toBe(true),
    );
    fireEvent.change(inputBox, { target: { value: "新しい" } });
    await waitFor(() =>
      expect([...pending.keys()].some((url) => url.includes("q=新しい"))).toBe(true),
    );
    const oldUrl = [...pending.keys()].find((url) => url.includes("q=古い"));
    const newUrl = [...pending.keys()].find((url) => url.includes("q=新しい"));
    pending.get(newUrl ?? "")?.(Response.json({ items: [catalogItem({ name: "新しい子" })] }));
    expect(await screen.findByRole("link", { name: "新しい子のプロフィール" })).toBeInTheDocument();
    await act(async () => {
      pending.get(oldUrl ?? "")?.(Response.json({ items: [catalogItem({ name: "古い子" })] }));
    });
    expect(screen.queryByRole("link", { name: "古い子のプロフィール" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "新しい子のプロフィール" })).toBeInTheDocument();
  });

  it("同じ札をもう一度押すと絞り込みを外す", async () => {
    const calls = stubCatalog([catalogItem({ name: "ミア", tags: ["職場"] })]);
    await renderScreen([]);
    fireEvent.click(screen.getByRole("button", { name: "一覧で見る" }));
    fireEvent.click(screen.getByRole("button", { name: "公開キャラ" }));
    expect(await screen.findByRole("link", { name: "ミアのプロフィール" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "職場" }));
    await waitFor(() => expect(calls.some((url) => url.includes("tag="))).toBe(true));
    const before = calls.length;
    fireEvent.click(screen.getByRole("button", { name: "職場" }));

    await waitFor(() => expect(calls.length).toBeGreaterThan(before));
    expect(decodeURIComponent(calls[calls.length - 1] ?? "")).not.toContain("tag=職場");
  });

  it("一覧の対象を切り替えると公開キャラ側の入力状態を残さない", async () => {
    stubCatalog([catalogItem({ name: "ミア" })]);
    await renderScreen([meet()]);
    fireEvent.click(screen.getByRole("button", { name: "一覧で見る" }));
    fireEvent.click(screen.getByRole("button", { name: "公開キャラ" }));
    expect(await screen.findByRole("link", { name: "ミアのプロフィール" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "言葉でさがす" }));
    fireEvent.change(screen.getByRole("textbox", { name: "言葉でさがす" }), {
      target: { value: "ミア" },
    });

    fireEvent.click(screen.getByRole("button", { name: "会える子" }));
    expect(await screen.findByRole("link", { name: "鈴のプロフィール" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "公開キャラ" }));
    expect(await screen.findByRole("link", { name: "ミアのプロフィール" })).toBeInTheDocument();

    expect(screen.queryByRole("textbox", { name: "言葉でさがす" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "言葉でさがす" })).toBeInTheDocument();
  });

  it("0件の時は公開する・つくる導線を出し、絞り込み中は外せる", async () => {
    stubCatalog([]);
    await renderScreen([]);
    fireEvent.click(screen.getByRole("button", { name: "一覧で見る" }));
    fireEvent.click(screen.getByRole("button", { name: "公開キャラ" }));
    expect(await screen.findByText("公開キャラは、まだいません")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "自分の子を公開する" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "自分でつくる" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "言葉でさがす" }));
    fireEvent.change(screen.getByRole("textbox", { name: "言葉でさがす" }), {
      target: { value: "ななし" },
    });
    expect(
      await screen.findByText("「ななし」に合う公開キャラは、まだいません"),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "絞り込みを外す" })).toBeInTheDocument();
    const createLink = screen.getByRole("link", { name: "この言葉でつくる" });
    expect(createLink).toBeInTheDocument();
    expect(createLink.getAttribute("href")).toContain("name=");
  });
});

describe("出会う（初回の好み選び）", () => {
  it("初回は好みを選ぶ画面が出て、飛ばしても出会うは空にならず元の並びで始まる", async () => {
    await renderScreen([meet({ name: "鈴", tags: ["甘々"] })], { firstVisit: true });
    const dialog = await screen.findByRole("dialog", { name: "好みを選ぶ" });
    expect(within(dialog).getByRole("group", { name: "状況・関係" })).toBeInTheDocument();
    expect(within(dialog).getByRole("group", { name: "相手の態度" })).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "あとで選ぶ" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "鈴" })).toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem("v2-meet-taste") ?? "null")).toEqual({ tags: [] });
  });

  it("選ばないと決められず、選んだ札の子が先に出て、端末へ残る", async () => {
    await renderScreen(
      [
        meet({ name: "鈴", tags: ["幼なじみ", "甘々"] }),
        meet({ name: "茜", tags: ["職場", "強気"] }),
        meet({ name: "凛", tags: ["職場", "強気", "再会"] }),
      ],
      { firstVisit: true },
    );
    const dialog = await screen.findByRole("dialog", { name: "好みを選ぶ" });
    const decide = within(dialog).getByRole("button", { name: "この好みで会う" });
    expect(decide).toBeDisabled();
    fireEvent.click(within(dialog).getByRole("button", { name: "職場" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "再会" }));
    fireEvent.click(decide);
    expect(screen.getByRole("heading", { name: "凛" })).toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem("v2-meet-taste") ?? "null")).toEqual({
      tags: ["職場", "再会"],
      chosenAt: expect.any(Number),
    });
    fireEvent.click(screen.getByRole("button", { name: "一覧で見る" }));
    fireEvent.click(screen.getByRole("button", { name: "会える子" }));
    const tiles = screen.getAllByRole("link").map((a) => a.textContent ?? "");
    expect(tiles.findIndex((t) => t.includes("凛"))).toBeLessThan(
      tiles.findIndex((t) => t.includes("茜")),
    );
    expect(tiles.findIndex((t) => t.includes("茜"))).toBeLessThan(
      tiles.findIndex((t) => t.includes("鈴")),
    );
  });

  it("おぼえた好みで札を選んだ後に出会うで選び直すと、選び直した札の子が先に出て、開き直しても続く", async () => {
    const items = [
      meet({ name: "鈴", tags: ["甘々"], liked: 1, likedAt: Date.now() - 1000 }),
      meet({ name: "茜", tags: ["職場"] }),
    ];
    await renderScreen(items, { firstVisit: true });
    const dialog = await screen.findByRole("dialog", { name: "好みを選ぶ" });
    fireEvent.click(within(dialog).getByRole("button", { name: "職場" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "この好みで会う" }));
    expect(screen.getByRole("heading", { name: "茜" })).toBeInTheDocument();
    cleanup();
    await renderScreen(items);
    expect(screen.getByRole("heading", { name: "茜" })).toBeInTheDocument();
  });

  it("済んだ端末では出さず、閉じるボタンと Escape でも飛ばせる", async () => {
    await renderScreen([meet()]);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    cleanup();
    localStorage.clear();
    await renderScreen([meet()], { firstVisit: true });
    await screen.findByRole("dialog", { name: "好みを選ぶ" });
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    cleanup();
    await renderScreen([meet()]);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("全員を見終えたら、好みを選びなおせる", async () => {
    await renderScreen([meet({ name: "鈴" })]);
    fireEvent.click(screen.getByRole("button", { name: "鈴を飛ばす" }));
    fireEvent.click(await screen.findByRole("button", { name: "好みを選びなおす" }));
    const dialog = await screen.findByRole("dialog", { name: "好みを選ぶ" });
    fireEvent.click(within(dialog).getByRole("button", { name: "甘々" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "この好みで会う" }));
    expect(JSON.parse(localStorage.getItem("v2-meet-taste") ?? "null")).toEqual({
      tags: ["甘々"],
      chosenAt: expect.any(Number),
    });
  });

  it("端末へ書けない時は理由を見せてシートを残し、並びは今のセッションへ効かせる", async () => {
    await renderScreen(
      [meet({ name: "鈴", tags: ["甘々"] }), meet({ name: "茜", tags: ["職場"] })],
      { firstVisit: true },
    );
    const dialog = await screen.findByRole("dialog", { name: "好みを選ぶ" });
    restoreDeniedSetItem = denySetItem();
    fireEvent.click(within(dialog).getByRole("button", { name: "職場" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "この好みで会う" }));
    expect(within(dialog).getByRole("alert")).toHaveTextContent("端末へ残せませんでした");
    fireEvent.click(within(dialog).getByRole("button", { name: "好みを選ばずに閉じる" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "茜" })).toBeInTheDocument();
  });

  it.each([
    [
      "あとで選ぶ",
      (d: HTMLElement) => fireEvent.click(within(d).getByRole("button", { name: "あとで選ぶ" })),
    ],
    [
      "×",
      (d: HTMLElement) =>
        fireEvent.click(within(d).getByRole("button", { name: "好みを選ばずに閉じる" })),
    ],
    ["Escape", (d: HTMLElement) => fireEvent.keyDown(d, { key: "Escape" })],
    ["外側のクリック", (d: HTMLElement) => fireEvent.mouseDown(d.parentElement as HTMLElement)],
  ])("初回に「%s」で閉じると、飛ばした印を残して並びを変えない", async (_name, close) => {
    await renderScreen([meet({ name: "鈴" })], { firstVisit: true });
    close(await screen.findByRole("dialog", { name: "好みを選ぶ" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem("v2-meet-taste") ?? "null")).toEqual({ tags: [] });
  });

  it.each([
    [
      "あとで選ぶ",
      (d: HTMLElement) => fireEvent.click(within(d).getByRole("button", { name: "あとで選ぶ" })),
    ],
    [
      "×",
      (d: HTMLElement) =>
        fireEvent.click(within(d).getByRole("button", { name: "好みを選ばずに閉じる" })),
    ],
    ["Escape", (d: HTMLElement) => fireEvent.keyDown(d, { key: "Escape" })],
    ["外側のクリック", (d: HTMLElement) => fireEvent.mouseDown(d.parentElement as HTMLElement)],
  ])("選びなおしを「%s」で取りやめても、前に選んだ好みと並びは消えない", async (_name, close) => {
    localStorage.setItem("v2-meet-taste", JSON.stringify({ tags: ["職場"] }));
    await renderScreen([
      meet({ name: "鈴", tags: ["甘々"] }),
      meet({ name: "茜", tags: ["職場"] }),
    ]);
    expect(screen.getByRole("heading", { name: "茜" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "茜を飛ばす" }));
    fireEvent.click(await screen.findByRole("button", { name: "鈴を飛ばす" }));
    fireEvent.click(await screen.findByRole("button", { name: "好みを選びなおす" }));
    close(await screen.findByRole("dialog", { name: "好みを選ぶ" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem("v2-meet-taste") ?? "null")).toEqual({
      tags: ["職場"],
    });
    fireEvent.click(screen.getByRole("button", { name: "はじめから見る" }));
    expect(screen.getByRole("heading", { name: "茜" })).toBeInTheDocument();
  });

  it("Tab で最後の操作から先頭へ、Shift+Tab で先頭から最後へ回り、シートの外へ出ない", async () => {
    await renderScreen([meet()], { firstVisit: true });
    const dialog = await screen.findByRole("dialog", { name: "好みを選ぶ" });
    const buttons = within(dialog)
      .getAllByRole("button")
      .filter((b) => !b.hasAttribute("disabled"));
    const first = buttons[0];
    const last = buttons[buttons.length - 1];
    if (!first || !last) throw new Error("buttons not found");
    last.focus();
    fireEvent.keyDown(last, { key: "Tab" });
    expect(first).toHaveFocus();
    fireEvent.keyDown(first, { key: "Tab", shiftKey: true });
    expect(last).toHaveFocus();
  });

  it("開いた直後の Shift+Tab でもシートの外へ出ず、Escape で閉じられる", async () => {
    await renderScreen([meet()], { firstVisit: true });
    const dialog = await screen.findByRole("dialog", { name: "好みを選ぶ" });
    const buttons = within(dialog)
      .getAllByRole("button")
      .filter((b) => !b.hasAttribute("disabled"));
    const first = buttons[0];
    const last = buttons[buttons.length - 1];
    if (!first || !last) throw new Error("buttons not found");
    expect(first).toHaveFocus();
    fireEvent.keyDown(first, { key: "Tab", shiftKey: true });
    expect(last).toHaveFocus();
    fireEvent.keyDown(last, { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("保存に失敗したあと再試行で保存できたら、次に開いた時に古い理由を出さない", async () => {
    await renderScreen([meet({ name: "鈴", tags: ["甘々"] })], { firstVisit: true });
    const dialog = await screen.findByRole("dialog", { name: "好みを選ぶ" });
    restoreDeniedSetItem = denySetItem();
    fireEvent.click(within(dialog).getByRole("button", { name: "甘々" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "この好みで会う" }));
    expect(within(dialog).getByRole("alert")).toBeInTheDocument();
    restoreDeniedSetItem?.();
    restoreDeniedSetItem = undefined;
    fireEvent.click(within(dialog).getByRole("button", { name: "この好みで会う" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    fireEvent.click(await screen.findByRole("button", { name: "鈴を飛ばす" }));
    fireEvent.click(await screen.findByRole("button", { name: "好みを選びなおす" }));
    expect(within(await screen.findByRole("dialog")).queryByRole("alert")).not.toBeInTheDocument();
  });

  it("シート内で押してから背景で離しても、選択は取りやめにならない", async () => {
    await renderScreen([meet()], { firstVisit: true });
    const dialog = await screen.findByRole("dialog", { name: "好みを選ぶ" });
    fireEvent.mouseDown(
      within(dialog).getByText("選んだ札の子を先に出します。あとから変えられます。"),
    );
    fireEvent.click(dialog.parentElement as HTMLElement);
    expect(screen.getByRole("dialog", { name: "好みを選ぶ" })).toBeInTheDocument();
  });
});
