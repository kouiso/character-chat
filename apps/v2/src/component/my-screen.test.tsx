// #354: マイ画面の行からの解除。issue の「マイ画面から実行できる」を固定する。
// 行の解除で DELETE が出て、消えた子の行だけが消え、ほかの子は残ることを確かめる。
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MyScreen, type MyCharacter } from "./my-screen";

import type { AnyRootRoute } from "@tanstack/react-router";

const character = (over: Partial<MyCharacter> = {}): MyCharacter => ({
  id: crypto.randomUUID(),
  name: "さくら",
  avatar: null,
  tags: [],
  canEdit: true,
  playCount: 0,
  lastTalkedAt: null,
  ...over,
});

const renderScreen = async (characters: MyCharacter[], notifyEnabled?: boolean) => {
  const root = createRootRoute({ component: () => <Outlet /> });
  const children = [
    createRoute({
      getParentRoute: (): AnyRootRoute => root,
      path: "/",
      component: () => <MyScreen characters={characters} notifyEnabled={notifyEnabled} />,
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
  ];
  const router = createRouter({
    routeTree: root.addChildren(children),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  render(<RouterProvider router={router} />);
  await waitFor(() => expect(screen.getByText("マイ")).toBeInTheDocument());
};

describe("MyScreen の解除", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ deleted: true, conversations: [] })),
    );
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("行に解除の入口があり、確定で DELETE が出て行が消える", async () => {
    const target = character({ name: "消える子" });
    const other = character({ name: "残る子" });
    await renderScreen([target, other]);

    const row = screen.getByText("消える子").closest(".v2-my-char-row");
    expect(row).not.toBeNull();
    const entry = row!.querySelector(".v2-profile-delete-entry");
    expect(entry).not.toBeNull();

    fireEvent.click(entry as Element);
    fireEvent.click(await screen.findByRole("button", { name: "削除する" }));

    await waitFor(() => {
      expect(vi.mocked(fetch)).toHaveBeenCalledWith(`/api/characters/${target.id}`, {
        method: "DELETE",
      });
    });
    await waitFor(() => {
      expect(screen.queryByText("消える子")).toBeNull();
    });
    expect(screen.getByText("残る子")).toBeDefined();
  });

  it("失敗した時は行が残りエラーが出る", async () => {
    vi.mocked(fetch).mockImplementation(async (_input, init) =>
      init?.method === "DELETE"
        ? Response.json({ message: "x" }, { status: 500 })
        : Response.json({ conversations: [] }),
    );
    const target = character({ name: "消えない子" });
    await renderScreen([target]);

    const row = screen.getByText("消えない子").closest(".v2-my-char-row");
    fireEvent.click(row!.querySelector(".v2-profile-delete-entry") as Element);
    fireEvent.click(await screen.findByRole("button", { name: "削除する" }));

    expect((await screen.findByRole("alert")).textContent).toContain("キャラは残っています。");
    expect(screen.getByText("消えない子", { selector: ".v2-my-char-row *" })).toBeDefined();
  });

  it("編集できない子には解除を出さない", async () => {
    const readonly = character({ name: "よその子", canEdit: false });
    await renderScreen([readonly]);
    expect(screen.queryByText("解除")).toBeNull();
  });
});

describe("MyScreen の通知の行", () => {
  afterEach(cleanup);

  it.each([
    [true, "通知の設定 いまはオン"],
    [false, "通知の設定 いまはオフ"],
    // 読めなかった時は値を出さず、行だけ残す
    [undefined, "通知の設定"],
  ])("通知が %s の時は「%s」", async (enabled, name) => {
    await renderScreen([character()], enabled);
    expect(screen.getByRole("link", { name })).toBeInTheDocument();
  });
});
