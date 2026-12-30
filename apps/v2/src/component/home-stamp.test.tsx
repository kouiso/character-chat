// サーバと端末で作る値が違っても、ホームが食い違いを出さないことを確かめる。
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

import { formatHomeTime, HomeScreen, LocalStamp } from "./home-screen";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const character = {
  id: "synthetic",
  name: "案内役",
  avatar: null,
  tags: [],
  canEdit: true,
  playCount: 0,
};
const conversation = {
  id: "synthetic-talk",
  characterId: "synthetic",
  title: "",
  createdAt: 0,
  updatedAt: 0,
  lastMessage: "こんにちは。",
};

const homeRouter = async () => {
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <HomeScreen
          hero={{ character, pinned: false, latest: conversation }}
          continuations={[{ kind: "chat", character, conversation }]}
        />
      ),
    }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  return router;
};

describe("ホームの日時", () => {
  it("サーバが UTC でも、食い違いを出さずに端末の時刻を出す", async () => {
    const time = Date.UTC(2027, 0, 1, 0, 35);
    const stamp = <LocalStamp text={() => formatHomeTime(time)} />;
    vi.stubEnv("TZ", "UTC");
    const box = document.createElement("div");
    box.innerHTML = renderToString(stamp);
    vi.stubEnv("TZ", "Asia/Tokyo");
    const onRecoverableError = vi.fn();
    const root = await act(async () => hydrateRoot(box, stamp, { onRecoverableError }));
    expect(onRecoverableError).not.toHaveBeenCalled();
    expect(box.textContent).toBe("9:35");
    act(() => root.unmount());
  });
});

describe("ホームの新しい会話", () => {
  it("押すたびに変わる行き先の id で、食い違いの知らせを出さない", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const server = await homeRouter();
    const box = document.createElement("div");
    box.innerHTML = renderToString(<RouterProvider router={server} />);
    expect(box.querySelectorAll('a[href*="newChat="]')).toHaveLength(2);
    const client = await homeRouter();
    const onRecoverableError = vi.fn();
    const root = await act(async () =>
      hydrateRoot(box, <RouterProvider router={client} />, { onRecoverableError }),
    );
    expect(onRecoverableError).not.toHaveBeenCalled();
    expect(error.mock.calls.map(String).filter((text) => /hydrat/i.test(text))).toEqual([]);
    act(() => root.unmount());
  });
});
