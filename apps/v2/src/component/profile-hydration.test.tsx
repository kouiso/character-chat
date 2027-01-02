// サーバと端末で作る値が違っても、プロフィールが食い違いを出さないことを確かめる。
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ProfileScreen } from "./profile-screen";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const character = {
  id: "synthetic",
  name: "案内役",
  avatar: null,
  greeting: "こんにちは。",
  headline: "旅の案内人",
  intro: "",
  tags: [],
  official: true,
};
const conversation = { id: "synthetic-talk", name: "はじめての話", updatedAt: 0 };

const profileRouter = async (conversations: (typeof conversation)[]) => {
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <ProfileScreen
          character={character}
          conversations={conversations}
          pinned={false}
          saved={false}
        />
      ),
    }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  return router;
};

describe("プロフィールを直接開いた時", () => {
  it.each([
    ["話したことがある子", [conversation]],
    ["まだ話していない子", []],
  ])("新しい会話の行き先の id で、食い違いの知らせを出さない（%s）", async (_, conversations) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ openings: [] })),
    );
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const server = await profileRouter(conversations);
    const box = document.createElement("div");
    box.innerHTML = renderToString(<RouterProvider router={server} />);
    expect(box.querySelectorAll('a[href*="newChat="]')).toHaveLength(1);
    const client = await profileRouter(conversations);
    const onRecoverableError = vi.fn();
    const root = await act(async () =>
      hydrateRoot(box, <RouterProvider router={client} />, { onRecoverableError }),
    );
    expect(onRecoverableError).not.toHaveBeenCalled();
    expect(error.mock.calls.map(String).filter((text) => /hydrat/i.test(text))).toEqual([]);
    act(() => root.unmount());
  });
});
