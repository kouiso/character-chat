// プロフィールから移って戻った時。読み込み直しのある本物の道で、札と履歴を確かめる。
import {
  createBrowserHistory,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { characterContentSchema } from "@v2/db/character-version";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { dismissToast } from "../lib/toast";
import { stubApi } from "../test/api-stub";

import { CharacterEditor } from "./character-editor";
import { ProfileScreen } from "./profile-screen";
import { clearOpeningsCache } from "./start-sheet";
import { ToastHost } from "./toast";
import { VersionsLoadingState, VersionsNotFoundState } from "./versions-screen";

import type { AnyRootRoute } from "@tanstack/react-router";

const content = characterContentSchema.parse({
  name: "案内役",
  personality: "旅の案内人",
  speechStyle: "丁寧に話す",
  greeting: "こんにちは。",
});

// サーバの保存先の代わり。loader は呼ばれるたびにここを読む
let db = { pinned: false, saved: false };
// 読み直しを止めておきたい試験だけが差し替える
let gate: Promise<void> = Promise.resolve();

// ブラウザの履歴は試験をまたいで残るので、使ったら毎回片づける
let dispose = () => {};

const setup = async ({ official = true, browser = false, missing = false } = {}) => {
  stubApi([
    [
      "PATCH /api/characters/rin/pin",
      (_url: string, init?: RequestInit) => {
        db.pinned = String(init?.body).includes("true");
        return Response.json({ pinned: db.pinned });
      },
    ],
    [
      "PUT /api/characters/rin/keep",
      () => {
        db.saved = true;
        return Response.json({ kept: true });
      },
    ],
    [
      "DELETE /api/characters/rin/keep",
      () => {
        db.saved = false;
        return Response.json({ kept: false });
      },
    ],
    ["/openings", { openings: [] }],
    ["/versions", { currentVersionId: "v1", versions: [] }],
    ["/lore", { lore: [] }],
    ["/api/characters/rin", { id: "rin", revision: 1, currentVersionId: "v1", content }],
  ]);
  const root = createRootRoute({
    component: () => (
      <>
        <Outlet />
        <ToastHost />
      </>
    ),
  });
  const parent = (): AnyRootRoute => root;
  const home = createRoute({ getParentRoute: parent, path: "/", component: () => <p>ホーム</p> });
  const profile = createRoute({
    getParentRoute: parent,
    path: "/characters/$id",
    loader: async () => {
      const read = { ...db };
      await gate;
      return read;
    },
    component: function Profile() {
      const state = profile.useLoaderData();
      return (
        <ProfileScreen
          character={{
            id: "rin",
            name: "鈴",
            avatar: null,
            headline: "",
            intro: "",
            greeting: "こんにちは。",
            tags: [],
            official,
          }}
          conversations={[{ id: "c1", name: "夜の部屋", updatedAt: 0 }]}
          pinned={state?.pinned === true}
          saved={state?.saved === true}
        />
      );
    },
  });
  const chat = createRoute({
    getParentRoute: parent,
    path: "/chat/$id",
    component: () => <p>会話</p>,
  });
  const edit = createRoute({
    getParentRoute: parent,
    path: "/characters/$id/edit",
    component: () => <CharacterEditor characterId="rin" ownerUserId="local" onSaved={vi.fn()} />,
  });
  const versions = createRoute({
    getParentRoute: parent,
    path: "/characters/$id/versions",
    component: () =>
      missing ? (
        <VersionsNotFoundState characterId="rin" />
      ) : (
        <VersionsLoadingState characterId="rin" />
      ),
  });
  const router = createRouter({
    routeTree: root.addChildren([home, profile, chat, edit, versions]),
    history: browser
      ? createBrowserHistory()
      : createMemoryHistory({ initialEntries: ["/", "/characters/rin"], initialIndex: 1 }),
  });
  render(<RouterProvider router={router} />);
  if (browser) {
    dispose = () => router.history.destroy();
    await screen.findByText("ホーム");
    await act(() => router.navigate({ to: "/characters/$id", params: { id: "rin" } }));
  }
  await screen.findByRole("button", { name: "鈴のメニュー" });
  return router;
};

type Router = Awaited<ReturnType<typeof setup>>;

const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const follow = (name: string) => fireEvent.click(screen.getByRole("link", { name }));
const inMenu = (name: string) => {
  press("鈴のメニュー");
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name }));
};
const arrive = (router: Router, path: string) =>
  waitFor(() => expect(router.state.location.pathname).toBe(path));

