// 頭文字は呼び名（下の名前）の 1 文字目。会話・マイ・通知の設定・公開カタログ・プロフィール・ホームの札で確かめる。
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CatalogListView } from "./catalog-list";
import { ChatView } from "./chat-view";
import { HomeScreen } from "./home-screen";
import { MyScreen } from "./my-screen";
import { NotificationsScreen } from "./notifications-screen";
import { ProfileScreen } from "./profile-screen";

const child = {
  id: "rei",
  name: "氷室 玲",
  avatar: null,
  tags: [],
  canEdit: true,
  enabled: true,
  playCount: 0,
  lastTalkedAt: null,
};
const item = {
  characterId: "rei",
  name: "氷室 玲",
  avatar: null,
  greeting: "こんにちは",
  tags: [],
  summary: "",
  authorUserId: "local",
  publishedAt: 1,
  playCount: 0,
};
const settings = {
  enabled: true,
  proactive: true,
  feed: true,
  call: true,
  anniversary: true,
  hideText: true,
};

const mount = (node: React.ReactNode) => {
  const root = createRootRoute({ component: () => node });
  const router = createRouter({
    routeTree: root,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  render(<RouterProvider router={router} />);
};

const plate = (selector: string) =>
  waitFor(() => {
    const found = document.querySelector(selector);
    expect(found).not.toBeNull();
    return found as Element;
  });

describe("頭文字の札", () => {
  afterEach(() => {
    cleanup();
    localStorage.clear();
    vi.unstubAllGlobals();
  });

  it("マイ", async () => {
    mount(<MyScreen characters={[child]} />);
    expect(await plate(".v2-my-char-face")).toHaveTextContent(/^玲$/);
  });

  it("通知の設定", async () => {
    // 子の一覧は、通知を許可した端末でだけ出る
    vi.stubGlobal("PushManager", class {});
    Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: {} });
    vi.stubGlobal("Notification", { permission: "granted" });
    mount(<NotificationsScreen settings={settings} characters={[child]} />);
    expect(await plate(".v2-notify-child-face")).toHaveTextContent(/^玲$/);
  });

  it("公開カタログ", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ items: [item] }));
    mount(<CatalogListView />);
    expect(await plate(".v2-meet-tile-plate")).toHaveTextContent(/^玲$/);
  });

  it("会話の返事", async () => {
    vi.stubGlobal("fetch", async (url: RequestInfo | URL) =>
      String(url).includes("/history")
        ? Response.json({
            turn: 2,
            history: [{ id: "a1", turn: 1, role: "assistant", content: "おかえり" }],
          })
        : Response.json({}, { status: 404 }),
    );
    mount(<ChatView characterId="rei" characterName="氷室 玲" initialConversationId="c1" />);
    await screen.findByText("おかえり");
    const faces = [...document.querySelectorAll(".v2-avatar")];
    expect(faces.map((face) => face.textContent)).toEqual(["玲"]);
  });

  it("会話", async () => {
    vi.stubGlobal("fetch", async () => Response.json({}, { status: 404 }));
    mount(<ChatView characterId="rei" characterName="氷室 玲" characterGreeting="こんにちは" />);
    expect(await plate(".v2-avatar")).toHaveTextContent(/^玲$/);
  });

  // 名前の後ろに空白が残っていても、札を空にしない
  it("プロフィール", async () => {
    vi.stubGlobal("fetch", async () => Response.json({}, { status: 404 }));
    const character = {
      id: "rei",
      name: "氷室 玲 ",
      avatar: null,
      tags: [],
      headline: "職場の同僚",
      intro: "",
      greeting: "",
      official: true,
    };
    mount(<ProfileScreen character={character} conversations={[]} pinned={false} saved={false} />);
    expect(await plate(".v2-profile-hero-initial")).toHaveTextContent(/^玲$/);
  });

  it("ホームの主役と行", async () => {
    const latest = undefined;
    const conversation = {
      id: "c1",
      characterId: "rei",
      title: "",
      lastMessage: "また来たよ",
      createdAt: 0,
      updatedAt: 0,
    };
    mount(
      <HomeScreen
        hero={{ character: child, pinned: true, latest }}
        continuations={[{ kind: "chat", conversation, character: child }]}
      />,
    );
    expect(await plate(".v2-home-hero-initial")).toHaveTextContent(/^玲$/);
    expect(await plate(".v2-home-continuation-face")).toHaveTextContent(/^玲$/);
  });
});
