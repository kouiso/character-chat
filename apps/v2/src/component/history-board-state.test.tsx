// 板 History の 19 状態を 1 件ずつ画面に出し、板の文が全部出ることを確かめる。
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, vi } from "vitest";

import { dismissToast } from "../lib/toast";
import { failed, offline, pending, stubApi } from "../test/api-stub";
import { describeBoard } from "../test/board";
import { renderAt } from "../test/render-at";

import { HistoryScreen } from "./history-screen";
import { ToastHost } from "./toast";

import type { HistoryItem } from "../server/api-history";
import type { Routes } from "../test/api-stub";

afterEach(() => {
  cleanup();
  dismissToast();
  vi.unstubAllGlobals();
});

// 板の日付の束（きのう・火曜・月曜・10月30日）が揃う日。2026-11-06 12:00 JST
const NOW = Date.UTC(2026, 10, 6, 3);
const jst = (month: number, day: number, hour: number, minute: number) =>
  Date.UTC(2026, month - 1, day, hour - 9, minute);

const face = (name: string) => ({ id: name, name, avatar: null });

const chat = (
  id: string,
  name: string,
  title: string,
  updatedAt: number,
  lastMessage: string,
): HistoryItem => ({
  kind: "chat",
  id,
  characterId: name,
  faces: [face(name)],
  names: name,
  title,
  storedTitle: title,
  updatedAt,
  lastMessage,
});

const group = (
  id: string,
  members: string[],
  title: string,
  updatedAt: number,
  lastMessage: string,
): HistoryItem => ({
  kind: "group",
  id,
  characterId: null,
  faces: members.map(face),
  names: members.join("・"),
  title,
  storedTitle: title,
  updatedAt,
  lastMessage,
});

const cafe = chat(
  "cafe",
  "さくら",
  "閉店まぎわのカフェで",
  jst(11, 3, 20, 15),
  "また、あのカフェで",
);

const USUAL: HistoryItem[] = [
  chat(
    "suzu-room",
    "霜月 鈴",
    "金曜の夜・鈴の部屋",
    jst(11, 5, 23, 48),
    "…起きてる？ 鍵、開けといた",
  ),
  group(
    "drink",
    ["霜月 鈴", "ひなた"],
    "宅飲みの夜",
    jst(11, 5, 21, 5),
    "おつかれさまです。隣、いいですか？",
  ),
  cafe,
  group(
    "breakfast",
    ["ひなた", "さくら"],
    "夜勤明けの朝ごはん",
    jst(11, 3, 7, 10),
    "パン、焼けましたよ",
  ),
  chat(
    "way-home",
    "橘 夜々",
    "放送のあとの帰り道",
    jst(11, 2, 23, 10),
    "今夜の放送、聴いてくれた？",
  ),
  chat("flower", "真壁 志乃", "閉店後の花屋で", jst(10, 30, 21, 40), "売れ残りだけど、持ってく？"),
  group(
    "counter",
    ["霧島 澪", "朝比奈 紬", "氷室 玲"],
    "閉店後のカウンターで",
    jst(10, 30, 1, 12),
    "もう一杯だけね",
  ),
  chat(
    "deadline",
    "霜月 鈴",
    "締め切り明けの朝、コンビニの前で",
    jst(10, 29, 8, 5),
    "…寝てない。見れば分かるでしょ",
  ),
  chat("untitled", "ひなた", "無題の会話", jst(10, 29, 7, 42), "夜勤明けで、少し眠いだけ"),
  chat("bar", "霧島 澪", "閉店後のバーで", jst(10, 29, 1, 12), "閉店の札はもう出したから"),
];

const LONG_NAME = "となりの部屋の、夜ふかしのお姉さん";

const LONG: HistoryItem[] = [
  group(
    "long-group",
    ["ひなた", "さくら", LONG_NAME],
    "夜勤明けの朝ごはんを、三人でゆっくり食べた日",
    jst(11, 5, 7, 10),
    "パン、焼けましたよ。コーヒーも淹れますね",
  ),
  chat(
    "long-chat",
    LONG_NAME,
    "終電を逃した夜、廊下で缶コーヒーを分けてもらった話",
    jst(11, 5, 0, 31),
    "…また終電、逃したの？ しょうがないなあ、上がってく？",
  ),
];

const LEFT: HistoryItem[] = [
  group(
    "counter",
    ["霧島 澪", "朝比奈 紬"],
    "閉店後のカウンターで",
    jst(10, 30, 1, 12),
    "もう一杯だけね",
  ),
  group("bench", [], "終電のあとのベンチ", jst(10, 12, 0, 40), "缶コーヒー、3 本買ってきたよ"),
];

const HITS = [
  { item: cafe, before: "…あの", match: "カフェ", after: "、雨の日は遅くまで開けてるの。" },
  {
    item: chat("untitled", "ひなた", "無題の会話", jst(10, 29, 7, 42), "夜勤明けで、少し眠いだけ"),
    before: "夜勤の前に、あの",
    match: "カフェ",
    after: "で本を読んだよ。",
  },
];

const open = async (items: HistoryItem[], routes: Routes = []) => {
  stubApi([...routes, ["GET /api/history", { items }]]);
  await renderAt(
    <>
      <HistoryScreen now={NOW} />
      <ToastHost />
    </>,
    "/history",
    ["/chat/$id", "/groups/$id", "/catalog"],
  );
};

