// グループの顔の字。メンバーが居ればその子の呼び名、全員削除されていれば題の先頭の字を出す。
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Route as CreateRoute } from "../routes/create";
import { Route as GroupsRoute } from "../routes/groups/index";

import type { AnyRootRoute } from "@tanstack/react-router";

vi.mock("../server/characters", () => ({ listCharacters: vi.fn() }));
vi.mock("../server/groups", () => ({ listUserGroups: vi.fn() }));
vi.mock("../server/clips", () => ({ listClips: vi.fn() }));
vi.mock("../server/stories", () => ({ listStories: vi.fn() }));
vi.mock("../server/character-editor-identity", () => ({ readCharacterEditorIdentity: vi.fn() }));

const characters = [{ id: "rei", name: "氷室 玲", avatar: null, tags: [] }];
const groups = [
  { id: "gone", title: "放課後の 作戦会議", memberIds: ["deleted"], createdAt: 0 },
  { id: "alive", title: "夜更かし の会", memberIds: ["rei"], createdAt: 0 },
];

const screens = [
  {
    screen: "グループの一覧",
    path: "/groups/",
    component: GroupsRoute.options.component,
    data: { characters, groups },
  },
  {
    screen: "つくる",
    path: "/create",
    component: CreateRoute.options.component,
    data: { ownerUserId: "owner", characters, stories: [], clips: [], groups },
  },
];

const faceOf = async (title: string) => {
  const link = await screen.findByRole("link", { name: `グループ ${title} を開く` });
  return link.querySelector(".v2-make-face");
};

describe("グループの顔の字", () => {
  afterEach(cleanup);

  it.each(screens)("$screen", async ({ path, component, data }) => {
    const root = createRootRoute();
    const route = createRoute({
      getParentRoute: (): AnyRootRoute => root,
      path,
      loader: () => data,
      component,
    });
    const router = createRouter({
      routeTree: root.addChildren([route]),
      history: createMemoryHistory({ initialEntries: [path] }),
    });
    render(<RouterProvider router={router} />);

    expect(await faceOf("放課後の 作戦会議")).toHaveTextContent(/^放$/);
    expect(await faceOf("夜更かし の会")).toHaveTextContent(/^玲$/);
  });
});