const toChatAndBack = async (router: Router) => {
  follow("鈴と、つづきから話す");
  await screen.findByText("会話");
  act(() => router.history.back());
  await screen.findByRole("button", { name: "鈴のメニュー" });
};

beforeEach(() => {
  db = { pinned: false, saved: false };
  gate = Promise.resolve();
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  dispose();
  dispose = () => {};
  window.history.replaceState(null, "", "/");
  dismissToast();
  clearOpeningsCache();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("保存した後に移って戻る", () => {
  it("いつもの子にした札は、戻っても残る", async () => {
    const router = await setup();
    press("鈴をいつもの子にする");
    await screen.findByRole("button", { name: "鈴をいつもの子から外す" });
    await toChatAndBack(router);
    expect(await screen.findByRole("button", { name: "鈴をいつもの子から外す" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("読み直しが終わる前に移っても、戻れば追いつく", async () => {
    const router = await setup();
    let release = () => {};
    gate = new Promise((resolve) => {
      release = resolve;
    });
    press("鈴をいつもの子にする");
    await screen.findByRole("button", { name: "鈴をいつもの子から外す" });
    await toChatAndBack(router);
    act(() => release());
    expect(await screen.findByRole("button", { name: "鈴をいつもの子から外す" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("とっておいた子は、戻っても「とっておくのをやめる」", async () => {
    const router = await setup();
    inMenu("とっておく");
    await screen.findByText("鈴をとっておきました");
    await toChatAndBack(router);
    press("鈴のメニュー");
    expect(
      await within(screen.getByRole("dialog")).findByText("とっておくのをやめる"),
    ).toBeInTheDocument();
  });

  it("戻った後の「元に戻す」も、いまの画面に出る", async () => {
    const router = await setup();
    inMenu("とっておく");
    await screen.findByText("鈴をとっておきました");
    await toChatAndBack(router);
    press("鈴のメニュー");
    await within(screen.getByRole("dialog")).findByText("とっておくのをやめる");
    press("メニューを閉じる");
    press("元に戻す");
    await waitFor(() => expect(db.saved).toBe(false));
    press("鈴のメニュー");
    await waitFor(() =>
      expect(within(screen.getByRole("dialog")).getByText("とっておく")).toBeInTheDocument(),
    );
  });
});

describe("編集から戻る", () => {
  const toEditor = async (options: { browser?: boolean; missing?: boolean } = {}) => {
    const router = await setup({ official: false, ...options });
    press("鈴のメニュー");
    follow("編集");
    await screen.findByRole("button", { name: /^きほん/ });
    return router;
  };

  const backTwice = async (router: Router) => {
    follow("戻る");
    await arrive(router, "/characters/rin");
    await screen.findByRole("button", { name: "鈴のメニュー" });
    press("戻る");
    await arrive(router, "/");
  };

  it("戻った先の「戻る」は 1 回でプロフィールを出る", async () => {
    await backTwice(await toEditor());
  });

  it("前の設定を見て帰っても、履歴は行き来にならない", async () => {
    const router = await toEditor();
    press(/^ほか/);
    follow("前の設定");
    await arrive(router, "/characters/rin/versions");
    follow("戻る");
    await arrive(router, "/characters/rin/edit");
    await screen.findByRole("button", { name: /^きほん/ });
    await backTwice(router);
  });

  it("設定が見つからない画面の「編集に戻る」も、行き来にならない", async () => {
    const router = await toEditor({ missing: true });
    press(/^ほか/);
    follow("前の設定");
    await arrive(router, "/characters/rin/versions");
    follow("編集に戻る");
    await arrive(router, "/characters/rin/edit");
    await screen.findByRole("button", { name: /^きほん/ });
    await backTwice(router);
  });

  // 履歴で戻る時の引き止めはブラウザの履歴（popstate）でしか走らない
  it("保存していない変更がある時は、履歴で戻る前にも聞く", async () => {
    const router = await toEditor({ browser: true });
    press(/^きほん/);
    fireEvent.change(screen.getByLabelText("名前"), { target: { value: "変更中の名前" } });
    follow("戻る");
    fireEvent.click(await screen.findByRole("button", { name: "保存せずに閉じる" }));
    await arrive(router, "/characters/rin");
  });
});
