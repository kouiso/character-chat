// #325: 板 Stories の 13 状態と StoryEdit の 20 状態を 1 つずつ出し、板の文が画面にそろうことを確かめる。
import { readFileSync } from "node:fs";
import path from "node:path";

import {
  createBrowserHistory,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { dismissToast } from "../lib/toast";
import { Route as EditRoute } from "../routes/stories/$id";
import { Route as ListRoute } from "../routes/stories/index";
import { failed, offline, pending, stubApi } from "../test/api-stub";
import { describeBoard } from "../test/board";
import { renderAt } from "../test/render-at";

import { StoryEditLoading } from "./story-edit-screen";
import { StoryListLoading } from "./story-list-screen";
import { ToastHost } from "./toast";

import type { RouterHistory } from "@tanstack/react-router";
import type { StoryDetailRow, StoryListRow } from "../server/api-stories";
import type { CharacterListItem } from "../server/characters";
import type { Routes } from "../test/api-stub";

const server = vi.hoisted(() => ({
  characters: [] as unknown[],
  stories: [] as unknown[],
  story: null as unknown,
  fail: false,
}));
const loaded = vi.hoisted(() => async <T,>(value: () => T) => {
  if (server.fail) throw new Error("load");
  return value();
});
vi.mock("../server/characters", () => ({ listCharacters: async () => server.characters }));
vi.mock("../server/stories", () => ({
  listStories: () => loaded(() => server.stories),
  getStory: () => loaded(() => server.story),
}));
// 伏線の欄は板に無い。自分で通信するので、板の状態の試験からは外す
vi.mock("./foreshadow-editor", () => ({ ForeshadowEditor: () => null }));

// 板の見本の「きょう」は 11月7日 土曜（CAST.md）
const NOW = new Date("2026-11-07T12:00:00+09:00");
const day = (date: string) => Date.parse(`${date}T12:00:00+09:00`);

const cast = (id: string, name: string, tag: string): CharacterListItem => ({
  id,
  name,
  avatar: null,
  tags: [tag],
  canEdit: true,
  playCount: 0,
});
const suzu = cast("suzu", "霜月 鈴", "夜型のイラストレーター");
const characters = [
  suzu,
  cast("hinata", "ひなた", "夜勤明けの看護師"),
  cast("sakura", "さくら", "カフェの店員"),
  cast("mio", "霧島 澪", "裏通りのバーの店主"),
  cast("tsumugi", "朝比奈 紬", "古書店の店主"),
  cast("rei", "氷室 玲", "取引先のプランナー"),
];

const row = (
  id: string,
  title: string,
  characterName: string | null,
  chapterCount: number,
  date: string,
): StoryListRow => ({
  id,
  title,
  characterId: characters.find((item) => item.name === characterName)?.id ?? "gone",
  characterName,
  worldview: "",
  updatedAt: day(date),
  chapterCount,
});
const alley = row("story-1", "締め切り明けの路地裏", "霜月 鈴", 3, "2026-11-03");
const detour = row("story-2", "夜勤明けの寄り道", "ひなた", 1, "2026-11-02");
const coffee = row("story-3", "帰り道の缶コーヒー", null, 2, "2026-10-12");
const supper = row("story-4", "ひとりぶんの夜食", "さくら", 0, "2026-09-02");
const fewStories = [alley, detour, coffee, supper];
const LONG_TITLE = "締め切り明けの路地裏で、傘を一本だけ持って帰った日のこと";
const manyStories = [
  row("m1", LONG_TITLE, "霜月 鈴", 12, "2026-11-03"),
  detour,
  row("m3", "日曜の夜の再放送", "霜月 鈴", 4, "2026-11-02"),
  row("m4", "終電のあとの喫茶店", "霧島 澪", 6, "2026-10-31"),
  row("m5", "閉店まぎわのカフェで、最後の一杯を待つあいだ", "さくら", 3, "2026-10-28"),
  coffee,
  row("m7", "古本屋の二階", "朝比奈 紬", 5, "2026-10-05"),
  row("m8", "休憩室の窓", "ひなた", 2, "2026-09-30"),
  row("m9", "雨の日のバス停", "氷室 玲", 8, "2026-09-21"),
  row("m10", "インクの匂い", "霜月 鈴", 1, "2026-09-14"),
  supper,
  row("m12", "屋上の鍵", "霧島 澪", 3, "2026-08-30"),
];

const chapter = (ord: number, title: string) => ({
  id: `ch${ord}`,
  ord,
  title,
  body: "",
  narration: "",
  imageKey: null,
  comicKeys: null,
  videoKey: null,
  videoTaskId: null,
  updatedAt: 0,
});
const threeChapters = [chapter(0, "画材屋の裏口で"), chapter(1, "遠回りの帰り道"), chapter(2, "")];
const twelveChapters = [
  "画材屋の裏口で",
  "遠回りの帰り道",
  "",
  "ぬるいコーヒーと、乾ききらない原稿のあいだで考えたこと",
  "日曜の夜の再放送",
  "傘を一本だけ",
  "非常階段の三段め",
  "締め切りの前の晩、鈴がはじめて弱音を吐いた話",
  "街灯の点く時間",
  "",
  "朝のインク",
  "路地の出口",
].map((title, ord) => chapter(ord, title));

const detail = (patch: Partial<StoryDetailRow> = {}): StoryDetailRow => ({
  id: "story-1",
  title: "締め切り明けの路地裏",
  characterId: "suzu",
  characterName: "霜月 鈴",
  worldview:
    "駅裏の細い路地に、鈴の行きつけの画材屋がある。締め切りが明けた日だけ、鈴は昼間に外へ出てくる。",
  createdAt: 0,
  updatedAt: 0,
  chapters: threeChapters,
  ...patch,
});

// 板の見本は下の名前だけで呼ぶ。画面はキャラの名前をそのまま入れるので、違うのは人名だけ
const PLACEHOLDER = "例: 日曜の夜だけ、鈴の部屋で古い映画を観る。";
const sample = [PLACEHOLDER];
// 板は見本の子の頭文字の札を下の名前から描く。画面は名前の 1 文字目（KIT 6.12）で、違うのは人名だけ
const INITIALS = ["澪", "紬", "玲"];
// sample で外した札は、画面の 1 文字目が出ていることをここで確かめる
const expectInitials = () => {
  for (const initial of ["霧", "朝", "氷"]) {
    expect(screen.getAllByText(initial, { selector: "[aria-hidden]" })).not.toHaveLength(0);
  }
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  // jsdom は画面送りを実装していない
  window.scrollTo = () => {};
  server.characters = characters;
  server.stories = fewStories;
  server.story = detail();
  server.fail = false;
});

