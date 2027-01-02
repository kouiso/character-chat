// 板 ClipCreate の 15 状態。
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const listClipImages = vi.hoisted(() => vi.fn());
vi.mock("../server/clips", () => ({ listClipImages }));

import { renderRoute } from "../test/render-route";
import { ClipCreateScreen } from "./clip-create-screen";
import { ClipCreateLoading, ClipLoadError } from "./clip-load-state";
import { dismissToast } from "../lib/toast";
import { ToastHost } from "./toast";

import type { CharacterListItem } from "../server/characters";

const characters = [{ id: "char-1", name: "案内役", avatar: null }] as CharacterListItem[];
const images = [
  { imageGenerationId: "g1", messageId: "m1", imageUrl: "/api/media/m1", createdAt: Date.now() },
];

type Reply = { status?: number; body?: unknown } | "offline";
const calls: string[] = [];
let replies: Record<string, Reply> = {};

beforeEach(() => {
  calls.length = 0;
  replies = { "POST /api/clips": { body: { clipId: "k1", status: "processing" } } };
  listClipImages.mockReset().mockResolvedValue(images);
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

const show = () =>
  renderRoute(
    <>
      <ClipCreateScreen characters={characters} />
      <ToastHost />
    </>,
    "/clips/new",
    ["/clips", "/chat/$id", "/create"],
  );
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const pickCharacter = () => fireEvent.click(screen.getByRole("radio", { name: "案内役" }));
const fill = async () => {
  pickCharacter();
  fireEvent.click(await screen.findByRole("button", { name: /この画像をもとにする/u }));
  fireEvent.change(screen.getByLabelText("動きの指定（任意）"), { target: { value: "手を振る" } });
};
const submit = async () => {
  await fill();
  press("クリップをつくる");
};
const tick = () => act(() => vi.advanceTimersByTimeAsync(5000));
const posts = () => calls.filter((call) => call === "POST /api/clips");

describe("クリップをつくる", () => {
  it("画像を選んだ所: 選んだ札を押した形にし、つくれる", async () => {
    await show();
    await fill();
    expect(screen.getByRole("radio", { name: "案内役" })).toBeChecked();
    expect(screen.getByText("新しい順")).toBeInTheDocument();
    expect(screen.getByRole("list", { name: "もとにする画像" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "クリップをつくる" })).toBeEnabled();
  });

  it("開いた直後（まだ選んでいない）: 案内を出して押せない", async () => {
    await show();
    expect(screen.getByText("先にキャラを選んでください。")).toBeInTheDocument();
    expect(screen.getByText("キャラと画像を選ぶと、つくれます。")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "クリップをつくる" })).toBeDisabled();
  });

  it("画像を読み込んでいる間: 骨組みを出す", async () => {
    listClipImages.mockReturnValue(new Promise(() => {}));
    await show();
    pickCharacter();
    expect(screen.getByRole("status", { name: "読み込んでいます" })).toBeInTheDocument();
    expect(screen.getByText("新しい順")).toBeInTheDocument();
  });

  it("この子の画像がまだ無い時: 話す先を出す", async () => {
    listClipImages.mockResolvedValue([]);
    await show();
    pickCharacter();
    expect(await screen.findByRole("link", { name: "案内役と話す" })).toBeInTheDocument();
    expect(screen.getByText(/この子の画像はまだありません。/u)).toBeInTheDocument();
  });

  it("画像を読み込めなかった時: もう一度で取り直す", async () => {
    listClipImages.mockRejectedValueOnce(new Error("x"));
    await show();
    pickCharacter();
    expect(await screen.findByRole("alert")).toHaveTextContent("画像を読み込めませんでした。");
    press("もう一度");
    expect(
      await screen.findByRole("button", { name: /この画像をもとにする/u }),
    ).toBeInTheDocument();
  });

  it("つくっている間: 止めると一覧への道を出し、二度押しても 1 本だけ作る", async () => {
    await show();
    await fill();
    const button = screen.getByRole("button", { name: "クリップをつくる" });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(await screen.findByText("クリップをつくっています")).toBeInTheDocument();
    expect(screen.getByText("手を振る")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "クリップをつくるのを止める" })).toBeInTheDocument();
    expect(screen.getByText(/この画面を閉じても/u)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "一覧へ" })).toBeInTheDocument();
    expect(posts()).toHaveLength(1);
  });

  it("なかなか終わらない時: 失敗にせず、まだつくっている事を出す", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await show();
    await submit();
    await screen.findByText("クリップをつくっています");
    await act(() => vi.advanceTimersByTimeAsync(5 * 60 * 1000 + 5000));
    expect(screen.getByText("まだつくっています")).toBeInTheDocument();
    expect(screen.getByText("このまま待てます。")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "クリップをつくるのを止める" })).toBeInTheDocument();
  });

  it("つくるのを止めた時: 後から出来上がりが届いても止めたまま", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    replies["POST /api/clips/k1/cancel"] = { body: { status: "canceled" } };
    await show();
    await submit();
    await screen.findByText("クリップをつくっています");
    press("クリップをつくるのを止める");
    await screen.findByText("つくるのを止めました");
    replies["GET /api/clips/k1"] = { body: { status: "ok", videoUrl: "/api/clip-media/k1" } };
    await tick();
    expect(screen.queryByText("できました")).not.toBeInTheDocument();
    press("もう一度つくる");
    await waitFor(() => expect(posts()).toHaveLength(2));
  });

  it("つくるのを止めた時: id が届く前に止めても、届いた id を止める", async () => {
    let release = () => {};
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init?: RequestInit) => {
        calls.push(`${init?.method} ${url}`);
        if (url !== "/api/clips") {
          return Promise.resolve(Response.json({ status: "canceled" }));
        }
        return new Promise<Response>((resolve) => {
          release = () => resolve(Response.json({ clipId: "k1" }));
        });
      }),
    );
    await show();
    await submit();
    press("クリップをつくるのを止める");
    expect(screen.getByText("つくるのを止めました")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "一覧へ" })).toBeDisabled();
    await act(async () => release());
    await waitFor(() => expect(calls).toContain("POST /api/clips/k1/cancel"));
    expect(screen.getByRole("link", { name: "一覧へ" })).toBeInTheDocument();
  });

  it("つくれなかった時: 入れた内容を残し、もう一度でつくって前の失敗を閉じる", async () => {
    replies["POST /api/clips"] = { status: 502, body: { clipId: "bad1" } };
    await show();
    await submit();
    expect(await screen.findByRole("alert")).toHaveTextContent("クリップをつくれませんでした。");
    expect(screen.getByText("入れた内容は残っています。")).toBeInTheDocument();
    expect(screen.getByLabelText("動きの指定（任意）")).toHaveValue("手を振る");
    replies["POST /api/clips"] = { body: { clipId: "k1", status: "processing" } };
    press("もう一度");
    await waitFor(() => expect(posts()).toHaveLength(2));
    await waitFor(() => expect(calls).toContain("POST /api/clips/bad1/dismiss"));
  });

  it("オフラインでつくれなかった時: つながったら作れる事を出す", async () => {
    replies["POST /api/clips"] = "offline";
    await show();
    await submit();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("オフラインです。");
    expect(alert).toHaveTextContent("入れた内容は残っています。");
    expect(alert).toHaveTextContent("つながったら、もう一度つくれます。");
  });

  it("もとの画像が見つからなかった時: 画像を選び直せる", async () => {
    replies["POST /api/clips"] = { status: 404, body: { code: "source_missing" } };
    await show();
    await submit();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "もとの画像が見つかりませんでした。",
    );
    expect(screen.getByText("ほかの画像を選ぶと、つくれます。")).toBeInTheDocument();
    press("画像を選び直す");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    await waitFor(() => expect(listClipImages).toHaveBeenCalledTimes(2));
    expect(screen.getByRole("button", { name: "クリップをつくる" })).toBeDisabled();
  });

  it("できあがり: 再生と、もう 1 本・一覧への道を出す", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    replies["GET /api/clips/k1"] = { body: { status: "ok", videoUrl: "/api/clip-media/k1" } };
    await show();
    await submit();
    await screen.findByText("クリップをつくっています");
    await tick();
    expect(screen.getByRole("heading", { name: "できました" })).toBeInTheDocument();
    expect(document.querySelector("video")).toHaveAttribute("src", "/api/clip-media/k1");
    expect(screen.getByRole("progressbar", { name: "再生の位置" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "一覧へ" })).toBeInTheDocument();
    press("もう 1 本つくる");
    expect(screen.getByLabelText("動きの指定（任意）")).toHaveValue("");
  });

  it("読み込みが長引いた時: 題と帯の札を出す", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await renderRoute(<ClipCreateLoading onRetry={vi.fn()} />, "/clips/new", ["/create"]);
    await tick();
    expect(screen.getByRole("heading", { name: "クリップをつくる" })).toBeInTheDocument();
    expect(screen.getByText("時間がかかっています。")).toBeInTheDocument();
  });

  it("読み込めない時: 失敗の文とやり直しを出す", async () => {
    const retry = vi.fn();
    await renderRoute(
      <ClipLoadError
        title="クリップをつくる"
        message="画像を読み込めませんでした。"
        onRetry={retry}
      />,
      "/clips/new",
      ["/create"],
    );
    expect(screen.getByRole("alert")).toHaveTextContent("画像を読み込めませんでした。");
    press("もう一度");
    expect(retry).toHaveBeenCalled();
  });

  it("オフラインの時: つながったら読み込める事を出す", async () => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    await renderRoute(
      <ClipLoadError
        title="クリップをつくる"
        message="画像を読み込めませんでした。"
        onRetry={vi.fn()}
      />,
      "/clips/new",
      ["/create"],
    );
    expect(screen.getByRole("alert")).toHaveTextContent("オフラインです。");
    expect(screen.getByText("つながったら、もう一度読み込めます。")).toBeInTheDocument();
  });
});
