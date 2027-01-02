import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AppTabBar } from "./component/app-tab-bar";
import { Route as ListRoute } from "./routes/index";

import type { AnyRootRoute } from "@tanstack/react-router";

vi.mock("./server/characters", () => ({
  listCharacters: async () => [
    { id: "synthetic-character", name: "合成の一覧項目", avatar: null, tags: [] },
  ],
  getPinnedCharacterId: async () => null,
  listSavedConversations: async () => [
    {
      id: "synthetic-talk",
      characterId: "synthetic-character",
      title: "",
      updatedAt: Date.now(),
      lastMessage: "おかえり",
    },
  ],
}));
vi.mock("./server/groups", () => ({ listSavedGroups: async () => [] }));

// 下タブを足しても、既存の URL を一つも消していないことを固定する。
// routeTree.gen.ts を import すると server 側（cloudflare:workers）まで引くので本文で見る。
const MUST_STAY = [
  "/",
  "/chat/$id",
  "/characters/new",
  "/characters/$id",
  "/catalog",
  "/clips",
  "/create",
  "/stories",
  "/stories/$id",
  "/stories/$id/read",
  "/groups",
  "/groups/$id",
  "/board",
  "/album",
  "/my",
];

// 課金は完全に外した（#355）。経路が戻ると、画面や API から課金へ入れてしまう。
const MUST_BE_GONE = [
  "/revenue",
  "/api/plan",
  "/api/plan/cancel",
  "/api/currency",
  "/api/currency/login-bonus",
  "/api/currency/ad-reward",
  "/api/currency/daily-pass",
  "/api/revenue",
  "/api/revenue/aggregate",
  "/api/catalog/$id/tip",
  "/api/voice-call/quota",
];

const registeredPaths = (): Set<string> => {
  const tree = readFileSync(resolve(__dirname, "routeTree.gen.ts"), "utf8");
  return new Set(
    [...tree.matchAll(/^\s+fullPath: '([^']+)'/gm)].map((match) =>
      match[1].length > 1 ? match[1].replace(/\/$/, "") : match[1],
    ),
  );
};

afterEach(cleanup);

describe("既存ルートの維持", () => {
  it("既存の全ルートと新しいタブ先が routeTree に登録されたまま", () => {
    const registered = registeredPaths();
    for (const path of MUST_STAY) {
      expect(registered.has(path), `${path} が routeTree に無い`).toBe(true);
    }
  });

  // 編集画面の子にすると、親に差し込み口が無いので「読む」を押しても編集画面が出る（#327）。
  it("リーダーは編集画面の子ではなく、別の画面として登録される", () => {
    const tree = readFileSync(resolve(__dirname, "routeTree.gen.ts"), "utf8");
    const declaration = /'\/stories\/\$id_\/read': \{[^}]*\}/.exec(tree)?.[0];
    expect(declaration).toContain("parentRoute: typeof rootRouteImport");
  });

  it("課金の画面と API は routeTree に登録されていない", () => {
    const registered = registeredPaths();
    for (const path of MUST_BE_GONE) {
      expect(registered.has(path), `${path} が routeTree に残っている`).toBe(false);
    }
  });

  it("ホームの一覧は帯つきでも従来どおり描画される", async () => {
    const root = createRootRoute({
      component: () => (
        <>
          <div id="root">
            <Outlet />
          </div>
          <AppTabBar />
        </>
      ),
    });
    const home = createRoute({
      getParentRoute: (): AnyRootRoute => root,
      path: "/",
      loader: ListRoute.options.loader,
      component: ListRoute.options.component,
    });
    const router = createRouter({
      routeTree: root.addChildren([home]),
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });
    render(<RouterProvider router={router} />);
    await waitFor(() => expect(screen.getByText("合成の一覧項目")).toBeInTheDocument());
    expect(screen.getByRole("navigation", { name: "メイン" })).toBeInTheDocument();
  });
});