afterEach(() => {
  cleanup();
  dismissToast();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const show = async (
  path: string,
  history: RouterHistory = createMemoryHistory({ initialEntries: [path] }),
) => {
  const root = createRootRoute({
    component: () => (
      <>
        <Outlet />
        <ToastHost />
      </>
    ),
  });
  // route の定義を丸ごと展開すると型が合わないので、画面に効く欄だけを移す
  const list = createRoute({
    getParentRoute: () => root,
    path: "/stories/",
    loader: ListRoute.options.loader,
    pendingComponent: ListRoute.options.pendingComponent,
    errorComponent: ListRoute.options.errorComponent,
    component: ListRoute.options.component,
  });
  const editor = createRoute({
    getParentRoute: () => root,
    path: "/stories/$id",
    loader: EditRoute.options.loader,
    pendingComponent: EditRoute.options.pendingComponent,
    errorComponent: EditRoute.options.errorComponent,
    notFoundComponent: EditRoute.options.notFoundComponent,
    component: EditRoute.options.component,
  });
  const chapterPage = createRoute({
    getParentRoute: () => root,
    path: "/stories/$id/chapters/$cid",
    component: () => <p>章の編集の画面</p>,
  });
  const router = createRouter({
    routeTree: root.addChildren([list, editor, chapterPage]),
    history,
  });
  render(<RouterProvider router={router} />);
  await act(() => router.load());
  return router;
};

// vitest は CSS を読まないので、止まっている時の見た目を見る case だけ自分で足す
const applyStyles = () => {
  const style = document.createElement("style");
  style.textContent = ["make-screen.css", "story-screen.css"]
    .map((file) => readFileSync(path.join(import.meta.dirname, file), "utf8"))
    .join("\n");
  document.head.appendChild(style);
  onTestFinished(() => {
    style.remove();
  });
};

const button = (name: string) => screen.findByRole("button", { name });
const click = async (name: string) => fireEvent.click(await button(name));
const text = (value: string) => screen.findByText(value);
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

const list = async (stories: StoryListRow[] = fewStories) => {
  server.stories = stories;
  await show("/stories");
  await button("ストーリーをつくる");
};

const newSheet = async (routes: Routes = [], title?: string) => {
  stubApi(routes);
  await list();
  await click("ストーリーをつくる");
  await screen.findByRole("dialog", { name: "新しいストーリー" });
  if (title !== undefined) type("タイトル", title);
};

const edit = async (patch: Partial<StoryDetailRow> = {}, routes: Routes = []) => {
  stubApi(routes);
  server.story = detail(patch);
  const router = await show("/stories/story-1");
  await screen.findByRole("heading", { name: "ストーリーの編集" });
  return router;
};

const openDelete = async (routes: Routes = []) => {
  await edit({}, routes);
  await click("ストーリーの操作（削除）");
  await click("ストーリーを削除");
  await screen.findByRole("alertdialog", { name: "このストーリーを削除しますか？" });
};

const moveFirstChapter = () =>
  fireEvent.keyDown(
    screen.getByRole("button", { name: "「画材屋の裏口で」をつまんで並べ替える" }),
    {
      key: "ArrowDown",
    },
  );

const failLoad = async (path: string, message: string) => {
  server.fail = true;
  await show(path);
  await text(message);
};

describeBoard("Stories", {
  ストーリーの一覧: {
    show: () => list(),
  },
  "行の「…」を開いた時": {
    show: async () => {
      await list();
      await click("「締め切り明けの路地裏」の操作（編集・削除）");
      await screen.findByRole("dialog", { name: "締め切り明けの路地裏" });
      await button("編集");
      await button("削除");
    },
  },
  新しいストーリー: {
    show: async () => {
      await newSheet([], "日曜の夜の再放送");
      expectInitials();
    },
    sample: INITIALS,
  },
  タイトルが空の時: {
    show: async () => {
      await newSheet();
      await text("タイトルを入れると、つくれます。");
      expect(screen.getByRole("button", { name: "つくる" })).toBeDisabled();
    },
  },
  つくっている間: {
    show: async () => {
      await newSheet([["POST /api/stories", pending]], "日曜の夜の再放送");
      await click("つくる");
      expect(await button("つくっています")).toBeDisabled();
    },
  },
  つくれなかった時: {
    show: async () => {
      await newSheet([["POST /api/stories", failed()]], "日曜の夜の再放送");
      await click("つくる");
      await button("もう一度");
      expect(screen.getByLabelText("タイトル")).toHaveValue("日曜の夜の再放送");
    },
  },
  ストーリーがまだ無い時: {
    show: async () => {
      await list([]);
      await text("まだ、ストーリーはありません");
    },
  },
  "たくさんある時・長い題": {
    show: async () => {
      await list(manyStories);
      expectInitials();
    },
    sample: INITIALS,
  },
  読み込んでいる間: {
    show: async () => {
      await renderAt(<StoryListLoading />, "/stories", ["/create"]);
      await screen.findByRole("status", { name: "読み込んでいます" });
    },
  },
  読み込みが長引いた時: {
    show: async () => {
      // 描いた後に偽の時計へ替えると、5 秒の timer が本物のまま残る
      vi.useFakeTimers();
      await act(async () => {
        void renderAt(<StoryListLoading />, "/stories", ["/create"]);
        await vi.advanceTimersByTimeAsync(100);
      });
      await act(() => vi.advanceTimersByTimeAsync(5000));
      screen.getByText("時間がかかっています。");
    },
  },
  読み込めない時: {
    show: () => failLoad("/stories", "ストーリーを読み込めませんでした。"),
  },
  オフラインの時: {
    show: async () => {
      vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
      stubApi([["GET /api", offline]]);
      await failLoad("/stories", "オフラインです。");
    },
  },
  ストーリーを削除したあと: {
    show: async () => {
      stubApi([["DELETE /api/stories/story-1", { ok: true }]]);
      await list();
      await click("「締め切り明けの路地裏」の操作（編集・削除）");
      await click("削除");
      server.stories = [detour, coffee, supper];
      await click("削除する");
      await text("ストーリーを削除しました");
      await waitFor(() => expect(screen.queryByText("締め切り明けの路地裏")).toBeNull());
    },
  },
});

describeBoard("StoryEdit", {
  ストーリーの編集: {
    show: async () => {
      await edit();
      // 板の見本は下の名前で呼ぶ。sample で外した分をここで確かめる
      expect(screen.getByLabelText("あらすじ")).toHaveAttribute(
        "placeholder",
        "例: 日曜の夜だけ、霜月 鈴の部屋で古い映画を観る。",
      );
    },
    sample,
  },
  "右上の「…」を開いた時": {
    show: async () => {
      await edit();
      await click("ストーリーの操作（削除）");
      await screen.findByRole("dialog", { name: "締め切り明けの路地裏" });
      await button("ストーリーを削除");
    },
    sample,
  },
  "つくったばかりの時（章もあらすじもまだ無い）": {
    show: async () => {
      await edit({ title: "日曜の夜の再放送", worldview: "", chapters: [] });
    },
    sample,
  },
  "章が多い時・長い題": {
    show: async () => {
      await edit({ title: LONG_TITLE, chapters: twelveChapters });
    },
  },
  あらすじが長すぎる時: {
    show: async () => {
      await edit();
      type("あらすじ", "あ".repeat(2035));
      await text("2,035 / 2,000");
    },
    sample,
  },
  "保存している間（章を足す・並べ替えは止まる）": {
    show: async () => {
      applyStyles();
      await edit({}, [["PUT /api/stories/story-1", pending]]);
      type("タイトル", "締め切り明けの路地裏の続き");
      await click("保存");
      expect(await button("保存しています")).toBeDisabled();
      const read = screen.getByRole("link", { name: "読む" });
      expect(read).toHaveAttribute("aria-disabled", "true");
      await act(async () => void fireEvent.click(read));
      expect(getComputedStyle(read).color).toBe("var(--color-text-sub)");
      const add = getComputedStyle(screen.getByRole("button", { name: "章を足す" }));
      expect(add.color).toBe("var(--color-text-sub)");
      expect(add.background).toBe("var(--color-surface-to)");
      expect(add.boxShadow).toBe("none");
      expect(add.padding).toBe("0 var(--space-5)");
      // 板の背景は直す前の画面なので、題を見本の値へ戻してから文をそろえる
      type("タイトル", "締め切り明けの路地裏");
      // 保存の間は章を足すことも並べ替えることもできない
      expect(screen.getByRole("button", { name: "章を足す" })).toBeDisabled();
      expect(
        screen.getByRole("button", { name: "「画材屋の裏口で」をつまんで並べ替える" }),
      ).toHaveAttribute("aria-disabled", "true");
    },
  },
  章を足している間: {
    show: async () => {
      await edit({}, [["POST /api/stories/story-1/chapters", pending]]);
      applyStyles();
      await click("章を足す");
      const add = await button("章を足しています");
      expect(add).toBeDisabled();
      // 地はグラデーションのまま、字だけ控えめの色
      expect(getComputedStyle(add).color).toBe("var(--color-text-sub)");
      expect(getComputedStyle(add).background).toBe("var(--gradient-press)");
    },
    sample,
  },
  保存できた時: {
    show: async () => {
      await edit({}, [["PUT /api/stories/story-1", { ok: true }]]);
      await click("保存");
      await text("保存しました");
    },
  },
  章を足せなかった時: {
    show: async () => {
      await edit({}, [["POST /api/stories/story-1/chapters", failed()]]);
      await click("章を足す");
      await button("もう一度 章を足す");
    },
  },
  章の順番を変えられなかった時: {
    show: async () => {
      await edit({}, [["POST /api/stories/story-1/chapters/reorder", failed()]]);
      moveFirstChapter();
      await button("もう一度 並べ替える");
      expect(screen.getByRole("link", { name: "第1章「画材屋の裏口で」を編集" })).toBeVisible();
    },
  },
  タイトルが空のまま保存した時: {
    show: async () => {
      await edit();
      type("タイトル", "");
      await click("保存");
      await text("タイトルを入れてください。");
      expect(screen.getByLabelText("タイトル")).toHaveAccessibleDescription(
        "タイトルを入れてください。",
      );
    },
  },
  保存できなかった時: {
    show: async () => {
      await edit({}, [["PUT /api/stories/story-1", failed()]]);
      await click("保存");
      await text("ストーリーを保存できませんでした。");
      expect(screen.getByLabelText("タイトル")).toHaveValue("締め切り明けの路地裏");
    },
  },
  ストーリーを削除する前の確かめ: {
    show: () => openDelete(),
    sample,
  },
  ストーリーを削除している間: {
    show: async () => {
      await openDelete([["DELETE /api/stories/story-1", pending]]);
      await click("削除する");
      expect(await button("削除しています")).toBeDisabled();
    },
  },
  ストーリーを削除できなかった時: {
    show: async () => {
      await openDelete([["DELETE /api/stories/story-1", failed()]]);
      await click("削除する");
      await text("ストーリーを削除できませんでした。");
    },
  },
  保存せずに戻ろうとした時の確かめ: {
    show: async () => {
      await edit();
      type("タイトル", "締め切り明けの路地裏の続き");
      fireEvent.click(screen.getByRole("link", { name: "戻る" }));
      await screen.findByRole("alertdialog", { name: "保存せずに閉じますか？" });
      // 板の背景は直す前の画面なので、題を見本の値へ戻してから文をそろえる
      type("タイトル", "締め切り明けの路地裏");
    },
    sample,
  },
  登場する子が削除された時: {
    show: async () => {
      await edit({
        title: "帰り道の缶コーヒー",
        characterName: null,
        chapters: threeChapters.slice(0, 2),
      });
    },
  },
  読み込んでいる間: {
    show: async () => {
      await renderAt(<StoryEditLoading />, "/stories/story-1", ["/stories"]);
      await screen.findByRole("status", { name: "読み込んでいます" });
    },
  },
  読み込めない時: {
    show: () => failLoad("/stories/story-1", "ストーリーを読み込めませんでした。"),
  },
  ストーリーが見つからない時: {
    show: async () => {
      server.story = null;
      await show("/stories/story-1");
      await text("このストーリーが見つかりませんでした");
      expect(screen.getByRole("link", { name: "一覧へ" })).toHaveAttribute("href", "/stories");
    },
  },
});

// disabled が画面に出る前の二度押しは、送る側の守りだけが止める
describe("同じ描画の間の二度押し", () => {
  const pressTwice = async (name: string) => {
    const target = await button(name);
    await act(async () => {
      fireEvent.click(target);
      fireEvent.click(target);
    });
  };
  const sent = (fetchMock: ReturnType<typeof stubApi>) =>
    fetchMock.mock.calls.filter(([, init]) => init?.method && init.method !== "GET").length;

  it.each([
    ["保存", "PUT /api/stories/story-1"],
    ["章を足す", "POST /api/stories/story-1/chapters"],
  ])("「%s」の送信は 1 回", async (name, route) => {
    const fetchMock = stubApi([[route, pending]]);
    await show("/stories/story-1");
    await pressTwice(name);
    expect(sent(fetchMock)).toBe(1);
  });

  it("「つくる」の送信は 1 回", async () => {
    const fetchMock = stubApi([["POST /api/stories", pending]]);
    await list();
    await click("ストーリーをつくる");
    type("タイトル", "日曜の夜の再放送");
    await pressTwice("つくる");
    expect(sent(fetchMock)).toBe(1);
  });
});

// 送っている内容を「消えます」と言わない。保存が済むまで待ち、残った変更がある時だけ確かめる
describe("保存している間に移ろうとした時", () => {
  const FIRST_CHAPTER = "第1章「画材屋の裏口で」を編集";
  const start = async () => {
    let answer: (res: Response) => void = () => {};
    const router = await edit({}, [
      ["PUT /api/stories/story-1", () => new Promise<Response>((resolve) => (answer = resolve))],
    ]);
    type("あらすじ", "書き足した文");
    await click("保存");
    await button("保存しています");
    return { router, finish: (res: Response) => act(async () => answer(res)) };
  };
  const press = (name: string) =>
    act(async () => void fireEvent.click(screen.getByRole("link", { name })));
  const saved = () => Response.json({ ok: true });
  const confirm = () => screen.queryByRole("alertdialog", { name: "保存せずに閉じますか？" });

  it.each([
    ["章の行", FIRST_CHAPTER, "/stories/story-1/chapters/ch0"],
    ["戻る", "戻る", "/stories"],
  ])("%s: 確かめを出さず、保存が済んでから移る", async (_, name, to) => {
    const { router, finish } = await start();
    await press(name);
    expect(confirm()).toBeNull();
    expect(router.state.location.pathname).toBe("/stories/story-1");
    await finish(saved());
    await waitFor(() => expect(router.state.location.pathname).toBe(to));
    expect(confirm()).toBeNull();
    expect(screen.getByText("保存しました")).toBeVisible();
  });

  it("端末の戻る: 確かめを出さず、保存が済んでから移る", async () => {
    let answer: (res: Response) => void = () => {};
    stubApi([
      ["PUT /api/stories/story-1", () => new Promise<Response>((resolve) => (answer = resolve))],
    ]);
    // 端末の戻るを止められるのはブラウザの履歴だけ
    window.history.replaceState({}, "", "/stories");
    const history = createBrowserHistory();
    onTestFinished(() => history.destroy());
    const router = await show("/stories", history);
    await act(() => router.navigate({ href: "/stories/story-1" }));
    await screen.findByRole("heading", { name: "ストーリーの編集" });
    type("あらすじ", "書き足した文");
    await click("保存");
    await button("保存しています");
    await act(async () => {
      const popped = new Promise((resolve) => {
        window.addEventListener("popstate", resolve, { once: true });
      });
      router.history.back();
      await popped;
    });
    expect(confirm()).toBeNull();
    expect(screen.getByRole("heading", { name: "ストーリーの編集" })).toBeVisible();
    await act(async () => answer(saved()));
    await button("ストーリーをつくる");
    expect(confirm()).toBeNull();
  });

  it("続けて押したら、最後に押した先へ 1 回だけ移る", async () => {
    const { router, finish } = await start();
    const before = router.history.length;
    await press("戻る");
    await press(FIRST_CHAPTER);
    await press(FIRST_CHAPTER);
    await finish(saved());
    await text("章の編集の画面");
    expect(router.history.length).toBe(before + 1);
  });

  it("保存できなかった時は、移らずに確かめる", async () => {
    const { router, finish } = await start();
    await press(FIRST_CHAPTER);
    await finish(Response.json({ message: "失敗" }, { status: 500 }));
    await waitFor(() => expect(confirm()).toBeVisible());
    expect(router.state.location.pathname).toBe("/stories/story-1");
    await click("編集に戻る");
    expect(screen.getByLabelText("あらすじ")).toHaveValue("書き足した文");
  });

  it("送っている間に打ち足した時は、保存の後に確かめる", async () => {
    const { finish } = await start();
    type("あらすじ", "書き足した文と続き");
    await press("戻る");
    expect(confirm()).toBeNull();
    await finish(saved());
    await waitFor(() => expect(confirm()).toBeVisible());
  });
});
