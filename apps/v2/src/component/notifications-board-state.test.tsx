// 板 Notifications の状態を 1 つずつ出し、板の文が画面にあることを確かめる。
// 追加の案内はホーム、更新の帯はマイの上に重ねて出る。
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { beginReply } from "../lib/reply-activity";
import { describeBoard } from "../test/board";
import { renderAt } from "../test/render-at";

import { AppBanner } from "./app-banner";
import { AppTabBar } from "./app-tab-bar";
import { HomeScreen } from "./home-screen";
import { MyScreen, type MyCharacter } from "./my-screen";
import {
  NotificationsErrorState,
  NotificationsLoadingState,
  NotificationsScreen,
  type NotificationChild,
  type NotifySettings,
} from "./notifications-screen";

const subscribe = vi.hoisted(() => async () => "subscribed");
vi.mock("../lib/push", () => ({ subscribeToPush: subscribe }));

const ends: (() => void)[] = [];

afterEach(() => {
  cleanup();
  ends.splice(0).forEach((end) => end());
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "serviceWorker");
  localStorage.clear();
});

const settings: NotifySettings = {
  enabled: true,
  proactive: true,
  feed: true,
  call: true,
  anniversary: true,
  hideText: true,
};

const child = (name: string, avatar: string | null = null): NotificationChild => ({
  id: `child-${name}`,
  name,
  avatar,
  enabled: true,
});

const children = [
  child("霜月 鈴"),
  child("ひなた"),
  child("さくら"),
  child("橘 夜々"),
  child("真壁 志乃"),
  child("霧島 澪"),
];

const open = async (node: React.ReactNode, at = "/notifications") => {
  await renderAt(node, at, at === "/my" ? ["/settings", "/catalog"] : ["/my", "/catalog"]);
};

const stubPermission = (permission: "granted" | "default" | "denied") => {
  vi.stubGlobal("PushManager", class {});
  Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: {} });
  vi.stubGlobal("Notification", { permission });
};

const stubIos = () =>
  vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)" });

const screenWith = async (
  permission: "granted" | "default" | "denied",
  over: Partial<NotifySettings> = {},
  characters = children,
) => {
  stubPermission(permission);
  await open(<NotificationsScreen settings={{ ...settings, ...over }} characters={characters} />);
};

const howTo = async () => {
  stubIos();
  await open(<NotificationsScreen settings={settings} characters={children} />);
};

const now = new Date(2026, 10, 12, 12, 0).getTime();
const mine = (name: string, tag: string, lastTalkedAt: number | null): MyCharacter => ({
  id: `mine-${name}`,
  name,
  avatar: null,
  tags: [tag],
  canEdit: true,
  playCount: 0,
  lastTalkedAt,
});
const myCharacters = [
  mine("さくら", "カフェの店員", new Date(2026, 10, 10).getTime()),
  mine("橘 夜々", "深夜ラジオのパーソナリティ", new Date(2026, 10, 9).getTime()),
  mine("真壁 志乃", "夜の花屋の店主", new Date(2026, 9, 30).getTime()),
  mine("葉山 凛", "終電後の運転代行", null),
];

// 入れ替えを待つ Service Worker がいる状態でマイを開く。
const openMyWithUpdate = async (postMessage: () => void = () => {}) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  const container = Object.assign(new EventTarget(), {
    controller: {},
    getRegistration: async () =>
      Object.assign(new EventTarget(), { waiting: { postMessage }, installing: null }),
  });
  Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: container });
  await open(
    <>
      <MyScreen characters={myCharacters} notifyEnabled />
      <AppTabBar />
      <AppBanner reload={() => {}} />
    </>,
    "/my",
  );
  await waitFor(() => screen.getByText("アプリが更新されました"));
};

const pressUpdate = () => fireEvent.click(screen.getByRole("button", { name: "今すぐ更新" }));

describeBoard("Notifications", {
  ふだん: { show: () => screenWith("granted") },
  はじめてオンにする前: { show: () => screenWith("default", { enabled: false }) },
  スマホの設定で通知が止められている時: { show: () => screenWith("denied") },
  "まだ受け取れない時（ホーム画面に追加する前）": { show: howTo },
  "「追加のしかた」を押した時": {
    show: async () => {
      await howTo();
      fireEvent.click(await screen.findByRole("button", { name: "追加のしかた" }));
    },
  },
  "「通知の文を隠す」がオフの時": { show: () => screenWith("granted", { hideText: false }) },
  話しかけてくる子がいない時: { show: () => screenWith("granted", {}, []) },
  "話しかけてくる子が多い・名前が長い時": {
    show: () =>
      screenWith("granted", {}, [...children, child("となりの部屋の、夜ふかしのお姉さん")]),
  },
  切り替えを保存できなかった時: {
    show: async () => {
      vi.stubGlobal("fetch", async () => new Response("{}", { status: 500 }));
      await screenWith("granted");
      fireEvent.click(screen.getByRole("switch", { name: "話しかけ" }));
      await screen.findByRole("alert");
    },
  },
  読み込んでいる間: { show: () => open(<NotificationsLoadingState />) },
  通知の設定を読み込めなかった時: {
    show: () => open(<NotificationsErrorState onRetry={() => {}} />),
  },
  "ホーム画面に追加の案内（ホームの中）": {
    show: async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(now);
      stubIos();
      const rin = {
        id: "home-rin",
        name: "霜月 鈴",
        avatar: null,
        tags: ["夜型のイラストレーター"],
        canEdit: true,
        playCount: 0,
      };
      const sakura = { ...rin, id: "home-sakura", name: "さくら", tags: [] };
      const talk = (characterId: string, lastMessage: string, updatedAt: number) => ({
        id: `talk-${characterId}`,
        characterId,
        title: "",
        createdAt: updatedAt,
        updatedAt,
        lastMessage,
      });
      await open(
        <>
          <HomeScreen
            hero={{
              character: rin,
              pinned: true,
              latest: talk(
                rin.id,
                "…起きてる？ 鍵、開けといた",
                new Date(2026, 10, 11, 23, 48).getTime(),
              ),
            }}
            continuations={[
              {
                kind: "chat",
                character: sakura,
                conversation: talk(
                  sakura.id,
                  "また、あのカフェで",
                  new Date(2026, 10, 10).getTime(),
                ),
              },
            ]}
          />
          <AppTabBar />
        </>,
        "/",
      );
      await screen.findByRole("note");
    },
  },
  "更新のお知らせ（会話の外でだけ出す）": { show: () => openMyWithUpdate() },
  "更新のお知らせ：返事が届いている間": {
    show: async () => {
      await openMyWithUpdate();
      act(() => {
        ends.push(beginReply());
      });
    },
  },
  更新している間: {
    show: async () => {
      await openMyWithUpdate();
      pressUpdate();
    },
  },
  更新できなかった時: {
    show: async () => {
      await openMyWithUpdate(() => {
        throw new Error("post failed");
      });
      pressUpdate();
    },
  },
});

it("話しかけてくる子がいない時は、切り替えの注記を出さない", async () => {
  await screenWith("granted", {}, []);
  expect(screen.queryByText(/ここで切り替えられます/)).toBeNull();
});
