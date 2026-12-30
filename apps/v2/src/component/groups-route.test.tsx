// 経路のつなぎ。一覧から「つくる」を通ってグループへ移る所と、削除の後の読み直しを通す。
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { stubApi } from "../test/api-stub";

import { Route as GroupsRoute } from "../routes/groups/index";

import type { AnyRootRoute } from "@tanstack/react-router";

const mocks = vi.hoisted(() => ({ listSavedGroups: vi.fn(), listCharacters: vi.fn() }));
vi.mock("../server/groups", () => ({ listSavedGroups: mocks.listSavedGroups }));
vi.mock("../server/characters", () => ({ listCharacters: mocks.listCharacters }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const CHARACTERS = ["鈴", "ひなた"].map((name) => ({
  id: name,
  name,
  avatar: null,
  tags: [],
  canEdit: false,
  playCount: 0,
}));

const renderGroups = async (detailLoader?: () => Promise<void>) => {
  mocks.listCharacters.mockResolvedValue(CHARACTERS);
  const root = createRootRoute({ component: () => <Outlet /> });
  const groups = createRoute({
    getParentRoute: (): AnyRootRoute => root,
    path: "/groups/",
    loader: GroupsRoute.options.loader,
    component: GroupsRoute.options.component,
  });
  const detail = createRoute({
    getParentRoute: (): AnyRootRoute => root,
    path: "/groups/$id",
    loader: detailLoader,
    component: () => <p>移った先</p>,
  });
  const create = createRoute({
    getParentRoute: (): AnyRootRoute => root,
    path: "/create",
    component: () => null,
  });
  const router = createRouter({
    routeTree: root.addChildren([groups, detail, create]),
    history: createMemoryHistory({ initialEntries: ["/groups"] }),
  });
  render(<RouterProvider router={router} />);
  await screen.findByRole("button", { name: "グループをつくる" });
  return router;
};

const fillAndSubmit = () => {
  fireEvent.click(screen.getByRole("button", { name: "グループをつくる" }));
  for (const name of ["鈴", "ひなた"]) fireEvent.click(screen.getByRole("checkbox", { name }));
  fireEvent.change(screen.getByLabelText("グループの題"), { target: { value: "宅飲みの夜" } });
  fireEvent.click(screen.getByRole("button", { name: "グループをつくる" }));
};

describe("/groups の経路", () => {
  it("一覧からつくって、そのグループへ移る", async () => {
    mocks.listSavedGroups.mockResolvedValue([]);
    stubApi([["POST /api/groups", { id: "new" }]]);
    const router = await renderGroups();
    fillAndSubmit();
    expect(await screen.findByText("移った先")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/groups/new");
  });

  it("201 の後、移る先の loader が終わる前に押しても POST は 1 回", async () => {
    mocks.listSavedGroups.mockResolvedValue([]);
    const fetchMock = stubApi([["POST /api/groups", { id: "new" }]]);
    const detailLoader = vi.fn(() => new Promise<void>(() => {}));
    await renderGroups(detailLoader);
    fillAndSubmit();
    await waitFor(() => expect(detailLoader).toHaveBeenCalled());
    // 送信ボタンの名前は状態で変わるので、名前に頼らず同じフォームをもう一度送る
    const title = screen.getByLabelText("グループの題");
    if (!(title instanceof HTMLInputElement) || !title.form)
      throw new Error("フォームがありません");
    fireEvent.submit(title.form);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("移る先の読み込み中にブラウザで戻ると、作成画面を閉じる", async () => {
    mocks.listSavedGroups.mockResolvedValue([]);
    stubApi([["POST /api/groups", { id: "new" }]]);
    const detailLoader = vi.fn(() => new Promise<void>(() => {}));
    const router = await renderGroups(detailLoader);
    fillAndSubmit();
    await waitFor(() => expect(detailLoader).toHaveBeenCalled());
    router.history.back();
    expect(await screen.findByText("まだ、グループはありません")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "つくっています" })).toBeNull();
  });

  it("一覧の行から削除すると、読み直す", async () => {
    const group = {
      id: "g1",
      title: "宅飲みの夜",
      updatedAt: 1,
      speakerCharacterId: null,
      lastMessage: null,
      memberIds: ["鈴", "ひなた"],
    };
    mocks.listSavedGroups.mockResolvedValueOnce([group]).mockResolvedValue([]);
    const fetchMock = stubApi([["DELETE /api/groups/g1", { deleted: true }]]);
    await renderGroups();
    fireEvent.click(screen.getByRole("button", { name: "「宅飲みの夜」を削除" }));
    const dialog = screen.getByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "削除する" }));
    expect(await screen.findByText("まだ、グループはありません")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
