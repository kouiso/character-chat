// 板 MeetList（5 状態）・MeetEmpty（11 状態）の文を板から直接読み、全部の状態を画面に出して突き合わせる。
// 見本の子は板の値にそろえ、文の判定から外す語（sample）を作らない。
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, expect, vi } from "vitest";

import { Route as CatalogRoute } from "../routes/catalog";
import { offline, failed, stubApi } from "../test/api-stub";
import { describeBoard } from "../test/board";
import { AppTabBar } from "./app-tab-bar";

import type { AnyRootRoute } from "@tanstack/react-router";
import type { MeetCharacter } from "../server/api-meet";

const { listMeet } = vi.hoisted(() => ({ listMeet: vi.fn() }));
vi.mock("../server/meet", () => ({ listMeet }));

const meet = (over: Partial<MeetCharacter> & Pick<MeetCharacter, "name">): MeetCharacter => ({
  id: crypto.randomUUID(),
  avatar: null,
  greeting: "こんにちは",
  tags: [],
  official: true,
  own: false,
  lastTalkedAt: null,
  keptAt: null,
  ...over,
});

const hinata = (over: Partial<MeetCharacter> = {}) =>
  meet({
    name: "ひなた",
    avatar: "hinata.jpg",
    greeting: "夜勤明けです。少し付き合って？",
    tags: ["夜勤明けの看護師", "初対面", "甘々"],
    lastTalkedAt: 1,
    ...over,
  });

const suzu = (over: Partial<MeetCharacter> = {}) =>
  meet({
    name: "霜月 鈴",
    avatar: "suzu.jpg",
    tags: ["夜型のイラストレーター", "再会", "そっけない"],
    lastTalkedAt: 1,
    ...over,
  });

const sakura = () =>
  meet({
    name: "さくら",
    avatar: "sakura.jpg",
    tags: ["カフェの店員", "再会"],
    official: false,
    own: true,
  });

const rei = () => meet({ name: "氷室 玲", tags: ["取引先のプランナー", "職場"] });
const tsumugi = () => meet({ name: "朝比奈 紬", tags: ["古書店の店主", "再会"] });
const yoyo = () => meet({ name: "橘 夜々", tags: ["深夜ラジオのパーソナリティ", "初対面"] });

const everyone = () => [hinata(), suzu(), sakura(), rei(), tsumugi(), yoyo()];

const LONG_NAME = "エレオノーラ・ヴァレンティーナ";
const LONG_ROLE = "週末だけ開く、路地裏の小さなバーのバーテンダー";

const eleonora = (over: Partial<MeetCharacter> = {}) =>
  meet({
    name: LONG_NAME,
    greeting:
      "いらっしゃい。…はじめてだよね。今夜はもう看板を下ろしたから、好きな席に座っていいよ",
    tags: [LONG_ROLE, "初対面", "そっけない", "強気"],
    official: false,
    own: true,
    ...over,
  });

// 下タブは本番では __root の shell が出すので、板の文をそろえるために一緒に描く
const renderCatalog = async (entry: string) => {
  const root = createRootRoute({
    component: () => (
      <>
        <Outlet />
        <AppTabBar />
      </>
    ),
  });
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
  render(<RouterProvider router={router} />);
  await waitFor(() => expect(screen.getByText("今夜ひま？")).toBeInTheDocument());
};

const renderList = async (items: MeetCharacter[]) => {
  listMeet.mockResolvedValue(items);
  await renderCatalog("/catalog?view=list");
  await screen.findByRole("button", { name: /見たい子を選ぶ/ });
};

const renderDeck = async (item: MeetCharacter) => {
  listMeet.mockResolvedValue([item]);
  await renderCatalog("/catalog");
  await screen.findByRole("button", { name: `${item.name}をとっておく` });
};

const openWant = () => fireEvent.click(screen.getByRole("button", { name: /見たい子を選ぶ/ }));

const pickWant = (label: string) => {
  openWant();
  const dialog = screen.getByRole("dialog", { name: "見たい子" });
  fireEvent.click(within(dialog).getByRole("button", { name: new RegExp(`^${label}`) }));
};

const search = (query: string) => {
  fireEvent.click(screen.getByRole("button", { name: "名前でさがす" }));
  fireEvent.change(screen.getByRole("textbox", { name: "名前でさがす" }), {
    target: { value: query },
  });
};

const tileNames = () =>
  screen
    .queryAllByRole("link", { name: /のプロフィール$/ })
    .map((link) => link.getAttribute("aria-label")?.replace("のプロフィール", ""));

let online = true;

beforeAll(() => {
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
});

