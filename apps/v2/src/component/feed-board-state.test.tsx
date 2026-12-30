import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, vi } from "vitest";

import { failed, pending, stubApi, type Routes } from "../test/api-stub";
import { describeBoard } from "../test/board";
import { renderAt } from "../test/render-at";
import { FeedScreen } from "./feed-screen";

import type { FeedItem } from "../lib/post";

// 見本の「きょう」は 11 月 7 日（土）
const jst = (text: string) => Date.parse(`${text}:00+09:00`);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(jst("2026-11-07T23:30"));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const post = (id: string, at: string, body: string, extra: Partial<FeedItem> = {}): FeedItem => ({
  id,
  body,
  imageUrl: null,
  createdAt: jst(at),
  seen: false,
  fresh: false,
  ...extra,
});

const items = [
  post(
    "1",
    "2026-11-07T02:14",
    "鍵、開けたまま待つのが癖になってきた。\n誰のせいとは言わないけど。",
    {
      fresh: true,
    },
  ),
  post("2", "2026-11-06T21:30", "前髪、自分で切った。\n失敗はしてない。たぶん。", {
    imageUrl: "/photo",
  }),
  post(
    "3",
    "2026-11-06T19:40",
    "締め切りあけのごほうび。駅前のうどん。\nきつねのおあげは、最後までとっておく派。",
    { seen: true },
  ),
  post(
    "4",
    "2026-11-05T16:20",
    "画材屋。青だけで四本も買ってしまった。\n全部ちがう青だから、いい。",
  ),
  post("5", "2026-11-04T03:40", "眠れない。線が一本も決まらない夜。\nコーヒーのせいにしておく。"),
];
const unseen = items.map((item) => ({ ...item, seen: false }));

// 読み上げ名は板の見本だと話題の語だが、表に話題の欄が無いので日時で呼ぶ
const topics = ["前髪", "うどん", "画材屋", "眠れない夜", "棚"];
const sample = topics.flatMap((topic) => [
  `${topic}のつぶやきに「見たよ」を残す`,
  `${topic}のつぶやきの話をする`,
]);

const open = async (
  routes: Routes,
  name = "霜月 鈴",
  role = "夜型のイラストレーター",
  intro = "夜に描いて、昼に起きる。のぞくのは自由。",
) => {
  stubApi(routes);
  await renderAt(
    <FeedScreen characterId="rin" characterName={name} role={role} intro={intro} />,
    "/characters/rin/feed",
    ["/chat/$id", "/characters/$id"],
  );
};
const feed = (list: FeedItem[], nextCursor: string | null = "next") =>
  ["/feed", { items: list, nextCursor }] as const;
const loadMore = async () =>
  fireEvent.click(await screen.findByRole("button", { name: "もっと前のつぶやき" }));

describeBoard("Feed", {
  "ふだん（プロフィールの暮らし・通知からひらく）": {
    show: async () => {
      await open([feed(items)]);
      await screen.findByText("もっと前のつぶやき");
      // 見本の話題の語は sample に入れたので、日時で呼ぶ名前はここで確かめる
      screen.getByRole("button", { name: "きのう 21:30 のつぶやきに「見たよ」を残す" });
      screen.getByRole("link", { name: "きのう 21:30 のつぶやきの話をする" });
    },
    sample,
  },
  "まだつぶやきが無い時（話しはじめたばかり）": {
    show: async () => {
      await open([feed([], null)]);
      await screen.findByText("まだ、つぶやきはありません");
    },
  },
  読み込んでいる間: { show: () => open([["/feed", pending]]) },
  読み込めなかった時: {
    show: async () => {
      await open([["/feed", failed()]]);
      await screen.findByRole("alert");
    },
  },
  写真を読み込めない時: {
    show: async () => {
      await open([feed(items)]);
      const photo = await screen.findByRole("button", { name: "霜月 鈴の写真を全画面で見る" });
      const image = photo.querySelector("img");
      if (!image) throw new Error("写真が無い");
      fireEvent.error(image);
    },
    sample,
  },
  "「見たよ」を残せなかった時": {
    show: async () => {
      await open([["POST /api", failed()], feed(unseen)]);
      fireEvent.click(
        await screen.findByRole("button", { name: "きのう 19:40 のつぶやきに「見たよ」を残す" }),
      );
      await screen.findByRole("alert");
    },
    sample,
  },
  "「もっと前のつぶやき」を読み込んでいる間": {
    show: async () => {
      await open([["cursor=", pending], feed(items)]);
      await loadMore();
    },
    sample,
  },
  "「もっと前のつぶやき」を読み込めなかった時": {
    show: async () => {
      await open([["cursor=", failed()], feed(items)]);
      await loadMore();
      await screen.findByRole("alert");
    },
    sample,
  },
  いちばん前まで読んだ時: {
    show: async () => {
      await open([feed(items, null)]);
      await screen.findByText("ここが、鈴の最初のつぶやきです。");
    },
    sample,
  },
  名前と文が長い時: {
    show: async () => {
      const long = post(
        "9",
        "2026-11-07T23:05",
        "きょうは棚を三段ぶん入れ替えた。背表紙の色で並べたら、常連さんに「探しにくい」と笑われた。あしたには戻すけど、今夜だけは虹色の棚をながめながら、紅茶を一杯。",
        { fresh: true },
      );
      await open(
        [feed([long])],
        "アレクサンドラ・ミハイロヴナ",
        "古書店の店主",
        "本の匂いがする所にいます。店を閉めたあとの、静かな時間に書いています。",
      );
      await screen.findByText("古書店の店主");
    },
    sample,
  },
});
