// 板 Clips・ClipCreate の全状態を 1 件ずつ出し、板の文が画面に出ることを確かめる。
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, vi } from "vitest";

const listClipImages = vi.hoisted(() => vi.fn());
vi.mock("../server/clips", () => ({ listClipImages, listClips: vi.fn() }));
vi.mock("../server/characters", () => ({ listCharacters: vi.fn() }));

import { Route as ClipListRoute } from "../routes/clips";
import { Route as ClipCreateRoute } from "../routes/clips_/new";
import { failed, offline, pending, stubApi, type Routes } from "../test/api-stub";
import { describeBoard } from "../test/board";
import { renderAt } from "../test/render-at";
import { dismissToast } from "../lib/toast";
import { ClipCreateScreen } from "./clip-create-screen";
import { ClipListScreen } from "./clip-list-screen";
import { ToastHost } from "./toast";

import type { ClipListItem } from "../server/api-clips";
import type { CharacterListItem } from "../server/characters";

// 板の日付の書き方（きのう・曜日・M月D日）が同時に成り立つ日
const TODAY = "2026-11-07T12:00:00+09:00";
const day = (date: string) => Date.parse(`2026-${date}T12:00:00+09:00`);

const character = (id: string, name: string): CharacterListItem => ({
  id,
  name,
  avatar: null,
  tags: [],
  canEdit: true,
  playCount: 0,
});
const characters = [
  "霜月 鈴",
  "ひなた",
  "さくら",
  "霧島 澪",
  "朝比奈 紬",
  "氷室 玲",
  "橘 夜々",
  "真壁 志乃",
  "葉山 凛",
].map((name, index) => character(`char-${index}`, name));

const clip = (
  id: string,
  characterName: string,
  instruction: string,
  date: string,
  patch: Partial<ClipListItem> = {},
): ClipListItem => ({
  id,
  characterId: characters.find((item) => item.name === characterName)?.id ?? "gone",
  characterName,
  characterDeleted: false,
  status: "ok",
  instruction,
  playCount: 0,
  videoUrl: `/api/clip-media/${id}`,
  posterUrl: "/api/media/m1",
  createdAt: day(date),
  ...patch,
});
const suzu = clip("c1", "霜月 鈴", "ペンを置いて、こちらを向く", "11-06");
const hinata = clip("c2", "ひなた", "髪を耳にかけて、微笑む", "11-03");
const sakura = clip("c3", "さくら", "顔を上げて、目を細める", "10-31");
const making = clip("p1", "さくら", "手を振る", "11-07", {
  status: "processing",
  videoUrl: undefined,
});
const ready = [suzu, hinata, sakura];