beforeEach(() => {
  online = true;
  vi.spyOn(navigator, "onLine", "get").mockImplementation(() => online);
  localStorage.setItem("v2-meet-taste", JSON.stringify({ tags: [] }));
  localStorage.setItem("v2-meet-swipe-hint", "1");
  stubApi([]);
  listMeet.mockReset();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describeBoard("MeetList", {
  一覧: {
    show: async () => {
      await renderList(everyone());
      expect(tileNames()).toEqual([
        "ひなた",
        "霜月 鈴",
        "さくら",
        "氷室 玲",
        "朝比奈 紬",
        "橘 夜々",
      ]);
    },
  },
  札で絞った時: {
    show: async () => {
      await renderList(everyone());
      fireEvent.click(screen.getByRole("button", { name: "再会" }));
      expect(screen.getByRole("button", { name: "再会" })).toHaveAttribute("aria-pressed", "true");
      expect(tileNames()).toEqual(["霜月 鈴", "さくら", "朝比奈 紬"]);
    },
  },
  見たい子を選ぶ時: {
    show: async () => {
      await renderList([
        hinata({ keptAt: 1 }),
        suzu({ keptAt: 2 }),
        sakura(),
        rei(),
        tsumugi(),
        yoyo(),
      ]);
      openWant();
      expect(screen.getByRole("dialog", { name: "見たい子" })).toBeInTheDocument();
    },
  },
  名前でさがす時: {
    show: async () => {
      await renderList(everyone());
      search("ひな");
      expect(tileNames()).toEqual(["ひなた"]);
    },
  },
  "とっておいた子だけを見る時（長い名前の子がいる）": {
    show: async () => {
      await renderList([hinata({ keptAt: 1 }), suzu(), eleonora({ keptAt: 2 })]);
      pickWant("とっておいた子");
      expect(tileNames()).toEqual(["ひなた", LONG_NAME]);
    },
  },
});

describeBoard("MeetEmpty", {
  "札で絞って、合う子がいない時": {
    show: async () => {
      await renderList([hinata()]);
      fireEvent.click(screen.getByRole("button", { name: "禁断" }));
      expect(tileNames()).toEqual([]);
    },
  },
  "名前でさがして、合う子がいない時": {
    show: async () => {
      await renderList(everyone());
      search("司書");
      expect(tileNames()).toEqual([]);
    },
  },
  "とっておいた子が、まだいない時": {
    show: async () => {
      await renderList(everyone());
      pickWant("とっておいた子");
      expect(tileNames()).toEqual([]);
    },
  },
  読み込み中: {
    show: async () => {
      listMeet.mockReturnValue(new Promise(() => {}));
      await renderCatalog("/catalog?view=list");
      await screen.findByRole("status", { name: "読み込んでいます" });
    },
  },
  読めない時: {
    show: async () => {
      listMeet.mockRejectedValue(new Error("500"));
      await renderCatalog("/catalog?view=list");
      await screen.findByRole("alert");
    },
  },
  "1 人ずつ：読み込み中": {
    show: async () => {
      listMeet.mockReturnValue(new Promise(() => {}));
      await renderCatalog("/catalog");
      await screen.findByRole("status", { name: "読み込んでいます" });
      expect(screen.queryByRole("button", { name: "再会" })).not.toBeInTheDocument();
    },
  },
  "1 人ずつ：読めない時": {
    show: async () => {
      listMeet.mockRejectedValue(new Error("500"));
      await renderCatalog("/catalog");
      await screen.findByRole("alert");
    },
  },
  "1 人ずつ：ひととおり会って、もう出会う子がいない時": {
    show: async () => {
      listMeet.mockResolvedValue([hinata({ keptAt: 1 })]);
      await renderCatalog("/catalog");
      await screen.findByRole("heading", { name: "ひととおり会いました" });
    },
  },
  "1 人ずつ：オフラインの時": {
    show: async () => {
      await renderDeck(hinata());
      stubApi([["GET /api/health", offline]]);
      online = false;
      act(() => {
        window.dispatchEvent(new Event("offline"));
      });
      await screen.findByRole("alert");
    },
  },
  "1 人ずつ：とっておけなかった時": {
    show: async () => {
      stubApi([["PUT /api/characters/", failed(500)]]);
      await renderDeck(hinata());
      fireEvent.click(screen.getByRole("button", { name: "ひなたをとっておく" }));
      await screen.findByRole("alert");
    },
  },
  "1 人ずつ：長い名前と長いセリフ（絵が無い子）": {
    show: async () => {
      await renderDeck(eleonora());
      expect(screen.getByRole("heading", { name: LONG_NAME })).toBeInTheDocument();
      expect(document.querySelector(".v2-meet-hero img")).toBeNull();
    },
  },
});
