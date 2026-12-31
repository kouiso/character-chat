// 板 HomeEmpty・HomeStates の状態を 1 つずつ本物の経路で出し、板の文が全部出ることを確かめる。
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, vi } from "vitest";

import { Route as HomeRoute } from "../routes/index";
import { describeBoard } from "../test/board";

import { AppErrorState, AppNotFoundState, appRouterDefaults } from "./app-route-state";
import { AppTabBar } from "./app-tab-bar";
import { SLOW_STATE_MS } from "./screen-state";

import type { AnyRootRoute } from "@tanstack/react-router";
import type * as HomeScreenModule from "./home-screen";

const { listCharacters, listSavedConversations, listSavedGroups, pin } = vi.hoisted(() => ({
  listCharacters: vi.fn(),
  listSavedConversations: vi.fn(),
  listSavedGroups: vi.fn(),
  pin: { on: false },
}));
vi.mock("../server/characters", () => ({ listCharacters, listSavedConversations }));
vi.mock("../server/groups", () => ({ listSavedGroups }));

// 「いつもの子にする」の保存はまだ無い（#308）ので、経路はそのままで留めの印だけを差し込む
vi.mock("./home-screen", async (importOriginal) => {
  const actual = await importOriginal<typeof HomeScreenModule>();
  return {
    ...actual,
    HomeScreen: ({ hero, continuations }: Parameters<typeof actual.HomeScreen>[0]) => (
      <actual.HomeScreen hero={hero && { ...hero, pinned: pin.on }} continuations={continuations} />
    ),
  };
});

// 板の「きのう 23:48」「火曜」「月曜」が同時に成り立つ日（金曜の昼）
const NOW = new Date(2027, 0, 1, 12, 0);
const ago = (days: number, hour: number, minute = 0) =>
  new Date(2027, 0, 1 - days, hour, minute).getTime();

const child = (id: string, name: string, tag?: string) => ({
  id,
  name,
  avatar: null,
  tags: tag ? [tag] : [],
  canEdit: true,
  playCount: 0,
});
const talk = (characterId: string, updatedAt: number, lastMessage: string) => ({
  id: `talk-${characterId}`,
  characterId,
  title: "",
  createdAt: updatedAt,
  updatedAt,
  lastMessage,
});

const suzu = child("suzu", "霜月 鈴", "夜型のイラストレーター");
const sakura = child("sakura", "さくら");
const hinata = child("hinata", "ひなた", "夜勤明けの看護師");
const suzuTalk = talk("suzu", ago(1, 23, 48), "…起きてる？ 鍵、開けといた");
const sakuraTalk = talk("sakura", ago(3, 20), "また、あのカフェで");

const loaded = (characters: unknown[], conversations: unknown[], groups: unknown[] = []) => {
  listCharacters.mockResolvedValue(characters);
  listSavedConversations.mockResolvedValue(conversations);
  listSavedGroups.mockResolvedValue(groups);
};

// 下タブは実物では shellComponent が出すので、失敗や見つからないの外側に同じく置く
const withTabBar = ({ children }: { children: React.ReactNode }) => (
  <>
    {children}
    <AppTabBar />
  </>
);

const renderHome = (entry = "/", otherLoader?: () => Promise<null>) => {
  const root = createRootRoute({
    component: Outlet,
    errorComponent: AppErrorState,
    notFoundComponent: AppNotFoundState,
  });
  const home = createRoute({
    getParentRoute: (): AnyRootRoute => root,
    path: "/",
    loader: HomeRoute.options.loader,
    component: HomeRoute.options.component,
    pendingComponent: HomeRoute.options.pendingComponent,
    errorComponent: HomeRoute.options.errorComponent,
  });
  // 「ほかの画面」は自分の読み込み・失敗の形を持たない経路
  const other = createRoute({
    getParentRoute: (): AnyRootRoute => root,
    path: "/groups/$id",
    loader: otherLoader,
    component: () => null,
  });
  const router = createRouter({
    routeTree: root.addChildren([home, other]),
    history: createMemoryHistory({ initialEntries: [entry] }),
    ...appRouterDefaults,
    defaultPendingMs: 0,
    defaultPendingMinMs: 0,
    InnerWrap: withTabBar,
  });
  render(<RouterProvider router={router} />);
};

