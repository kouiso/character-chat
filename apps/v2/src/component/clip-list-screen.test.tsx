// 板 Clips の 16 状態。
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { renderRoute } from "../test/render-route";
import { ClipListScreen } from "./clip-list-screen";
import { ClipLoadError, ClipListLoading } from "./clip-load-state";
import { dismissToast } from "../lib/toast";
import { ToastHost } from "./toast";

import type { ClipListItem } from "../server/api-clips";
import type { CharacterListItem } from "../server/characters";

const clip = (id: string, patch: Partial<ClipListItem> = {}): ClipListItem => ({
  id,
  characterId: "char-1",
  characterName: "案内役",
  characterDeleted: false,
  status: "ok",
  instruction: "手を振る",
  playCount: 0,
  videoUrl: `/api/clip-media/${id}`,
  posterUrl: "/api/media/m1",
  createdAt: Date.now(),
  ...patch,
});
const making = (id: string) => clip(id, { status: "processing", videoUrl: undefined });
const characters = [{ id: "char-1", name: "案内役", avatar: null }] as CharacterListItem[];

type Reply = { status?: number; body?: unknown } | "offline";
const calls: string[] = [];
let replies: Record<string, Reply> = {};

beforeEach(() => {
  calls.length = 0;
  replies = {};
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const key = `${init?.method ?? "GET"} ${url}`;
      calls.push(key);
      const reply = replies[key] ?? { body: { status: "processing" } };
      if (reply === "offline") throw new TypeError("Failed to fetch");
      return Response.json(reply.body ?? {}, { status: reply.status ?? 200 });
    }),
  );
});
afterEach(() => {
  cleanup();
  dismissToast();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const show = async (clips: ClipListItem[], onReload = vi.fn(async () => {})) => {
  const view = await renderRoute(
    <>
      <ClipListScreen clips={clips} characters={characters} onReload={onReload} />
      <ToastHost />
    </>,
    "/clips",
    ["/clips/new", "/chat/$id", "/create"],
  );
  return { ...view, onReload };
};
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const video = () => {
  const element = document.querySelector("video");
  if (!element) throw new Error("video が無い");
  return element;
};
const openDeleteConfirm = () => {
  press("案内役のクリップの操作（もっと）");
  press("クリップを削除");
};

describe("クリップの一覧", () => {
  it("一覧（1 本を再生している時）: 作成中の札と、再生中の位置と一時停止を出す", async () => {
    await show([making("p1"), clip("c1")]);
    expect(screen.getByText("1 本をつくっています")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "クリップをつくるのを止める" })).toHaveTextContent(
      "止める",
    );
    expect(screen.getByText("手を振る")).toBeInTheDocument();
    expect(screen.getByText("きょう")).toBeInTheDocument();
    expect(screen.queryByRole("progressbar", { name: "再生の位置" })).not.toBeInTheDocument();
    await waitFor(() => video());
    fireEvent.play(video());
    Object.defineProperty(video(), "duration", { value: 10, configurable: true });
    Object.defineProperty(video(), "currentTime", { value: 4, configurable: true });
    fireEvent.timeUpdate(video());
    expect(screen.getByRole("progressbar", { name: "再生の位置" })).toHaveAttribute(
      "aria-valuenow",
      "40",
    );
    expect(screen.getByRole("button", { name: "案内役のクリップを一時停止" })).toBeInTheDocument();
    expect(calls).toContain("POST /api/clips/c1/play");
  });

  it("「…」を開いた時: 話す先と削除を出し、閉じられる", async () => {
    await show([clip("c1")]);
    press("案内役のクリップの操作（もっと）");
    expect(screen.getByRole("dialog", { name: "案内役のクリップ" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "案内役と話す" })).toHaveAttribute(
      "href",
      "/chat/char-1",
    );
    press("クリップの操作を閉じる");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("削除の確かめ: 消える物と残る物を出し、やめると何も消さない", async () => {
    await show([clip("c1")]);
    openDeleteConfirm();
    expect(screen.getByRole("alertdialog")).toHaveTextContent("このクリップを削除しますか？");
    expect(screen.getByText("このクリップが消えます。元に戻せません。")).toBeInTheDocument();
    expect(screen.getByText("元の画像はアルバムに残ります。")).toBeInTheDocument();
    press("やめる");
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(calls).toEqual([]);
  });

  it("削除している間: 文を変え、二度押しても 1 回だけ送る", async () => {
    let release = () => {};
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (url: string, init?: RequestInit) =>
          new Promise<Response>((resolve) => {
            calls.push(`${init?.method} ${url}`);
            release = () => resolve(Response.json({}));
          }),
      ),
    );
    await show([clip("c1")]);
    openDeleteConfirm();
    const button = screen.getByRole("button", { name: "削除する" });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(screen.getByRole("button", { name: "削除しています" })).toBeDisabled();
    expect(calls).toEqual(["DELETE /api/clips/c1"]);
    await act(async () => release());
  });

  it("削除できなかった時: 残っている事を出し、もう一度で消せる", async () => {
    replies["DELETE /api/clips/c1"] = { status: 500 };
    const { onReload } = await show([clip("c1")]);
    openDeleteConfirm();
    press("削除する");
    await screen.findByText("クリップを削除できませんでした。");
    expect(screen.getByText("クリップは残っています。")).toBeInTheDocument();
    expect(onReload).not.toHaveBeenCalled();
    replies["DELETE /api/clips/c1"] = { body: {} };
    press("もう一度");
    await waitFor(() => expect(onReload).toHaveBeenCalled());
  });

  it("削除したあと: 知らせを出して読み直す", async () => {
    const { onReload } = await show([clip("c1")]);
    openDeleteConfirm();
    press("削除する");
    await screen.findByText("クリップを削除しました");
    expect(onReload).toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("つくるのを止めた時: 止めた札を出し、もう一度つくるで作り直す", async () => {
    replies["POST /api/clips/p1/cancel"] = { body: { status: "canceled" } };
    replies["POST /api/clips/p1/retry"] = { body: { clipId: "n1", status: "processing" } };
    const { onReload } = await show([making("p1"), clip("c1")]);
    press("クリップをつくるのを止める");
    await screen.findByText("つくるのを止めました");
    expect(screen.queryByText("1 本をつくっています")).not.toBeInTheDocument();
    press("もう一度つくる");
    await waitFor(() => expect(calls).toContain("POST /api/clips/p1/retry"));
    await waitFor(() => expect(screen.queryByText("つくるのを止めました")).not.toBeInTheDocument());
    expect(onReload).toHaveBeenCalledTimes(2);
  });

  it("つくるのを止めた時: 止められなければ作成中のまま知らせる", async () => {
    replies["POST /api/clips/p1/cancel"] = "offline";
    await show([making("p1")]);
    press("クリップをつくるのを止める");
    await screen.findByText("つくるのを止められませんでした。");
    expect(screen.getByText("1 本をつくっています")).toBeInTheDocument();
  });

  const stopBoth = async () => {
    replies["POST /api/clips/p1/cancel"] = { body: { status: "canceled" } };
    replies["POST /api/clips/p2/cancel"] = { body: { status: "canceled" } };
    await show([making("p1"), making("p2")]);
    press("クリップをつくるのを止める");
    await screen.findByText("つくるのを止めました");
    await waitFor(() => expect(calls).toContain("POST /api/clips/p2/cancel"));
  };

  it.each([502, 409])(
    "つくるのを止めた時: 1 本目の作り直しが %i でも残りを作り直し、札を残さない",
    async (status) => {
      replies["POST /api/clips/p1/retry"] = { status };
      await stopBoth();
      press("もう一度つくる");
      await screen.findByText("クリップをつくれませんでした。");
      expect(calls).toContain("POST /api/clips/p2/retry");
      await waitFor(() =>
        expect(screen.queryByText("つくるのを止めました")).not.toBeInTheDocument(),
      );
    },
  );

  it("つくるのを止めた時: 作り直せなかった分だけ、次の「もう一度つくる」で送り直す", async () => {
    replies["POST /api/clips/p1/retry"] = { status: 500 };
    await stopBoth();
    press("もう一度つくる");
    await screen.findByText("クリップをつくれませんでした。");
    expect(calls).toContain("POST /api/clips/p2/retry");
    calls.length = 0;
    replies["POST /api/clips/p1/retry"] = { body: { clipId: "n1", status: "processing" } };
    press("もう一度つくる");
    await waitFor(() => expect(screen.queryByText("つくるのを止めました")).not.toBeInTheDocument());
    expect(calls).toEqual(["POST /api/clips/p1/retry"]);
  });

  it("つくれなかったクリップがある時: 子と日付を出し、閉じるともう一度が効く", async () => {
    replies["POST /api/clips/f1/dismiss"] = { body: {} };
    replies["POST /api/clips/f1/retry"] = { status: 502 };
    const { onReload } = await show([clip("f1", { status: "failed" }), clip("c1")]);
    expect(screen.getByRole("alert")).toHaveTextContent("クリップを 1 本つくれませんでした。");
    expect(screen.getByText("案内役・きょう")).toBeInTheDocument();
    press("もう一度");
    await screen.findByText("クリップをつくれませんでした。");
    expect(onReload).toHaveBeenCalled();
    press("閉じる");
    await waitFor(() => expect(calls).toContain("POST /api/clips/f1/dismiss"));
  });

  it("再生できない時: クリップが残る事を出し、もう一度で取り直す", async () => {
    await show([clip("c1")]);
    await waitFor(() => video());
    fireEvent.error(video());
    expect(screen.getByText("クリップを再生できませんでした。")).toBeInTheDocument();
    expect(screen.getByText("クリップは残っています。")).toBeInTheDocument();
    press("もう一度");
    await waitFor(() => expect(video().getAttribute("src")).toContain("retry=1"));
  });

  it("名前と動きの指定が長い時: 1 行に収める部品で出し、「…」は残る", async () => {
    const name = "とても長い名前の案内役".repeat(3);
    await show([clip("c1", { characterName: name, characterId: "none" })]);
    expect(screen.getByText(name)).toHaveClass("v2-make-row-name");
    expect(
      screen.getByRole("button", { name: `${name}のクリップの操作（もっと）` }),
    ).toBeInTheDocument();
  });

  it("削除された子のクリップ: 顔と止め絵を使わず、話す先を出さない", async () => {
    await show([
      clip("c1", { characterDeleted: true, characterName: "削除された子", posterUrl: undefined }),
    ]);
    await waitFor(() => video());
    expect(video()).not.toHaveAttribute("poster");
    expect(video()).toHaveAttribute("preload", "none");
    expect(document.querySelector("img")).toBeNull();
    press("削除された子のクリップの操作（削除）");
    expect(screen.queryByRole("link", { name: /と話す/u })).not.toBeInTheDocument();
  });

  it("空の時: 最初の 1 本をつくる先を出す", async () => {
    await show([]);
    expect(screen.getByText("まだ、クリップはありません")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "最初の 1 本をつくる" })).toHaveAttribute(
      "href",
      "/clips/new",
    );
  });

  it("最初の 1 本をつくっている間: 作成中の札と案内とつくる先を出す", async () => {
    await show([making("p1")]);
    expect(screen.getByText("1 本をつくっています")).toBeInTheDocument();
    expect(screen.getByText("できあがると、ここに並びます。")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "クリップをつくる" })).toBeInTheDocument();
  });

  it("一覧を開いている間に出来上がったら読み直す", async () => {
    replies["GET /api/clips/p1"] = { body: { status: "ok" } };
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { onReload } = await show([making("p1")]);
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(onReload).toHaveBeenCalled();
  });

  it("読み込みが長引いた時: 題と帯の札を出す", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const retry = vi.fn();
    await renderRoute(<ClipListLoading onRetry={retry} />, "/clips", ["/create"]);
    expect(screen.queryByText("時間がかかっています。")).not.toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(screen.getByRole("heading", { name: "クリップ" })).toBeInTheDocument();
    expect(screen.getByText("時間がかかっています。")).toBeInTheDocument();
    press("もう一度");
    expect(retry).toHaveBeenCalled();
  });

  it("読み込めない時: 失敗の文とやり直しを出す", async () => {
    const retry = vi.fn();
    await renderRoute(
      <ClipLoadError title="クリップ" message="クリップを読み込めませんでした。" onRetry={retry} />,
      "/clips",
      ["/create"],
    );
    expect(screen.getByRole("alert")).toHaveTextContent("クリップを読み込めませんでした。");
    press("もう一度");
    expect(retry).toHaveBeenCalled();
  });

  it("オフラインの時: つながったら読み込める事を出す", async () => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    await renderRoute(
      <ClipLoadError
        title="クリップ"
        message="クリップを読み込めませんでした。"
        onRetry={vi.fn()}
      />,
      "/clips",
      ["/create"],
    );
    expect(screen.getByRole("alert")).toHaveTextContent("オフラインです。");
    expect(screen.getByText("つながったら、もう一度読み込めます。")).toBeInTheDocument();
  });
});
