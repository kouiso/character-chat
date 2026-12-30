import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, vi } from "vitest";

import { failed, pending, stubApi, type Routes } from "../test/api-stub";
import { describeBoard } from "../test/board";
import { renderAt } from "../test/render-at";
import { DiaryScreen } from "./diary-screen";

import type { DiaryItem } from "../lib/post";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.parse("2026-11-07T12:00:00+09:00"));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const entry = (
  day: string,
  body: string,
  inner: string,
  extra: Partial<DiaryItem> = {},
): DiaryItem => ({ day, body, inner, conversationId: "c1", fresh: false, ...extra });

const items = [
  entry(
    "2026-11-06",
    "鍵を開けて待ってたら、ほんとに来た。\n少しだけって言って、日付が変わるまで居た。\n…ここ、読んでるでしょ。別にいいけど。",
    "帰ったあとの部屋が、すこし広かった。",
    { fresh: true, writtenAt: Date.parse("2026-11-07T03:02:00+09:00") },
  ),
  entry(
    "2026-11-03",
    "締め切りのぐちを一時間も聞かせた。\n相づちがうまいから、つい長くなる。\n途中からは、声が聞きたかっただけ。",
    "通知が鳴るたび、ペンが止まる。困る。",
  ),
  entry(
    "2026-10-29",
    "夜中の三時に「起きてる？」って送った。\nすぐ返事が来て、ちょっと笑った。\n朝まで、どうでもいい話をした。",
    "どうでもいい話が、いちばん残ってる。",
  ),
];

const open = async (routes: Routes) => {
  stubApi(routes);
  await renderAt(
    <DiaryScreen characterId="rin" characterName="霜月 鈴" characterAvatar="/avatar" />,
    "/characters/rin/diary",
    ["/chat/$id", "/characters/$id"],
  );
};
const diary = (list: DiaryItem[], nextCursor: string | null = "2026-10-29") =>
  ["/diary", { items: list, nextCursor }] as const;
const loadMore = async () =>
  fireEvent.click(await screen.findByRole("button", { name: "もっと前の日記" }));

describeBoard("Diary", {
  "ふだん（プロフィールの暮らし・通知からひらく）": {
    show: async () => {
      await open([diary(items)]);
      await screen.findByText("もっと前の日記");
    },
  },
  "まだ日記が無い時（話しはじめたばかり）": {
    show: async () => {
      await open([diary([], null)]);
      await screen.findByText("まだ、日記はありません");
    },
  },
  読み込んでいる間: { show: () => open([["/diary", pending]]) },
  読み込めなかった時: {
    show: async () => {
      await open([["/diary", failed()]]);
      await screen.findByRole("alert");
    },
  },
  その日の会話がもう残っていない時: {
    show: async () => {
      await open([
        diary(
          [
            entry(
              "2026-10-12",
              "雨で、どこにも行かない日だった。\n画面ごしに、同じ映画を同じ所で止めて話した。結末は、まだ二人とも知らない。\nつづきは、また雨の日に。",
              "つづきの約束、わすれてないといいけど。",
              { conversationId: null },
            ),
          ],
          null,
        ),
      ]);
      await screen.findByText("この日の話をする");
    },
  },
  "「もっと前の日記」を読み込んでいる間": {
    show: async () => {
      await open([["cursor=", pending], diary(items)]);
      await loadMore();
    },
  },
  "「もっと前の日記」を読み込めなかった時": {
    show: async () => {
      await open([["cursor=", failed()], diary(items)]);
      await loadMore();
      await screen.findByRole("alert");
    },
  },
});
