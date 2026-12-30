// 板 TalkMenu（10 状態）と Sizes（4 状態）を、板の状態名で 1 つずつ出して確かめる。
// jsdom は寸法を測らないので、Sizes の幅ごとの見た目は実画面で確かめる。
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, vi } from "vitest";

import { dismissToast } from "../lib/toast";
import { failed, pending, stubApi, type Routes } from "../test/api-stub";
import { describeBoard } from "../test/board";
import { renderAt } from "../test/render-at";
import { AppTabBar } from "./app-tab-bar";
import { ChatView } from "./chat-view";
import { HomeScreen } from "./home-screen";
import { ToastHost } from "./toast";

afterEach(() => {
  cleanup();
  dismissToast();
  localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// シートの後ろに見えるトークの文のうち、今の画面にまだ無い物。
// これは場面帯・雰囲気・返事と発言の操作・画像の板（Scene・Mood・TalkMore・TalkRewrite・TalkImage）の
// 持ち分で、この板では直さない。メニューと確かめの文はここへ入れない。
const BEHIND_SHEET = [
  /^いまの場面を開く /,
  /^雰囲気を動かす /,
  "自分の発言の操作（書き直す・ここから戻る）",
  "この返事を声で聞く",
  "霜月 鈴の画像を全画面で見る",
  "前の返事",
  "別の返事",
  "次の返事",
  "もっと（この返事の操作）",
];
// 板の台詞は 2 行に分けて描かれる。見本の台詞なので対象外。
const SAMPLE_LINES = ["「ん。…座れば。", "コーヒー、ぬるいけど」"];
// 行き先の画面（#335）が出来るまで、この行は出さない。
const FEED_ROW = "つぶやき・日記 ほか";
const RELATION = "となりの部屋の住人";
const TITLE = "金曜の夜・鈴の部屋";
const META = { title: TITLE, relation: RELATION, createdAt: 0, imageCount: 10 };

const HISTORY = [
  { id: "u1", turn: 1, role: "user", content: "ただいま。少しだけ、話を聞いて。" },
  {
    id: "i1",
    turn: 2,
    role: "assistant",
    content: "",
    imageUrl: "/api/media/i1",
    mediaKind: "image",
  },
  {
    id: "a1",
    turn: 2,
    role: "assistant",
    content: "鈴はペンを置き、ソファの端を空けた。\n「ん。…座れば。コーヒー、ぬるいけど」",
  },
];

const SIBLINGS = [1, 2, 3].map((branchNo) => ({
  id: `b${branchNo}`,
  branchNo,
  active: branchNo === 2,
  content: "返事",
}));

const talkRoutes = (meta: typeof META, patch: unknown): Routes => [
  ["PATCH /api/chat/a/conversation", patch],
  ["/api/chat/a/conversation", meta],
  ["/history", { turn: 3, history: HISTORY }],
  [
    "/ledger",
    {
      ledger: {
        time: "金曜の夜",
        location: "鈴の部屋",
        present: [],
        clothing: {},
        position: "",
        items: {},
        lastEvents: [],
        phase: "intimate",
      },
    },
  ],
  ["/branch", { siblings: SIBLINGS }],
  ["/suggest", { suggestions: ["隣に座る", "ぐちを言う", "もらうよ", "今日のこと話す"] }],
  ["/marks", { marks: [] }],
  ["/api/", { settings: { enabled: false }, memories: [], foreshadows: [], state: "done" }],
];

const openTalk = async ({
  meta = META,
  patch = {},
  restart,
}: { meta?: typeof META; patch?: unknown; restart?: () => Promise<void> } = {}) => {
  stubApi(talkRoutes(meta, patch));
  render(
    <>
      <ChatView
        characterId="a"
        characterName="霜月 鈴"
        initialConversationId="conv"
        onRestart={restart}
        onCallOpen={() => {}}
      />
      <ToastHost />
    </>,
  );
  await screen.findByText("隣に座る");
  await screen.findAllByText(TITLE);
  await screen.findByText("2/3");
};

const openMenu = async (options?: Parameters<typeof openTalk>[0]) => {
  await openTalk(options);
  fireEvent.click(screen.getByRole("button", { name: "メニュー" }));
  await screen.findByText("画像 10 枚");
};

const menuRow = (name: RegExp) =>
  within(screen.getByRole("dialog", { name: "メニュー" })).getByRole("button", { name });

const openRelation = async (patch?: unknown) => {
  await openMenu({ patch });
  fireEvent.click(menuRow(/ふたりの関係/));
};

const relationInput = () => screen.getByRole("textbox", { name: "ふたりの関係を書く" });
const save = () => fireEvent.click(screen.getByRole("button", { name: "保存" }));
const saveNewRelation = async (patch: unknown) => {
  await openRelation(patch);
  fireEvent.change(relationInput(), { target: { value: "幼なじみ" } });
  save();
};

const confirmRestart = async (restart: () => Promise<void>) => {
  await openMenu({ restart });
  fireEvent.click(menuRow(/はじめから話す/));
};

const behind = [...BEHIND_SHEET, ...SAMPLE_LINES];

describeBoard("TalkMenu", {
  メニューを開いた時: {
    show: () => openMenu(),
    sample: [...behind, FEED_ROW],
  },
  "「会話の名前」を押した時": {
    show: async () => {
      await openMenu();
      fireEvent.click(menuRow(/会話の名前/));
    },
  },
  関係や会話の名前が長い時: {
    show: () =>
      openMenu({
        meta: {
          ...META,
          relation: "むかし同じ職場にいた、となりの部屋の住人",
          title: "金曜の夜、鈴の部屋で締め切り前のコーヒー",
        },
      }),
    sample: [FEED_ROW],
  },
  "「ふたりの関係」を押した時": {
    show: () => openRelation(),
    sample: behind,
  },
  関係の欄が空のまま保存しようとした時: {
    show: async () => {
      await openRelation();
      fireEvent.change(relationInput(), { target: { value: "" } });
      save();
    },
  },
  関係を保存している間: {
    show: async () => {
      await saveNewRelation(pending);
      await screen.findByRole("button", { name: "保存しています" });
    },
    sample: [RELATION],
  },
  関係を保存できなかった時: {
    show: async () => {
      await saveNewRelation(failed());
      await screen.findByText("関係を保存できませんでした。");
    },
    sample: [RELATION],
  },
  関係を保存できたあと: {
    show: async () => {
      await saveNewRelation({});
      await screen.findByText("ふたりの関係を変えました");
    },
    sample: behind,
  },
  "「はじめから話す」を押した時": {
    show: async () => {
      await confirmRestart(async () => {});
      await screen.findByRole("alertdialog");
    },
    sample: behind,
  },
  はじめから話せなかった時: {
    show: async () => {
      await confirmRestart(() => Promise.reject(new TypeError("Failed to fetch")));
      fireEvent.click(
        within(screen.getByRole("alertdialog")).getByRole("button", { name: "はじめから話す" }),
      );
      await screen.findByText("はじめから話せませんでした。");
    },
    sample: behind,
  },
});

const sizeWindow = (width: number, height: number) => {
  vi.stubGlobal("innerWidth", width);
  vi.stubGlobal("innerHeight", height);
};

const showHome = async (width: number, height: number) => {
  sizeWindow(width, height);
  // 板の「きのう」「火曜」が出る日に固定する。
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 12, 12));
  const character = (id: string, name: string) => ({
    id,
    name,
    avatar: null,
    tags: ["夜型のイラストレーター"],
    canEdit: true,
    playCount: 0,
  });
  const conversation = (characterId: string, lastMessage: string, updatedAt: Date) => ({
    id: `conv-${characterId}`,
    characterId,
    title: "",
    createdAt: 0,
    updatedAt: updatedAt.getTime(),
    lastMessage,
  });
  await renderAt(
    <>
      <HomeScreen
        hero={{
          character: character("rin", "霜月 鈴"),
          pinned: true,
          latest: conversation("rin", "…起きてる？ 鍵、開けといた", new Date(2026, 11, 11, 23, 48)),
        }}
        continuations={[
          {
            kind: "chat",
            character: character("sakura", "さくら"),
            conversation: conversation("sakura", "また、あのカフェで", new Date(2026, 11, 8, 12)),
          },
        ]}
      />
      <AppTabBar />
    </>,
    "/",
    ["/characters/$id", "/chat/$id", "/settings", "/history", "/catalog", "/create", "/album"],
  );
  await screen.findByRole("navigation", { name: "メイン" });
};

const showSizedTalk = async (width: number, height: number) => {
  sizeWindow(width, height);
  await openTalk();
  await waitFor(() => screen.getByRole("button", { name: "送信" }));
};

describeBoard("Sizes", {
  "ホーム｜幅 360×高さ 740（安全域 上 24・下 16）": { show: () => showHome(360, 740) },
  "ホーム｜幅 430×高さ 932（安全域 上 59・下 34）": { show: () => showHome(430, 932) },
  "トーク｜幅 360×高さ 740（安全域 上 24・下 16）": {
    show: () => showSizedTalk(360, 740),
    sample: behind,
  },
  "トーク｜幅 430×高さ 932（安全域 上 59・下 34）": {
    show: () => showSizedTalk(430, 932),
    sample: behind,
  },
});