const click = async (name: string) => fireEvent.click(await screen.findByRole("button", { name }));

const openRowMenu = async (routes: Routes = []) => {
  await open(USUAL, routes);
  await click("さくら「閉店まぎわのカフェで」の操作（名前を変える・削除）");
};

const openRename = async (routes: Routes = []) => {
  await openRowMenu(routes);
  await click("会話の名前を変える");
};

const rename = async (routes: Routes) => {
  await openRename(routes);
  fireEvent.change(screen.getByRole("textbox", { name: "会話の名前" }), {
    target: { value: "雨の夜のカフェで" },
  });
  await click("保存");
};

const typeQuery = async (value: string) =>
  fireEvent.change(await screen.findByRole("textbox", { name: "会話を探す" }), {
    target: { value },
  });

const searchCafe = async (reply: unknown) => {
  await open(USUAL, [["GET /api/history?q=", reply]]);
  await typeQuery("カフェ");
};

describeBoard("History", {
  ふだん: {
    show: async () => {
      await open(USUAL);
      await screen.findByRole("heading", { name: "きのう" });
    },
  },
  "行の「…」を押した時": {
    show: async () => {
      await openRowMenu();
      screen.getByRole("dialog", { name: "さくら ・ 閉店まぎわのカフェで" });
    },
  },
  "グループの行の「…」を押した時": {
    show: async () => {
      await open(USUAL);
      await click("グループ「夜勤明けの朝ごはん」の操作（削除）");
      screen.getByRole("dialog", { name: "夜勤明けの朝ごはん" });
    },
  },
  会話の名前を変える: {
    show: async () => {
      await openRename();
      screen.getByRole("textbox", { name: "会話の名前" });
    },
  },
  名前を保存している間: {
    show: async () => {
      await rename([["PATCH ", pending]]);
      await screen.findByRole("button", { name: "保存しています" });
    },
  },
  名前を保存できなかった時: {
    show: async () => {
      await rename([["PATCH ", failed()]]);
      await screen.findByText("名前を保存できませんでした。");
    },
  },
  名前を変えたあと: {
    show: async () => {
      // PATCH の後の取り直しでは、変えた名前が返る
      let saved = false;
      const renamed = { ...cafe, title: "雨の夜のカフェで", storedTitle: "雨の夜のカフェで" };
      await rename([
        [
          "PATCH ",
          () => {
            saved = true;
            return Response.json({});
          },
        ],
        [
          "GET /api/history",
          () => Response.json({ items: USUAL.map((i) => (saved && i === cafe ? renamed : i)) }),
        ],
      ]);
      await screen.findByText("会話の名前を変えました");
      await screen.findByText("雨の夜のカフェで");
      await waitFor(() => {
        if (screen.queryByRole("dialog")) throw new Error("シートが閉じていない");
      });
    },
  },
  会話を削除する前の確かめ: {
    show: async () => {
      await openRowMenu();
      await click("会話を削除");
      screen.getByRole("alertdialog", { name: "この会話を削除しますか？" });
    },
  },
  "右上の「…」を押した時": {
    show: async () => {
      await open(USUAL);
      await click("もっと（履歴をすべて削除）");
      screen.getByRole("dialog", { name: "履歴" });
    },
  },
  すべて削除する前の確かめ: {
    show: async () => {
      await open(USUAL);
      await click("もっと（履歴をすべて削除）");
      await click("履歴をすべて削除");
      screen.getByRole("alertdialog", { name: "履歴をすべて削除しますか？" });
    },
  },
  検索した時: {
    show: async () => {
      await searchCafe({ hits: HITS });
      await screen.findByText("夜勤の前に、あの", { exact: false });
    },
  },
  本文の中を探している間: {
    show: async () => {
      await searchCafe(pending);
      await screen.findByRole("status", { name: "本文の中を探しています" });
    },
  },
  本文の中を探せなかった時: {
    show: async () => {
      await searchCafe(failed());
      await screen.findByText("本文の中を探せませんでした。");
    },
  },
  検索して見つからない時: {
    show: async () => {
      await open(USUAL, [["GET /api/history?q=", { hits: [] }]]);
      await typeQuery("プラネタリウム");
      await screen.findByText("見つかりませんでした");
    },
  },
  まだ会話が無い時: {
    show: async () => {
      await open([]);
      await screen.findByText("まだ、会話はありません");
    },
  },
  読み込んでいる間: {
    show: async () => {
      await open([], [["GET /api/history", pending]]);
      await screen.findByRole("status", { name: "読み込んでいます" });
    },
  },
  履歴を読めなかった時: {
    show: async () => {
      await open([], [["GET /api/history", offline]]);
      await screen.findByText("履歴を読み込めませんでした。");
    },
  },
  名前や会話の名前が長い時: {
    show: async () => {
      await open(LONG);
      await screen.findByRole("heading", { name: "きのう" });
    },
  },
  グループの子が削除された時: {
    show: async () => {
      await open(LEFT);
      await screen.findByText("みんな削除されました");
      expect(screen.queryByRole("button", { name: "もっと（履歴をすべて削除）" })).toBeNull();
    },
    // 板には右上の「…」があるが、グループだけの一覧では出さない。すべて削除はグループを
    // 消さんので、押しても何も消えへん入口になるため（板との違いとして PR に書く）
    sample: ["もっと（履歴をすべて削除）"],
  },
});
