// 板 MeetList（5 状態）・MeetEmpty（11 状態）を、板の状態名で 1 つずつ出して確かめる。
// 読み込み中・読めない時は経路の状態なので、/catalog の経路の設定をそのまま使って描く。
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { Route as CatalogRoute } from "../routes/catalog";

import type { AnyRootRoute } from "@tanstack/react-router";
import type { MeetCharacter } from "../server/api-meet";

const { listMeet } = vi.hoisted(() => ({ listMeet: vi.fn() }));
vi.mock("../server/meet", () => ({ listMeet }));

const meet = (over: Partial<MeetCharacter> = {}): MeetCharacter => ({
  id: crypto.randomUUID(),
  name: "鈴",
  avatar: null,
  greeting: "こんにちは",
  tags: ["夜型のイラストレーター", "再会", "そっけない"],
  official: true,
  own: false,
  lastTalkedAt: null,
  keptAt: null,
  ...over,
});

const LONG_NAME = "エレオノーラ・ヴァレンティーナ";

const renderCatalog = async (entry = "/catalog") => {
  const root = createRootRoute({ component: () => <Outlet /> });
  const catalog = createRoute({
    getParentRoute: (): AnyRootRoute => root,
    path: "/catalog",
    validateSearch: CatalogRoute.options.validateSearch,
    loader: CatalogRoute.options.loader,
    component: CatalogRoute.options.component,
    pendingComponent: CatalogRoute.options.pendingComponent,
    errorComponent: CatalogRoute.options.errorComponent,
    pendingMs: 0,
    pendingMinMs: 0,
  });
  const others = ["/characters/$id", "/characters/new", "/chat/$id"].map((path) =>
    createRoute({
      getParentRoute: (): AnyRootRoute => root,
      path,
      component: () => <p>移動した</p>,
    }),
  );
  const router = createRouter({
    routeTree: root.addChildren([catalog, ...others]),
    history: createMemoryHistory({ initialEntries: [entry] }),
  });
  const rendered = render(<RouterProvider router={router} />);
  await waitFor(() => expect(screen.getByText("出会う")).toBeInTheDocument());
  return { ...rendered, router };
};

const renderList = async (items: MeetCharacter[]) => {
  listMeet.mockResolvedValue(items);
  const rendered = await renderCatalog("/catalog?view=list");
  await screen.findByRole("button", { name: /見たい子を選ぶ/ });
  return rendered;
};

const renderDeck = async (items: MeetCharacter[]) => {
  listMeet.mockResolvedValue(items);
  const rendered = await renderCatalog();
  await screen.findByRole("button", { name: "一覧で見る" });
  return rendered;
};

const pickWant = (label: string) => {
  fireEvent.click(screen.getByRole("button", { name: /見たい子を選ぶ/ }));
  const dialog = screen.getByRole("dialog", { name: "見たい子" });
  fireEvent.click(within(dialog).getByRole("button", { name: new RegExp(`^${label}`) }));
};

const search = (query: string) => {
  fireEvent.click(screen.getByRole("button", { name: "名前でさがす" }));
  fireEvent.change(screen.getByRole("textbox", { name: "名前でさがす" }), {
    target: { value: query },
  });
};

let online = true;
const setOnline = (value: boolean) => {
  online = value;
  act(() => {
    window.dispatchEvent(new Event(value ? "online" : "offline"));
  });
};

beforeAll(() => {
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
});

