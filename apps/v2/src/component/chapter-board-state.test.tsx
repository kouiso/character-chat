// #326: 板 ChapterEdit の 32 状態を、板の状態名で 1 つずつ出して板の文と突き合わせる。
// 読み込み中と失敗の頭は経路の状態から出るので、部品を直に描かず実際のルート定義を組む。
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, vi } from "vitest";

import { dismissToast } from "../lib/toast";
import { Route as ChapterRoute } from "../routes/stories/$id_/chapters/$cid";
import { failed, pending, stubApi } from "../test/api-stub";
import { describeBoard } from "../test/board";

import { ToastHost } from "./toast";

import type { Routes } from "../test/api-stub";
import type { ChapterRow, StoryDetailRow } from "../server/api-stories";
import type { AnyRootRoute } from "@tanstack/react-router";

const server = vi.hoisted(() => ({ story: null as unknown, load: "ok" as "ok" | "fail" | "wait" }));
vi.mock("../server/stories", () => ({
  getStory: () => {
    if (server.load === "fail") return Promise.reject(new Error("load"));
    if (server.load === "wait") return new Promise(() => {});
    return Promise.resolve(server.story);
  },
}));

// 板の見本。本文は字数（217）だけが画面の文に出る
const STORY_TITLE = "締め切り明けの路地裏";
const TITLE = "遠回りの帰り道";
const BODY = "あ".repeat(217);
const NARRATION = "紙袋ふたつぶんのインクと紙。鈴は軽いほうだけを持って、先に歩きだした。";

const chapter = (patch: Partial<ChapterRow> = {}): ChapterRow => ({
  id: "now",
  ord: 1,
  title: TITLE,
  body: BODY,
  narration: NARRATION,
  imageKey: "images/a.png",
  comicKeys: JSON.stringify(["images/1.png", "images/2.png", "images/3.png", "images/4.png"]),
  videoKey: "videos/a.mp4",
  videoTaskId: null,
  updatedAt: 0,
  ...patch,
});
const NOTHING = { imageKey: null, comicKeys: null, videoKey: null };

// number は開く章の番号。それより前の章は中身を見ないので数だけ合わせる
const story = (
  patch: Partial<ChapterRow> = {},
  rest: Partial<StoryDetailRow> = {},
  number = 2,
) => ({
  id: "story-1",
  title: STORY_TITLE,
  characterId: "char-1",
  characterName: "鈴",
  worldview: "",
  createdAt: 0,
  updatedAt: 0,
  chapters: [
    ...Array.from({ length: number - 1 }, (_, ord) => chapter({ id: `before-${ord}`, ord })),
    chapter({ ord: number - 1, ...patch }),
  ],
  ...rest,
});

const URL_BASE = "/api/stories/story-1/chapters/now";

beforeEach(() => {
  window.scrollTo = () => {};
  server.story = story();
  server.load = "ok";
  stubApi([]);
});