const setOnline = (online: boolean) => {
  Object.defineProperty(navigator, "onLine", { configurable: true, value: online });
  void act(() => window.dispatchEvent(new Event(online ? "online" : "offline")));
};

const heading = (name: string) => screen.findByRole("heading", { name });
const never = () => new Promise<never>(() => {});
const fail = () => Promise.reject(new Error("synthetic-failure"));

const passSlowTime = () =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(SLOW_STATE_MS);
  });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  listCharacters.mockReset();
  listSavedConversations.mockReset();
  listSavedGroups.mockReset();
  pin.on = false;
  setOnline(true);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describeBoard("HomeEmpty", {
  いつもの子がまだいない時: {
    show: async () => {
      loaded([suzu], []);
      renderHome();
      await heading("まだ、いつもの子はいません");
    },
  },
  "留めた子がいない時（話した子は 1 人だけ）": {
    show: async () => {
      loaded([hinata], [talk("hinata", ago(1, 22, 40), "おつかれさま。…また、話そうね")]);
      renderHome();
      await heading("ひなた");
    },
  },
});

describeBoard("HomeStates", {
  読み込み中: {
    show: async () => {
      listCharacters.mockImplementation(never);
      renderHome();
      await screen.findByRole("status", { name: "読み込んでいます" });
    },
  },
  読み込みが長引いた時: {
    show: async () => {
      vi.useFakeTimers();
      listCharacters.mockImplementation(never);
      renderHome();
      await passSlowTime();
    },
  },
  読めない時: {
    show: async () => {
      listCharacters.mockImplementation(fail);
      renderHome();
      await heading("ホームを読み込めませんでした");
    },
  },
  "オフライン（ホームが出ている時）": {
    show: async () => {
      pin.on = true;
      loaded([suzu, sakura], [suzuTalk, sakuraTalk]);
      renderHome();
      await heading("霜月 鈴");
      setOnline(false);
      await screen.findByText("オフラインです");
    },
  },
  "オフライン（まだ何も出ていない時）": {
    show: async () => {
      setOnline(false);
      listCharacters.mockImplementation(fail);
      renderHome();
      await heading("オフラインです");
    },
  },
  "ほかの画面：読み込みが長引いた時": {
    show: async () => {
      vi.useFakeTimers();
      renderHome("/groups/synthetic", never);
      await passSlowTime();
    },
  },
  "ほかの画面：読めない時": {
    show: async () => {
      renderHome("/groups/synthetic", fail);
      await heading("ページを読み込めませんでした");
    },
  },
  "ほかの画面：オフライン": {
    show: async () => {
      setOnline(false);
      renderHome("/groups/synthetic", fail);
      await heading("オフラインです");
    },
  },
  見つからないページ: {
    show: async () => {
      renderHome("/synthetic-unknown");
      await heading("このページが見つかりませんでした");
    },
  },
  つづきからにグループがある時: {
    show: async () => {
      pin.on = true;
      loaded(
        [suzu, sakura, hinata],
        [suzuTalk, sakuraTalk],
        [
          {
            id: "synthetic-group",
            title: "宅飲みの夜",
            updatedAt: ago(1, 21),
            speakerCharacterId: "hinata",
            lastMessage: "おつかれさまです。隣、いいですか？",
            memberIds: ["suzu", "hinata"],
          },
        ],
      );
      renderHome();
      await heading("霜月 鈴");
    },
  },
  "長い名前と長い文（絵が無い子）": {
    show: async () => {
      pin.on = true;
      loaded(
        [
          child(
            "eleonora",
            "エレオノーラ・ヴァレンティーナ",
            "週末だけ開く、路地裏の小さなバーのバーテンダー",
          ),
          sakura,
          child("yaya", "橘 夜々"),
        ],
        [
          talk(
            "eleonora",
            ago(1, 23, 48),
            "いらっしゃい。今夜はもう看板を下ろしたから、好きな席に座っていいよ。いつもの、つくろうか",
          ),
          talk(
            "sakura",
            ago(3, 20),
            "また、あのカフェで。こんどはもう少し、ゆっくり話せたらいいな",
          ),
          talk("yaya", ago(4, 20), "今夜の放送、聴いてくれた？"),
        ],
      );
      renderHome();
      await heading("エレオノーラ・ヴァレンティーナ");
    },
  },
});
