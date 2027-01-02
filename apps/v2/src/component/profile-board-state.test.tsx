// 板 Profile の 13 状態と、その操作が 1 回だけ走ること。
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { dismissToast } from "../lib/toast";
import { failed, pending, stubApi, type Routes } from "../test/api-stub";
import { describeBoard } from "../test/board";
import { renderAt } from "../test/render-at";

import { ProfileGone, ProfileLoading, ProfileScreen } from "./profile-screen";
import { SLOW_STATE_MS } from "./screen-state";
import { clearOpeningsCache } from "./start-sheet";
import { ToastHost } from "./toast";

import type { ProfileCharacter } from "../server/characters";

// 板は画面がそろった姿なので、4 行とも出した形で確かめる (出さない形は unfinished-features の試験)
vi.mock("./unfinished-features", () => ({
  READY_LIFE_PATHS: new Set(["feed", "diary", "call-schedule", "anniversary"]),
}));

afterEach(() => {
  cleanup();
  dismissToast();
  clearOpeningsCache();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

type Sample = { character: ProfileCharacter; latest: string; scenes: string[] };

const rin: Sample = {
  character: {
    id: "rin",
    name: "霜月 鈴",
    avatar: "rin.png",
    headline: "夜型のイラストレーター",
    intro:
      "昼に寝て、夜に描く。口数は少ないけれど、来た人のぶんのコーヒーは黙って淹れる。締め切りの前は機嫌が悪い。",
    greeting: "「ん。…来たんだ。\n座れば」",
    tags: ["再会", "そっけない"],
    official: true,
  },
  latest: "金曜の夜・鈴の部屋",
  scenes: ["金曜の夜、鈴の部屋で", "締め切り明けの朝、コンビニの前で", "雨の夜、駅の改札で"],
};

const sakura: Sample = {
  character: {
    id: "sakura",
    name: "さくら",
    avatar: "sakura.png",
    headline: "カフェの店員",
    intro:
      "駅前のカフェで、朝いちばんに店を開ける。常連の注文は顔で覚えていて、疲れていそうな日は、何も聞かずに甘いほうを出してくる。",
    greeting: "「いらっしゃい。\n…いつもの席、あいてるよ」",
    tags: ["再会", "甘々"],
    official: false,
  },
  latest: "閉店まぎわのカフェ",
  scenes: ["閉店まぎわのカフェで", "雨宿りの軒先で、ばったり", "休みの日、本屋の前で"],
};

const rei: Sample = {
  character: {
    id: "rei",
    name: "氷室 玲",
    avatar: null,
    headline: "取引先のプランナー",
    intro:
      "取引先で企画を束ねている。会議では隙を見せないのに、打ち合わせのあとの一杯には、わりと付き合ってくれる。",
    greeting: "「打ち合わせ、長引きましたね。\nこのあと、空いてます？」",
    tags: ["職場", "強気"],
    official: true,
  },
  latest: "",
  scenes: [
    "打ち合わせ帰りの夜、ビルの前で",
    "金曜の夜、駅前のバーで",
    "出張先の、ホテルのラウンジで",
  ],
};

const long: Sample = {
  character: {
    id: "eleonora",
    name: "エレオノーラ・ヴァレンティーナ",
    avatar: null,
    headline: "週末だけ開く、路地裏の小さなバーのバーテンダー",
    intro:
      "路地裏の小さなバーを、週末だけひとりで開けている。平日は翻訳の仕事で、ほとんど家から出ない。口は悪いのに、帰りぎわにはかならず「気をつけて」と言う。常連の好みは一度で覚えて、二度目からは何も聞かずに出してくる。",
    greeting:
      "「いらっしゃい。…はじめてだよね。今夜はもう看板を下ろしたから、好きな席に座っていいよ。何にする？ 決まらないなら、こっちで勝手につくるけど」",
    tags: ["初対面", "そっけない", "強気", "職場", "再会", "ツンデレ"],
    official: false,
  },
  latest: "週末の夜、路地裏のバーのカウンターで、閉店のあとに二人きり",
  scenes: [
    "週末の夜、路地裏のバーのカウンターで、閉店のあとに二人きり",
    "雨の平日、駅前の本屋で、同じ本に手をのばして",
    "深夜の帰り道で、ばったり",
  ],
};

// 金曜の昼（日本時間）に固定する。「きのう」と「火曜」はここから数える
const NOW = Date.parse("2026-11-06T03:00:00Z");
const DAY = 86_400_000;

type Options = {
  sample?: Sample;
  talked?: number;
  daysAgo?: number;
  pinned?: boolean;
  saved?: boolean;
  routes?: Routes;
};

// 移った先の道を見るために、描いた router の現在地を持っておく
let location: () => { pathname: string; search: unknown };

const open = async ({
  sample = rin,
  talked = 2,
  daysAgo = 1,
  pinned = true,
  saved = false,
  routes = [],
}: Options = {}) => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  const fetchMock = stubApi([
    ...routes,
    ["/openings", { openings: sample.scenes.map((scene) => ({ scene, relation: "友だち" })) }],
  ]);
  const conversations = Array.from({ length: talked }, (_, index) => ({
    id: `c${index}`,
    name: index === 0 ? sample.latest : `前の会話 ${index}`,
    updatedAt: NOW - (daysAgo + index) * DAY,
  }));
  const view = await renderAt(
    <>
      <ProfileScreen
        character={sample.character}
        conversations={conversations}
        pinned={pinned}
        saved={saved}
      />
      <ToastHost />
    </>,
    `/characters/${sample.character.id}`,
    ["/chat/$id", "/characters/$id/edit", "/my"],
  );
  // 長い会話名は下の帯にも同じ文が出る
  await screen.findAllByText(sample.scenes[0] ?? "");
  location = () => view.router.state.location;
  return fetchMock;
};

const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const openMenu = (sample: Sample = rin) => press(`${sample.character.name}のメニュー`);
const inMenu = (name: RegExp | string) =>
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name }));
const sent = (fetchMock: ReturnType<typeof stubApi>, method: string, part: string) =>
  fetchMock.mock.calls.filter(
    ([url, init]) => init?.method === method && String(url).includes(part),
  ).length;