afterEach(() => {
  cleanup();
  dismissToast();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const open = async (cid = "now") => {
  const root = createRootRoute({
    component: () => (
      <>
        <Outlet />
        <ToastHost />
      </>
    ),
  });
  const away = createRoute({
    getParentRoute: (): AnyRootRoute => root,
    path: "/stories/$id",
    component: () => <p>移った先</p>,
  });
  const character = createRoute({
    getParentRoute: (): AnyRootRoute => root,
    path: "/characters/$id",
    component: () => <p>移った先</p>,
  });
  // 生成される routeTree と同じ形で差し込む（親の下に入れ子にしない）
  Object.assign(ChapterRoute.options, {
    id: "/stories/$id_/chapters/$cid",
    path: "/stories/$id/chapters/$cid",
    getParentRoute: (): AnyRootRoute => root,
  });
  const history = createMemoryHistory({ initialEntries: ["/"] });
  // 章の行から来た時と同じく、頭の「第N章」と題を持たせる
  history.replace(`/stories/story-1/chapters/${cid}`, {
    chapterHead: { number: 2, storyTitle: STORY_TITLE },
  });
  const router = createRouter({
    routeTree: root.addChildren([ChapterRoute, away, character]),
    history,
  });
  render(<RouterProvider router={router} />);
  await act(async () => {
    void router.load();
    await Promise.resolve();
  });
};

const text = (value: string | RegExp) => screen.findByText(value);
const button = (name: string | RegExp) => screen.findByRole("button", { name });
const press = async (name: string | RegExp) => {
  const target = await button(name);
  await act(async () => {
    fireEvent.click(target);
  });
};
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByRole("textbox", { name: label }), { target: { value } });
const ready = () => text("挿絵・4コマ・クリップ");

// 章を開き、挿絵の欄が出るまで待つ
const show = async (patch: Partial<ChapterRow> = {}, routes: Routes = []) => {
  server.story = story(patch);
  stubApi(routes);
  await open();
  await ready();
};

const back = async () => {
  await act(async () => {
    fireEvent.click(screen.getByRole("link", { name: "戻る" }));
  });
};

const confirmDelete = async (routes: Routes = []) => {
  await show({}, routes);
  await press("章の操作（削除）");
  await press("章を削除");
  await screen.findByRole("alertdialog", { name: "この章を削除しますか？" });
};

// 描く要求を返さないまま、止める・長引くの手前まで進める
const draw = async (name: string, patch: Partial<ChapterRow>, routes: Routes) => {
  await show(patch, routes);
  await press(name);
};

const failDrawing = async (name: string, patch: Partial<ChapterRow>, message: string) => {
  await draw(name, patch, [[`POST ${URL_BASE}`, failed(502)]]);
  await text(message);
};

const breakThumbnail = async (name: string, selector: string, message: string) => {
  await show();
  const thumb = await button(name);
  await act(async () => {
    fireEvent.error(thumb.querySelector(selector) ?? thumb);
  });
  await text(message);
};

describeBoard("ChapterEdit", {
  章の編集: {
    show: async () => {
      await show();
      await button("挿絵を大きく見る");
    },
  },
  "右上の「…」を開いた時": {
    show: async () => {
      await show();
      await press("章の操作（削除）");
      await screen.findByRole("dialog", { name: `第2章 ${TITLE}` });
    },
  },
  足したばかりの章: {
    show: async () => {
      server.story = story({ ...NOTHING, title: "", body: "", narration: "" }, {}, 4);
      await open();
      await text("本文を書いて保存すると、描けます。");
    },
  },
  "本文を保存したあと（まだ何も描いていない）": {
    show: async () => {
      await show(NOTHING);
      await text("先に挿絵を描くと、つくれます。");
    },
  },
  長い題の時: {
    show: async () => {
      const long = "締め切り明けの路地裏で、傘を一本だけ持って帰った日のこと";
      server.story = story(
        { title: "ぬるいコーヒーと、乾ききらない原稿のあいだで考えたこと" },
        { title: long },
        12,
      );
      await open();
      await text(long);
    },
  },
  本文が長すぎる時: {
    show: async () => {
      await show();
      type("本文", "あ".repeat(10_027));
      await text("10,027 / 10,000");
    },
  },
  挿絵を描いている間: {
    show: async () => {
      await draw("挿絵を描く", NOTHING, [[`POST ${URL_BASE}/illustration`, pending]]);
      await text("描いています");
    },
  },
  "4コマを描いている間": {
    show: async () => {
      await draw("4コマを描く", { comicKeys: null, videoKey: null }, [
        [`POST ${URL_BASE}/comic`, pending],
      ]);
      await text("描いています");
    },
  },
  クリップをつくっている間: {
    show: async () => {
      await draw("クリップをつくる", { videoKey: null }, [
        [`POST ${URL_BASE}/video`, { status: "processing" }],
        [`GET ${URL_BASE}/video`, pending],
      ]);
      await text("つくっています");
    },
  },
  描くのが長引いている時: {
    show: async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      await draw("挿絵を描く", NOTHING, [[`POST ${URL_BASE}/illustration`, pending]]);
      await act(() => vi.advanceTimersByTimeAsync(20_000));
      await text("まだ描いています");
    },
  },
  挿絵を描くのを止めた時: {
    show: async () => {
      await draw("挿絵を描く", NOTHING, [
        [`POST ${URL_BASE}/illustration`, pending],
        [`DELETE ${URL_BASE}/illustration`, { ok: true }],
      ]);
      await press("挿絵を描くのを止める");
      await text("止めました");
    },
  },
  描き直している間: {
    show: async () => {
      await draw("挿絵を描き直す", {}, [[`POST ${URL_BASE}/illustration`, pending]]);
      await text("描き直しています");
    },
  },
  挿絵を描けなかった時: {
    show: () => failDrawing("挿絵を描く", NOTHING, "挿絵を描けませんでした。"),
  },
  "4コマを描けなかった時": {
    show: () => failDrawing("4コマを描く", NOTHING, "4コマを描けませんでした。"),
  },
  クリップをつくれなかった時: {
    show: () =>
      failDrawing("クリップをつくる", { videoKey: null }, "クリップをつくれませんでした。"),
  },
  描き直せなかった時: {
    show: () => failDrawing("挿絵を描き直す", {}, "挿絵を描き直せませんでした。"),
  },
  挿絵を読み込めなかった時: {
    show: () => breakThumbnail("挿絵を大きく見る", "img", "挿絵を読み込めませんでした。"),
  },
  クリップを読み込めなかった時: {
    show: () =>
      breakThumbnail("クリップを再生する", "video", "クリップを読み込めませんでした。"),
  },
  "4コマの 1 コマを描けなかった時": {
    show: async () => {
      await show({ comicKeys: JSON.stringify(["a", "b", null, "d"]) });
      await text("3 コマめを描けませんでした。");
    },
  },
  "この子の「絵の見た目」が空の時": {
    show: async () => {
      await draw("挿絵を描く", NOTHING, [[`POST ${URL_BASE}/illustration`, failed(422)]]);
      await text("挿絵と4コマを描けません。");
    },
  },
  登場する子が削除された時: {
    show: async () => {
      server.story = story({}, { characterName: null });
      await open();
      await text("この子は削除されているので、新しくは描けません。");
    },
  },
  保存していない変更がある時: {
    show: async () => {
      await show();
      type("章タイトル", "雨の帰り道");
      await text("保存していない変更があります。");
    },
  },
  保存している間: {
    show: async () => {
      await show({}, [[`PUT ${URL_BASE}`, pending]]);
      await press("章を保存");
      await button("保存しています");
    },
  },
  保存できた時: {
    show: async () => {
      await show({}, [[`PUT ${URL_BASE}`, { ok: true }]]);
      await press("章を保存");
      await text("章を保存しました");
    },
  },
  保存できなかった時: {
    show: async () => {
      await show({}, [[`PUT ${URL_BASE}`, failed()]]);
      await press("章を保存");
      await text("章を保存できませんでした。");
    },
  },
  章を削除する前の確かめ: {
    show: () => confirmDelete(),
  },
  章を削除している間: {
    show: async () => {
      await confirmDelete([[`DELETE ${URL_BASE}`, pending]]);
      await press("削除する");
      await button("削除しています");
    },
  },
  章を削除できなかった時: {
    show: async () => {
      await confirmDelete([[`DELETE ${URL_BASE}`, failed()]]);
      await press("削除する");
      await text("章を削除できませんでした。");
    },
  },
  保存せずに戻ろうとした時の確かめ: {
    show: async () => {
      // 板は打ち替えたあとの題と字数を出すので、保存してある題だけ別にする
      await show({ title: "帰り道" });
      type("章タイトル", TITLE);
      await back();
      await text("保存せずに閉じますか？");
    },
  },
  読み込んでいる間: {
    show: async () => {
      server.load = "wait";
      vi.useFakeTimers({ shouldAdvanceTime: true });
      await open();
      await act(() => vi.advanceTimersByTimeAsync(1500));
      await screen.findByRole("status", { name: "読み込んでいます" });
    },
  },
  読み込めない時: {
    show: async () => {
      server.load = "fail";
      await open();
      await text("章を読み込めませんでした。");
    },
  },
  章が見つからない時: {
    show: async () => {
      await open("gone");
      await text("この章が見つかりませんでした");
    },
  },
});