const images = ["11-03", "10-30", "10-27"].map((date, index) => ({
  imageGenerationId: `g${index}`,
  messageId: `m${index}`,
  imageUrl: `/api/media/m${index}`,
  createdAt: day(date),
}));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(TODAY));
  listClipImages.mockReset().mockResolvedValue(images);
});
afterEach(() => {
  cleanup();
  dismissToast();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const play = async (name: string) => {
  const video = await waitFor(() =>
    screen.getByLabelText(`${name}のクリップ`, { selector: "video" }),
  );
  fireEvent.play(video);
  return video;
};

// 削除や中止のあとの読み直しで、一覧の中身が入れ替わるようにする
const ListHarness = ({ first, reloaded }: { first: ClipListItem[]; reloaded: ClipListItem[] }) => {
  const [clips, setClips] = useState(first);
  return (
    <>
      <ClipListScreen
        clips={clips}
        characters={characters}
        onReload={async () => setClips(reloaded)}
      />
      <ToastHost />
    </>
  );
};

const showList = async (first: ClipListItem[], routes: Routes = [], reloaded = first) => {
  stubApi([...routes, ["/play", {}], ["GET /api/clips/", { status: "processing" }]]);
  await renderAt(<ListHarness first={first} reloaded={reloaded} />, "/clips", [
    "/clips/new",
    "/chat/$id",
    "/create",
  ]);
};
const openDelete = async (routes: Routes = [], reloaded?: ClipListItem[]) => {
  await showList([making, ...ready], routes, reloaded);
  press("霜月 鈴のクリップの操作（もっと）");
  press("クリップを削除");
};

const showCreate = async (routes: Routes = []) => {
  const fetchMock = stubApi([
    ...routes,
    ["POST /api/clips", { clipId: "k1", status: "processing" }],
    ["GET /api/clips/k1", { status: "processing" }],
  ]);
  await renderAt(
    <>
      <ClipCreateScreen characters={characters} />
      <ToastHost />
    </>,
    "/clips/new",
    ["/clips", "/chat/$id", "/create"],
  );
  return fetchMock;
};
const pick = (name: string) => fireEvent.click(screen.getByRole("radio", { name }));
const fill = async () => {
  pick("霜月 鈴");
  fireEvent.click(await screen.findByRole("button", { name: "この画像をもとにする 火曜" }));
  fireEvent.change(screen.getByLabelText("動きの指定（任意）"), {
    target: { value: "ペンを置いて、こちらを向く" },
  });
};
const submit = async (routes: Routes = []) => {
  await showCreate(routes);
  await fill();
  press("クリップをつくる");
};

// 読み込みと失敗の画面は、route が実際に差す部品をそのまま描く
const showPending = async (route: typeof ClipListRoute | typeof ClipCreateRoute, at: string) => {
  const Part = route.options.pendingComponent;
  if (!Part) throw new Error("route に読み込み中の部品が無い");
  vi.useFakeTimers({ shouldAdvanceTime: true });
  await renderAt(<Part />, at, ["/create"]);
  await act(() => vi.advanceTimersByTimeAsync(5000));
};
const showError = async (route: typeof ClipListRoute | typeof ClipCreateRoute, at: string) => {
  const Part = route.options.errorComponent;
  if (!Part) throw new Error("route に失敗の部品が無い");
  await renderAt(<Part error={new Error("x")} reset={() => {}} />, at, ["/create"]);
};
const goOffline = () => vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);

describeBoard("Clips", {
  "一覧（1 本を再生している時）": {
    show: async () => {
      await showList([making, ...ready]);
      await play("霜月 鈴");
    },
  },
  "「…」を開いた時": {
    show: async () => {
      await showList([making, ...ready]);
      press("霜月 鈴のクリップの操作（もっと）");
    },
  },
  削除の確かめ: { show: () => openDelete() },
  削除している間: {
    show: async () => {
      await openDelete([["DELETE /api/clips/c1", pending]]);
      press("削除する");
    },
  },
  削除できなかった時: {
    show: async () => {
      await openDelete([["DELETE /api/clips/c1", failed()]]);
      press("削除する");
      await screen.findByText("クリップを削除できませんでした。");
    },
  },
  削除したあと: {
    show: async () => {
      await openDelete([["DELETE /api/clips/c1", {}]], [making, hinata, sakura]);
      press("削除する");
      await screen.findByText("クリップを削除しました");
    },
  },
  つくるのを止めた時: {
    show: async () => {
      await showList(
        [making, ...ready],
        [["POST /api/clips/p1/cancel", { status: "canceled" }]],
        ready,
      );
      await play("霜月 鈴");
      press("クリップをつくるのを止める");
      await screen.findByText("つくるのを止めました");
    },
  },
  つくれなかったクリップがある時: {
    show: () => showList([{ ...hinata, status: "failed", createdAt: day("11-06") }, suzu]),
  },
  再生できない時: {
    show: async () => {
      await showList([hinata]);
      fireEvent.error(await play("ひなた"));
    },
  },
  名前と動きの指定が長い時: {
    show: () =>
      showList([
        clip(
          "c4",
          "アレクサンドラ・ミハイロヴナ・ヴォルコワ",
          "窓の外の雨を見てから、ゆっくり振り向いて、少しだけ笑う",
          "10-12",
        ),
      ]),
  },
  削除された子のクリップ: {
    show: () =>
      showList([
        clip("c5", "削除された子", "カップを置いて、振り向く", "09-30", {
          characterDeleted: true,
          posterUrl: undefined,
        }),
      ]),
  },
  空の時: { show: () => showList([]) },
  "最初の 1 本をつくっている間": { show: () => showList([making]) },
  読み込みが長引いた時: {
    show: () => showPending(ClipListRoute, "/clips"),
  },
  読み込めない時: {
    show: () => showError(ClipListRoute, "/clips"),
  },
  オフラインの時: {
    show: async () => {
      goOffline();
      await showError(ClipListRoute, "/clips");
    },
  },
});

describeBoard("ClipCreate", {
  画像を選んだ所: {
    show: async () => {
      await showCreate();
      await fill();
    },
  },
  "開いた直後（まだ選んでいない）": {
    show: async () => {
      await showCreate();
    },
  },
  画像を読み込んでいる間: {
    show: async () => {
      listClipImages.mockReturnValue(new Promise(() => {}));
      await showCreate();
      pick("霜月 鈴");
    },
  },
  この子の画像がまだ無い時: {
    show: async () => {
      listClipImages.mockResolvedValue([]);
      await showCreate();
      pick("朝比奈 紬");
      await screen.findByRole("link", { name: "朝比奈 紬と話す" });
    },
  },
  画像を読み込めなかった時: {
    show: async () => {
      listClipImages.mockRejectedValue(new Error("x"));
      await showCreate();
      pick("霜月 鈴");
      await screen.findByRole("alert");
    },
  },
  つくっている間: { show: () => submit([["POST /api/clips", pending]]) },
  なかなか終わらない時: {
    show: async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      vi.setSystemTime(new Date(TODAY));
      await submit();
      await screen.findByText("クリップをつくっています");
      await act(() => vi.advanceTimersByTimeAsync(5 * 60 * 1000 + 5000));
    },
  },
  つくるのを止めた時: {
    show: async () => {
      await submit([["POST /api/clips/k1/cancel", { status: "canceled" }]]);
      await screen.findByRole("link", { name: "一覧へ" });
      press("クリップをつくるのを止める");
      await screen.findByText("つくるのを止めました");
    },
  },
  つくれなかった時: {
    show: async () => {
      await submit([["POST /api/clips", failed()]]);
      await screen.findByRole("alert");
    },
  },
  オフラインでつくれなかった時: {
    show: async () => {
      await submit([["POST /api/clips", offline]]);
      await screen.findByRole("alert");
    },
  },
  もとの画像が見つからなかった時: {
    show: async () => {
      await submit([
        ["POST /api/clips", () => Response.json({ code: "source_missing" }, { status: 404 })],
      ]);
      await screen.findByRole("alert");
    },
  },
  できあがり: {
    show: async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      vi.setSystemTime(new Date(TODAY));
      await submit([["GET /api/clips/k1", { status: "ok", videoUrl: "/api/clip-media/k1" }]]);
      await screen.findByRole("link", { name: "一覧へ" });
      await act(() => vi.advanceTimersByTimeAsync(5000));
      await play("霜月 鈴");
    },
  },
  読み込みが長引いた時: {
    show: () => showPending(ClipCreateRoute, "/clips/new"),
  },
  読み込めない時: {
    show: () => showError(ClipCreateRoute, "/clips/new"),
  },
  オフラインの時: {
    show: async () => {
      goOffline();
      await showError(ClipCreateRoute, "/clips/new");
    },
  },
});