const own = { sample: sakura, talked: 1, daysAgo: 3, pinned: false };

describeBoard("Profile", {
  "公式の子・話したことがある（いつもの子にしている）": {
    show: async () => void (await open()),
  },
  "つくった子・話したことがある": {
    show: async () => void (await open(own)),
    sample: ["甘々"],
  },
  まだ話していない子: {
    show: async () => void (await open({ sample: rei, talked: 0, pinned: false })),
  },
  "長い名前と長い文（絵が無い子）": {
    show: async () => void (await open({ sample: long })),
  },
  "「…」をひらいた時（公式の子）": {
    show: async () => {
      await open();
      openMenu();
    },
  },
  "「…」をひらいた時（つくった子）": {
    show: async () => {
      await open(own);
      openMenu(sakura);
    },
  },
  "「とっておく」を押した直後": {
    show: async () => {
      await open({ routes: [["PUT /api/characters/rin/keep", { kept: true }]] });
      openMenu();
      inMenu("とっておく");
      await screen.findByText("霜月 鈴をとっておきました");
    },
  },
  "「…」をひらいた時（とっておいた子）": {
    show: async () => {
      await open({ saved: true });
      openMenu();
    },
  },
  いつもの子にできなかった時: {
    show: async () => {
      await open({ ...own, routes: [["PATCH /api/characters/sakura/pin", failed()]] });
      press("さくらをいつもの子にする");
      await screen.findByRole("alert");
    },
  },
  自分用にコピーしている間: {
    show: async () => {
      await open({ routes: [["POST /api/catalog/rin/fork", pending]] });
      openMenu();
      inMenu("自分用にコピー");
    },
  },
  自分用にコピーできなかった時: {
    show: async () => {
      await open({ routes: [["POST /api/catalog/rin/fork", failed()]] });
      openMenu();
      inMenu("自分用にコピー");
      await screen.findByRole("alert");
    },
  },
  読み込み中: {
    show: async () => {
      await renderAt(<ProfileLoading />, "/characters/rin", []);
    },
  },
  削除した子をひらいた時: {
    show: async () => {
      await renderAt(<ProfileGone />, "/characters/rin", ["/catalog"]);
    },
  },
});

describe("プロフィールの操作", () => {
  it("コピーは続けて押しても 1 回だけ送る", async () => {
    const fetchMock = await open({ routes: [["POST /api/catalog/rin/fork", pending]] });
    openMenu();
    inMenu("自分用にコピー");
    openMenu();
    inMenu("自分用にコピー");
    expect(sent(fetchMock, "POST", "/fork")).toBe(1);
  });

  // 知らせは着いた先の編集画面が出すので、ここでは出さず印だけ渡す
  it("コピーできたら印を付けて編集の道へ移り、ここでは知らせない", async () => {
    await open({ routes: [["POST /api/catalog/rin/fork", { id: "copy-1" }]] });
    openMenu();
    inMenu("自分用にコピー");
    await waitFor(() => expect(location().pathname).toBe("/characters/copy-1/edit"));
    expect(location().search).toEqual({ copied: true });
    expect(screen.queryByText("自分用にコピーしました")).not.toBeInTheDocument();
  });

  it("とっておくは「元に戻す」で外せる", async () => {
    const fetchMock = await open({
      routes: [
        ["PUT /api/characters/rin/keep", { kept: true }],
        ["DELETE /api/characters/rin/keep", { kept: false }],
      ],
    });
    openMenu();
    inMenu("とっておく");
    fireEvent.click(await screen.findByRole("button", { name: "元に戻す" }));
    await waitFor(() => expect(sent(fetchMock, "DELETE", "/keep")).toBe(1));
    openMenu();
    expect(within(screen.getByRole("dialog")).getByText("とっておく")).toBeInTheDocument();
  });

  it("いつもの子にすると札の形が替わる", async () => {
    await open({
      pinned: false,
      routes: [["PATCH /api/characters/rin/pin", { pinned: true }]],
    });
    press("霜月 鈴をいつもの子にする");
    expect(
      await screen.findByRole("button", { name: "霜月 鈴をいつもの子から外す" }),
    ).toHaveAttribute("aria-pressed", "true");
  });

  it("まだ話していない子の暮らしはつぶやきだけ", async () => {
    await open({ sample: rei, talked: 0 });
    const life = screen.getByRole("navigation", { name: "氷室 玲の暮らし" });
    expect(within(life).getAllByRole("link")).toHaveLength(1);
  });

  it("読み込みが長引いた時は帯の「もう一度」を足す", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await renderAt(<ProfileLoading />, "/characters/rin", []);
    await act(() => vi.advanceTimersByTimeAsync(SLOW_STATE_MS));
    expect(screen.getByRole("button", { name: "もう一度" })).toBeInTheDocument();
  });
});
