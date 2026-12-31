// 同じ子の頭文字の札は、どの画面でも同じ色（KIT 6.12）。色は子の id だけで決まる。
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CatalogListView } from "./catalog-list";
import { ChatView } from "./chat-view";
import { FaceTile, HomeScreen } from "./home-screen";
import { Face, GroupFace } from "./make-screen";
import { MeetScreen } from "./meet-screen";
import { MyScreen } from "./my-screen";
import { NotificationsScreen } from "./notifications-screen";

// 4 色が 1 つずつ出る id。並び順で色を回す画面や、別の計算で色を選ぶ画面が落ちる組にする
const ids = ["anx", "aox", "apx", "amx"];
// 頭文字が子ごとに違う名前（札を頭文字で見分ける）
const initial = (id: string) => id.charAt(1);
const name = (id: string) => `見本 ${initial(id)}`;
const characters = ids.map((id) => ({
  id,
  name: name(id),
  avatar: null,
  tags: [],
  greeting: "こんにちは",
  official: false,
  own: true,
  canEdit: true,
  enabled: true,
  playCount: 0,
  lastTalkedAt: null,
  keptAt: null,
}));
const catalog = ids.map((id) => ({
  characterId: id,
  name: name(id),
  avatar: null,
  greeting: "こんにちは",
  tags: [],
  summary: "",
  authorUserId: "local",
  publishedAt: 1,
  playCount: 0,
}));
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
  return render(<RouterProvider router={router} />);
};

// 札の色番号。class（plate-N / tone-N）か、地色の token から読む
const toneOf = (element: Element) =>
  Number(
    /(?:plate|tone)-([1-4])\b/.exec(`${element.className} ${element.getAttribute("style")}`)?.[1],
  );

// 画面に出た札を「頭文字の順」で読む
const tonesOf = async (selector: string, count: number) => {
  const found = await waitFor(() => {
    const plates = [...document.querySelectorAll(selector)];
    expect(plates).toHaveLength(count);
    return plates;
  });
  return Object.fromEntries(found.map((plate) => [plate.textContent, toneOf(plate)]));
};

const tone: Record<string, number> = { anx: 4, aox: 3, apx: 2, amx: 1 };
const expected = Object.fromEntries(ids.map((id) => [initial(id), tone[id]]));
const perId = (render: (id: string) => React.ReactNode) => <>{ids.map(render)}</>;

const lists = [
  {
    screen: "つくる・ストーリー・クリップ・アルバム",
    node: perId((id) => <Face key={id} id={id} name={name(id)} avatar={null} />),
    selector: ".v2-make-face",
  },
  {
    screen: "グループ",
    node: perId((id) => <GroupFace key={id} lead={{ id, name: name(id), avatar: null }} />),
    selector: ".v2-make-face",
  },
  {
    screen: "ホームと履歴の行",
    node: perId((id) => (
      <FaceTile key={id} character={{ id, name: name(id), avatar: null }} className="face" />
    )),
    selector: ".face",
  },
  { screen: "マイ", node: <MyScreen characters={characters} />, selector: ".v2-my-char-face" },
  {
    screen: "通知の設定",
    node: <NotificationsScreen settings={settings} characters={characters} />,
    selector: ".v2-notify-child-face",
  },
];

describe("頭文字の札の色", () => {
  afterEach(() => {
    cleanup();
    localStorage.clear();
    vi.unstubAllGlobals();
  });

  it.each(lists)("$screen は id ごとに決まった色", async ({ node, selector }) => {
    // 通知の設定は、通知を許可した端末でだけ子の一覧を出す
    vi.stubGlobal("PushManager", class {});
    Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: {} });
    vi.stubGlobal("Notification", { permission: "granted" });
    mount(node);
    expect(await tonesOf(selector, ids.length)).toEqual(expected);
  });

  it("出会うの一覧も同じ色", async () => {
    localStorage.setItem("v2-meet-taste", JSON.stringify({ tags: [] }));
    mount(<MeetScreen items={characters} view="list" />);
    expect(await tonesOf(".v2-meet-tile-plate", ids.length)).toEqual(expected);
  });

  it("公開キャラの一覧も同じ色", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ items: catalog }));
    mount(<CatalogListView />);
    expect(await tonesOf(".v2-meet-tile-plate", ids.length)).toEqual(expected);
  });

  it.each(ids)("ホームの大きい札と会話の顔も同じ色（%s）", async (id) => {
    const character = characters.find((item) => item.id === id)!;
    const latest = {
      id: "talk",
      characterId: id,
      title: "",
      createdAt: 0,
      updatedAt: 0,
      lastMessage: "",
    };
    mount(<HomeScreen hero={{ character, pinned: false, latest }} continuations={[]} />);
    expect(await tonesOf(".v2-home-hero-initial", 1)).toEqual({ [initial(id)]: tone[id] });
    cleanup();

    vi.stubGlobal("fetch", async () => Response.json({}, { status: 404 }));
    mount(<ChatView characterId={id} characterName={name(id)} characterGreeting="こんにちは" />);
    fireEvent.scroll(window);
    expect(await tonesOf(".v2-avatar", 1)).toEqual({ [initial(id)]: tone[id] });
  });
});