beforeEach(() => {
  online = true;
  vi.spyOn(navigator, "onLine", "get").mockImplementation(() => online);
  localStorage.setItem("v2-meet-taste", JSON.stringify({ tags: [] }));
  localStorage.setItem("v2-meet-swipe-hint", "1");
  vi.stubGlobal("fetch", async () => new Response("{}", { status: 200 }));
  listMeet.mockReset();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("板 MeetList", () => {
  it("一覧: 画面の題と札、「すべての子」、話したことがある・つくった子の印を出す", async () => {
    await renderList([
      meet({ name: "鈴", lastTalkedAt: 1 }),
      meet({ name: "茜", official: false, own: true }),
    ]);
    expect(screen.getByRole("heading", { level: 1, name: "出会う" })).toBeInTheDocument();
    expect(screen.getByText("今夜ひま？")).toBeInTheDocument();
    expect(screen.getByText("すべての子")).toBeInTheDocument();
    expect(screen.getByText("話したことがある")).toBeInTheDocument();
    expect(screen.getByText("つくった子")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "会える子" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("札で絞った時: 選んだ札の子だけになる", async () => {
    await renderList([meet({ name: "鈴" }), meet({ name: "茜", tags: ["職場"] })]);
    fireEvent.click(screen.getByRole("button", { name: "再会" }));
    expect(screen.getByRole("button", { name: "再会" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("link", { name: "鈴のプロフィール" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "茜のプロフィール" })).not.toBeInTheDocument();
  });

  it("見たい子を選ぶ時: 5 つの選択肢と、とっておいた人数を出す", async () => {
    await renderList([meet({ keptAt: 1 }), meet({ name: "茜", keptAt: 2 })]);
    fireEvent.click(screen.getByRole("button", { name: /見たい子を選ぶ/ }));
    const dialog = screen.getByRole("dialog", { name: "見たい子" });
    for (const label of [
      "すべての子",
      "公式の子",
      "つくった子",
      "話したことがある子",
      "とっておいた子",
    ])
      expect(
        within(dialog).getByRole("button", { name: new RegExp(`^${label}`) }),
      ).toBeInTheDocument();
    expect(within(dialog).getByText("2 人")).toBeInTheDocument();
  });

  it("名前でさがす時: 打った字を含む子だけを出し、やめると戻る", async () => {
    await renderList([meet({ name: "ひなた" }), meet({ name: "茜" })]);
    search("ひな");
    expect(screen.getByRole("link", { name: "ひなたのプロフィール" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "茜のプロフィール" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "さがすのをやめる" }));
    expect(screen.getByRole("link", { name: "茜のプロフィール" })).toBeInTheDocument();
  });

  it("とっておいた子だけを見る時（長い名前の子がいる）: とっておいた子と長い名前を出す", async () => {
    await renderList([meet({ name: LONG_NAME, keptAt: 1 }), meet({ name: "茜" })]);
    pickWant("とっておいた子");
    expect(screen.getByRole("button", { name: /いまはとっておいた子/ })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: `${LONG_NAME}のプロフィール` })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "茜のプロフィール" })).not.toBeInTheDocument();
  });
});

describe("板 MeetEmpty", () => {
  it("札で絞って、合う子がいない時: 絞り込みを外すと戻る", async () => {
    await renderList([meet({ name: "鈴" })]);
    fireEvent.click(screen.getByRole("button", { name: "禁断" }));
    expect(screen.getByRole("heading", { name: "見つかりませんでした" })).toBeInTheDocument();
    expect(screen.getByText("絞り込みを外すか、自分でつくれます。")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "自分でつくる" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "絞り込みを外す" }));
    expect(screen.getByRole("link", { name: "鈴のプロフィール" })).toBeInTheDocument();
  });

  it("名前でさがして、合う子がいない時: その言葉のままつくる入口を出す", async () => {
    await renderList([meet()]);
    search("司書");
    expect(
      screen.getByRole("heading", { name: "「司書」に合う子は、まだいません" }),
    ).toBeInTheDocument();
    expect(screen.getByText("この言葉のまま、つくれます。")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "「司書」のままつくる" })).toHaveAttribute(
      "href",
      `/characters/new?name=${encodeURIComponent("司書")}`,
    );
  });

  it("札で絞ったまま名前でさがす時: 名前の合う子が隠れているだけなら『まだいません』と言わない", async () => {
    await renderList([meet({ name: "鈴" })]);
    fireEvent.click(screen.getByRole("button", { name: "禁断" }));
    search("鈴");
    expect(screen.getByRole("heading", { name: "見つかりませんでした" })).toBeInTheDocument();
    expect(screen.queryByText(/まだいません/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "絞り込みを外す" }));
    expect(screen.getByRole("link", { name: "鈴のプロフィール" })).toBeInTheDocument();
  });

  it("見たい子で絞ったまま名前でさがす時: 名前の合う子が隠れているだけなら『まだいません』と言わない", async () => {
    await renderList([meet({ name: "鈴", official: true, own: false })]);
    pickWant("つくった子");
    search("鈴");
    expect(screen.getByRole("heading", { name: "見つかりませんでした" })).toBeInTheDocument();
    expect(screen.queryByText(/まだいません/)).not.toBeInTheDocument();
  });

  it("とっておいた子が、まだいない時: 1 人ずつ見るで戻る", async () => {
    await renderList([meet()]);
    pickWant("とっておいた子");
    expect(
      screen.getByRole("heading", { name: "まだ、とっておいた子はいません" }),
    ).toBeInTheDocument();
    expect(screen.getByText("1 人ずつ見ている時に、とっておけます。")).toBeInTheDocument();
    fireEvent.click(screen.getByText("1 人ずつ見る"));
    expect(await screen.findByRole("button", { name: "鈴をとっておく" })).toBeInTheDocument();
  });

  it("とっておいた子がいて札で合わない時は「まだいません」と言わない", async () => {
    await renderList([meet({ keptAt: 1 })]);
    pickWant("とっておいた子");
    fireEvent.click(screen.getByRole("button", { name: "禁断" }));
    expect(screen.getByRole("heading", { name: "見つかりませんでした" })).toBeInTheDocument();
  });

  it("読み込み中: 札と「すべての子」を出したまま、一覧の骨組みを出す", async () => {
    listMeet.mockReturnValue(new Promise(() => {}));
    await renderCatalog("/catalog?view=list");
    expect(await screen.findByRole("status", { name: "読み込んでいます" })).toBeInTheDocument();
    expect(screen.getByText("すべての子")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "再会" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "一覧で見る" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("読めない時: 一覧の形のまま知らせ、もう一度で読み直す", async () => {
    listMeet.mockRejectedValueOnce(new Error("boom"));
    listMeet.mockResolvedValue([meet({ name: "鈴" })]);
    await renderCatalog("/catalog?view=list");
    expect(await screen.findByRole("alert")).toHaveTextContent("一覧を読み込めませんでした。");
    expect(screen.getByText("すべての子")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "もう一度" }));
    expect(await screen.findByRole("link", { name: "鈴のプロフィール" })).toBeInTheDocument();
  });

  it("1 人ずつ：読み込み中: 見え方の切り替えを出したまま、カードの骨組みを出す", async () => {
    listMeet.mockReturnValue(new Promise(() => {}));
    await renderCatalog();
    expect(await screen.findByRole("status", { name: "読み込んでいます" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "1 人ずつ見る" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.queryByText("すべての子")).not.toBeInTheDocument();
  });

  it("1 人ずつ：読めない時: もう一度で読み直す", async () => {
    listMeet.mockRejectedValueOnce(new Error("boom"));
    listMeet.mockResolvedValue([meet({ name: "鈴" })]);
    await renderCatalog();
    expect(
      await screen.findByRole("heading", { name: "出会う子を読み込めませんでした" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "一覧で見る" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "もう一度" }));
    expect(await screen.findByRole("button", { name: "鈴をとっておく" })).toBeInTheDocument();
  });

  it("1 人ずつ：ひととおり会って、もう出会う子がいない時: はじめから見る・自分でつくる", async () => {
    await renderDeck([meet({ name: "鈴" })]);
    fireEvent.click(screen.getByRole("button", { name: "鈴を飛ばす" }));
    expect(
      await screen.findByRole("heading", { name: "ひととおり会いました" }),
    ).toBeInTheDocument();
    expect(screen.getByText("はじめから見るか、自分でつくれます。")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "自分でつくる" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "はじめから見る" }));
    expect(await screen.findByRole("button", { name: "鈴を飛ばす" })).toBeInTheDocument();
  });

  it("全員とっておいた後の「はじめから見る」は、とっておいた子も出し直し、とっておくと次へ進む", async () => {
    await renderDeck([meet({ name: "鈴", keptAt: 1 }), meet({ name: "茜", keptAt: 2 })]);
    fireEvent.click(screen.getByRole("button", { name: "はじめから見る" }));
    fireEvent.click(await screen.findByRole("button", { name: "鈴をとっておく" }));
    expect(await screen.findByRole("button", { name: "茜をとっておく" })).toBeInTheDocument();
  });

  it("1 人ずつ：オフラインの時: つながるまで帯を出し、戻ると消える", async () => {
    await renderDeck([meet({ name: "鈴" })]);
    setOnline(false);
    expect(await screen.findByRole("alert")).toHaveTextContent("オフラインです");
    expect(screen.getByRole("link", { name: "鈴と話す" })).toBeInTheDocument();
    setOnline(true);
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
  });

  it("オフラインの帯の「もう一度」は、サーバへ届かない間は中身を残し、届けば読み直す", async () => {
    await renderDeck([meet({ name: "鈴" })]);
    vi.stubGlobal("fetch", async () => {
      throw new TypeError("offline");
    });
    setOnline(false);
    listMeet.mockRejectedValue(new Error("offline"));
    fireEvent.click(await screen.findByRole("button", { name: "もう一度" }));
    await act(async () => {});
    expect(listMeet).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("heading", { name: "鈴" })).toBeInTheDocument();
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 200 }));
    listMeet.mockResolvedValue([meet({ name: "鈴" })]);
    fireEvent.click(screen.getByRole("button", { name: "もう一度" }));
    await waitFor(() => expect(listMeet).toHaveBeenCalledTimes(2));
  });

  it("1 人ずつ：とっておけなかった時: 帯は勝手に消えず、もう一度で送り直せる", async () => {
    const statuses = [500, 200];
    vi.stubGlobal("fetch", async () => new Response("{}", { status: statuses.shift() }));
    await renderDeck([meet({ name: "鈴" }), meet({ name: "茜" })]);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fireEvent.click(screen.getByRole("button", { name: "鈴をとっておく" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("この子をとっておけませんでした");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(screen.getByRole("alert")).toBeInTheDocument();
    vi.useRealTimers();
    fireEvent.click(screen.getByRole("button", { name: "もう一度" }));
    expect(await screen.findByText("とっておきました")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("とっておけなかった子を飛ばしたら、別の子の上に帯を残さない", async () => {
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 500 }));
    await renderDeck([meet({ name: "鈴" }), meet({ name: "茜" })]);
    fireEvent.click(screen.getByRole("button", { name: "鈴をとっておく" }));
    await screen.findByRole("alert");
    fireEvent.click(screen.getByRole("button", { name: "鈴を飛ばす" }));
    expect(await screen.findByRole("button", { name: "茜を飛ばす" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("1 人ずつ：長い名前と長いセリフ（絵が無い子）: 全部の字と頭文字の札を出す", async () => {
    const greeting =
      "いらっしゃい。…はじめてだよね。今夜はもう看板を下ろしたから、好きな席に座っていいよ";
    await renderDeck([
      meet({
        name: LONG_NAME,
        greeting,
        official: false,
        own: true,
        tags: ["週末だけ開く、路地裏の小さなバーのバーテンダー", "初対面", "そっけない", "強気"],
      }),
    ]);
    expect(screen.getByRole("heading", { name: LONG_NAME })).toBeInTheDocument();
    expect(screen.getByText("つくった子")).toBeInTheDocument();
    expect(screen.getByText("週末だけ開く、路地裏の小さなバーのバーテンダー")).toBeInTheDocument();
    expect(screen.getByText(`「${greeting}」`)).toBeInTheDocument();
    expect(screen.getByText("エ")).toBeInTheDocument();
  });
});

describe("見え方の切り替え", () => {
  it("切り替えは読み直さず、圏外で切り替えても中身が残る", async () => {
    const { router } = await renderDeck([meet({ name: "鈴" })]);
    listMeet.mockRejectedValue(new Error("offline"));
    fireEvent.click(screen.getByRole("button", { name: "一覧で見る" }));
    expect(await screen.findByRole("button", { name: /見たい子を選ぶ/ })).toBeInTheDocument();
    expect(router.state.location.search).toEqual({ view: "list" });
    fireEvent.click(screen.getByRole("button", { name: "1 人ずつ見る" }));
    expect(await screen.findByRole("button", { name: "鈴をとっておく" })).toBeInTheDocument();
    expect(listMeet).toHaveBeenCalledTimes(1);
  });
});
