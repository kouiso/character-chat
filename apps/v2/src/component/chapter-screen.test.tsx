// #326: 板 ChapterEdit の 32 状態。実際のルート定義を組んで出す。
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { currentToast, dismissToast } from "../lib/toast";
import { Route as ChapterRoute } from "../routes/stories/$id_/chapters/$cid";

import type { ChapterRow, StoryDetailRow } from "../server/api-stories";
import type { AnyRootRoute } from "@tanstack/react-router";

const server = vi.hoisted(() => ({ story: null as unknown, load: "ok" as "ok" | "fail" | "wait" }));
vi.mock("../server/stories", () => ({
  getStory: () => {
    if (server.load === "fail") return Promise.reject(new Error("load"));
    if (server.load === "wait") return new Promise(() => {});
    return Promise.resolve(server.story);
  },
}));

const chapter = (patch: Partial<ChapterRow> = {}): ChapterRow => ({
  id: "ch2",
  ord: 1,
  title: "帰り道",
  body: "公園を抜けて帰る。",
  narration: "紙袋をふたつ持って歩きだした。",
  imageKey: "images/a.png",
  comicKeys: JSON.stringify(["images/1.png", "images/2.png", "images/3.png", "images/4.png"]),
  videoKey: "videos/a.mp4",
  videoTaskId: null,
  updatedAt: 0,
  ...patch,
});
const blank = { imageKey: null, comicKeys: null, videoKey: null };

const story = (patch: Partial<ChapterRow> = {}, rest: Partial<StoryDetailRow> = {}) => ({
  id: "story-1",
  title: "公園の記録",
  characterId: "char-1",
  characterName: "案内役",
  worldview: "",
  createdAt: 0,
  updatedAt: 0,
  chapters: [chapter({ id: "ch1", ord: 0, title: "朝" }), chapter(patch)],
  ...rest,
});

type Call = { method: string; path: string; body: unknown };
const calls: Call[] = [];
let reply: (call: Call) => Response | Promise<Response>;
const ok = (body: unknown = { ok: true }, status = 200) => Response.json(body, { status });
const down = (status = 500) => ok({ error: "x" }, status);
const pending = () => new Promise<Response>(() => {});
const made = (call: Call) => {
  if (call.path.endsWith("/illustration")) return ok({ imageKey: "images/new.png" });
  if (call.path.endsWith("/comic")) return ok({ panels: ["a", "b", "c", "d"] });
  return ok({ status: "ok" });
};

beforeEach(() => {
  calls.length = 0;
  window.scrollTo = () => {};
  server.story = story();
  server.load = "ok";
  reply = made;
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const call = {
      method: init?.method ?? "GET",
      path: url.split("?")[0],
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    return reply(call);
  });
});

afterEach(() => {
  cleanup();
  dismissToast();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const show = async (cid = "ch2") => {
  const root = createRootRoute({ component: Outlet });
  const stub = (to: string, text: string) =>
    createRoute({
      getParentRoute: (): AnyRootRoute => root,
      path: to,
      component: () => <p>{text}</p>,
    });
  // 生成される routeTree と同じ形で差し込む（親の下に入れ子にしない）
  Object.assign(ChapterRoute.options, {
    id: "/stories/$id_/chapters/$cid",
    path: "/stories/$id/chapters/$cid",
    getParentRoute: (): AnyRootRoute => root,
  });
  const router = createRouter({
    routeTree: root.addChildren([
      ChapterRoute,
      stub("/stories/$id", "ストーリーの編集の画面"),
      stub("/characters/$id/edit", "キャラの画面"),
    ]),
    history: createMemoryHistory({ initialEntries: [`/stories/story-1/chapters/${cid}`] }),
  });
  render(<RouterProvider router={router} />);
  await act(async () => {
    void router.load();
    await Promise.resolve();
  });
  return router;
};

const text = (value: string | RegExp) => screen.findByText(value);
const button = (name: string | RegExp) => screen.findByRole("button", { name });
const none = (name: string | RegExp) => expect(screen.queryByRole("button", { name })).toBeNull();
const press = async (name: string | RegExp) => {
  const target = await button(name);
  await act(async () => {
    fireEvent.click(target);
  });
};
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByRole("textbox", { name: label }), { target: { value } });
const sent = (method: string, tail: string) =>
  calls.filter((call) => call.method === method && call.path.endsWith(tail));

// 描いている途中の要求。返事は後から届ける
const hold = () => {
  let release: (res: Response) => void = () => {};
  const promise = new Promise<Response>((resolve) => {
    release = resolve;
  });
  return { promise, release: (res: Response) => act(async () => release(res)) };
};

describe("章の編集（板 ChapterEdit）", () => {
  it("章の編集: 第N章の頭・欄と数え・挿絵と4コマとクリップの行を出す", async () => {
    await show();
    expect((await screen.findByRole("heading", { level: 1 })).textContent).toBe("第2章");
    await text("公園の記録");
    expect(screen.getByRole("textbox", { name: "章タイトル" })).toHaveProperty("value", "帰り道");
    await text("9 / 10,000");
    await text("章のはじめに置く、短い語りです。");
    await text("挿絵・4コマ・クリップ");
    await text("保存した本文とナレーションから描きます。");
    await button("挿絵を描き直す");
    await button("4コマを描き直す");
    await button("クリップをつくり直す");
    await press("挿絵を大きく見る");
    expect(within(screen.getByRole("dialog")).getByRole("img").getAttribute("src")).toBe(
      "/api/chapter-media/ch2?v=images%2Fa.png",
    );
  });

  it("右上の「…」を開いた時: 章の名前と「章を削除」を出す", async () => {
    await show();
    await press("章の操作（削除）");
    const sheet = screen.getByRole("dialog", { name: "第2章 帰り道" });
    expect(within(sheet).getByRole("button", { name: "章を削除" })).toBeTruthy();
    fireEvent.click(within(sheet).getByRole("button", { name: "操作を閉じる" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("足したばかりの章: 「まだありません」と、本文を保存すると描ける案内を出す", async () => {
    server.story = story({ ...blank, title: "", body: "", narration: "" });
    await show();
    await text("本文を書いて保存すると、描けます。");
    expect(screen.getAllByText("まだありません")).toHaveLength(3);
    expect(screen.getByPlaceholderText("無題")).toBeTruthy();
    expect(screen.getByPlaceholderText("この章の本文").classList.contains("blank")).toBe(true);
    expect(screen.getByPlaceholderText("例: 雨は夜になっても止まない。")).toBeTruthy();
    none(/を描く$|をつくる$/);
  });

  it("本文を保存したあと（まだ何も描いていない）: 「描く」を出し、クリップは挿絵が先と言う", async () => {
    server.story = story(blank);
    await show();
    await text("先に挿絵を描くと、つくれます。");
    await button("4コマを描く");
    await press("挿絵を描く");
    expect(sent("POST", "/illustration")).toHaveLength(1);
    await button("挿絵を描き直す");
    await button("クリップをつくる");
  });

  it("長い題の時: 頭の題は 1 行に収め、欄には全部を残す", async () => {
    const title = "締め切り明けの帰り道で、傘を一本だけ持って帰った日のこと";
    server.story = story({ title }, { title });
    await show();
    expect((await text(title)).className).toContain("v2-chapter-head-story");
    expect(screen.getByRole("textbox", { name: "章タイトル" })).toHaveProperty("value", title);
  });

  it("本文が長すぎる時: 文と数えを出し、保存を押せなくする", async () => {
    await show();
    await text("挿絵・4コマ・クリップ");
    type("本文", "あ".repeat(10_027));
    await text("本文は 10,000 文字までです。いま 10,027 文字です。");
    await text("10,027 / 10,000");
    expect((await button("章を保存")).hasAttribute("disabled")).toBe(true);
  });

  it("挿絵を描いている間: 「描いています」と「止める」を出し、他の行の操作を隠す", async () => {
    server.story = story(blank);
    reply = pending;
    await show();
    await press("挿絵を描く");
    await text("描いています");
    await button("挿絵を描くのを止める");
    none("4コマを描く");
  });

  it("4コマを描いている間: 「描いています」と「止める」を出す", async () => {
    server.story = story({ comicKeys: null, videoKey: null });
    reply = pending;
    await show();
    await press("4コマを描く");
    await text("描いています");
    await button("4コマを描くのを止める");
    none("挿絵を描き直す");
    none("クリップをつくる");
  });

  it("クリップをつくっている間: 時間がかかる事を言い、そのあいだも書ける", async () => {
    server.story = story({ videoKey: null });
    reply = (call) => (call.method === "GET" ? pending() : ok({ status: "processing" }, 202));
    await show();
    await press("クリップをつくる");
    await text("つくっています");
    await text("数分かかります。");
    await text("そのあいだも書けます。");
    await button("クリップをつくるのを止める");
    expect(screen.getByRole("textbox", { name: "本文" })).toHaveProperty("disabled", false);
  });

  it("描くのが長引いている時: 「まだ描いています」「このまま待てます。」に替える", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    server.story = story(blank);
    reply = pending;
    await show();
    await press("挿絵を描く");
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    await text("まだ描いています");
    await text("このまま待てます。");
    await button("挿絵を描くのを止める");
  });

  it("挿絵を描くのを止めた時: サーバーに止めを送り、後から届いた絵は使わない", async () => {
    server.story = story(blank);
    const job = hold();
    reply = (call) => (call.method === "DELETE" ? ok() : job.promise);
    await show();
    await press("挿絵を描く");
    await press("挿絵を描くのを止める");
    await text("止めました");
    expect(sent("DELETE", "/illustration")).toHaveLength(1);
    await job.release(ok({ imageKey: "images/late.png" }));
    await text("止めました");
    none("挿絵を大きく見る");
    await press("挿絵をもう一度描く");
    expect(sent("POST", "/illustration")).toHaveLength(2);
  });

  it("描き直している間: 前の挿絵が残る事を言う", async () => {
    reply = pending;
    await show();
    await press("挿絵を描き直す");
    await text("描き直しています");
    await text("前の挿絵は残っています。");
    await button("挿絵を描き直すのを止める");
    await button("挿絵を大きく見る");
  });

  it.each([
    ["挿絵を描けなかった時", "挿絵を描く", "挿絵を描けませんでした。", "もう一度 挿絵を描く"],
    ["4コマを描けなかった時", "4コマを描く", "4コマを描けませんでした。", "もう一度 4コマを描く"],
  ])("%s: 文と「もう一度」を出す", async (_name, start, message, retry) => {
    server.story = story(blank);
    reply = () => down(502);
    await show();
    await press(start);
    await text(message);
    reply = made;
    await press(retry);
    await waitFor(() => expect(screen.queryByText(message)).toBeNull());
  });

  it("クリップをつくれなかった時: 文と「もう一度」を出す", async () => {
    server.story = story({ videoKey: null });
    reply = () => down(502);
    await show();
    await press("クリップをつくる");
    await text("クリップをつくれませんでした。");
    await button("もう一度 クリップをつくる");
  });

  it("描き直せなかった時: 前の挿絵が残っていると言う", async () => {
    reply = () => down(502);
    await show();
    await press("挿絵を描き直す");
    await text("挿絵を描き直せませんでした。");
    await text("前の挿絵は残っています。");
    await button("もう一度 挿絵を描き直す");
    await button("挿絵を大きく見る");
  });

  it("挿絵を読み込めなかった時: 文を出し、「もう一度」で取り直す", async () => {
    await show();
    const thumb = await button("挿絵を大きく見る");
    fireEvent.error(thumb.querySelector("img") ?? thumb);
    await text("挿絵を読み込めませんでした。");
    await press("もう一度 挿絵を読み込む");
    const again = await button("挿絵を大きく見る");
    expect(again.querySelector("img")?.getAttribute("src")).toContain("r=1");
  });

  it("クリップを読み込めなかった時: 文を出し、「もう一度」で取り直す", async () => {
    await show();
    const thumb = await button("クリップを再生する");
    fireEvent.error(thumb.querySelector("video") ?? thumb);
    await text("クリップを読み込めませんでした。");
    await press("もう一度 クリップを読み込む");
    await button("クリップを再生する");
  });

  it("4コマの 1 コマを描けなかった時: 何コマめかと、4 コマとも替わる事を言う", async () => {
    server.story = story({ comicKeys: JSON.stringify(["a", "b", null, "d"]) });
    await show();
    await text("3 コマめを描けませんでした。");
    await text("描き直すと、4 コマとも替わります。");
    await press("4コマを描き直す");
    expect(sent("POST", "/comic")).toHaveLength(1);
  });

  it("この子の「絵の見た目」が空の時: 案内とキャラの編集への行き先を出す", async () => {
    server.story = story(blank);
    reply = () => down(422);
    await show();
    await press("挿絵を描く");
    await text("挿絵と4コマを描けません。");
    await text(/この子の「絵の見た目」が空です。/);
    none("挿絵を描く");
    none("4コマを描く");
    expect(screen.getByRole("link", { name: "キャラの編集へ" }).getAttribute("href")).toBe(
      "/characters/char-1/edit",
    );
  });

  it("登場する子が削除された時: 残った物は見せて、新しく描く操作を出さない", async () => {
    server.story = story({}, { characterName: null });
    await show();
    await text("この子は削除されているので、新しくは描けません。");
    await text("いまある挿絵・4コマ・クリップは残ります。");
    await button("挿絵を大きく見る");
    none(/描き直す|つくり直す/);
  });

  it("保存していない変更がある時: 保存した文から描く事を知らせる", async () => {
    await show();
    await text("挿絵・4コマ・クリップ");
    expect(screen.queryByText("保存していない変更があります。")).toBeNull();
    type("本文", "公園を抜けて帰る。雨。");
    await text("保存していない変更があります。");
    await text("挿絵・4コマ・クリップは、保存した文から描きます。");
  });

  it("保存している間: 「保存しています」にして二度押しを止める", async () => {
    reply = pending;
    await show();
    await press("章を保存");
    const busy = await button("保存しています");
    expect(busy.hasAttribute("disabled")).toBe(true);
    fireEvent.click(busy);
    expect(sent("PUT", "/ch2")).toHaveLength(1);
  });

  it("保存できた時: 欄の内容を送り、知らせを出す", async () => {
    await show();
    await text("挿絵・4コマ・クリップ");
    type("章タイトル", "雨の帰り道");
    await press("章を保存");
    expect(sent("PUT", "/ch2")[0].body).toEqual({
      title: "雨の帰り道",
      body: "公園を抜けて帰る。",
      narration: "紙袋をふたつ持って歩きだした。",
    });
    expect(currentToast()?.text).toBe("章を保存しました");
    expect(screen.queryByText("保存していない変更があります。")).toBeNull();
  });

  it("保存できなかった時: 入れた内容を残し、主ボタンを「もう一度」にする", async () => {
    reply = () => down();
    await show();
    await text("挿絵・4コマ・クリップ");
    type("章タイトル", "雨の帰り道");
    await press("章を保存");
    await text("章を保存できませんでした。");
    await text("入れた内容は残っています。");
    expect(screen.getByRole("textbox", { name: "章タイトル" })).toHaveProperty(
      "value",
      "雨の帰り道",
    );
    reply = () => ok();
    await press("もう一度");
    expect(sent("PUT", "/ch2")).toHaveLength(2);
  });

  const confirmDelete = async () => {
    await press("章の操作（削除）");
    await press("章を削除");
    return screen.getByRole("alertdialog", { name: "この章を削除しますか？" });
  };

  it("章を削除する前の確かめ: 消える物を言い、「やめる」で何もしない", async () => {
    await show();
    const sheet = within(await confirmDelete());
    expect(sheet.getByText("第2章「帰り道」を削除します。")).toBeTruthy();
    expect(sheet.getByText("挿絵・4コマ・クリップも一緒に消えます。")).toBeTruthy();
    expect(sheet.getByText("元に戻せません。")).toBeTruthy();
    fireEvent.click(sheet.getByRole("button", { name: "やめる" }));
    expect(calls).toHaveLength(0);
  });

  it("章を削除している間: 「削除しています」にして押せなくする", async () => {
    reply = pending;
    await show();
    await confirmDelete();
    await press("削除する");
    expect((await button("削除しています")).hasAttribute("disabled")).toBe(true);
    expect((await button("やめる")).hasAttribute("disabled")).toBe(true);
  });

  it("章を削除できなかった時: 章は残ると言い、「もう一度」で削除して戻る", async () => {
    reply = () => down();
    const router = await show();
    await confirmDelete();
    await press("削除する");
    await text("章を削除できませんでした。");
    await text("章は残っています。");
    reply = () => ok();
    await press("もう一度");
    await waitFor(() => expect(router.state.location.pathname).toBe("/stories/story-1"));
  });

  it("保存せずに戻ろうとした時の確かめ: 「編集に戻る」と「保存せずに閉じる」", async () => {
    const router = await show();
    await text("挿絵・4コマ・クリップ");
    type("章タイトル", "雨の帰り道");
    await act(async () => {
      fireEvent.click(screen.getByRole("link", { name: "戻る" }));
    });
    await text("保存せずに閉じますか？");
    await press("編集に戻る");
    expect(router.state.location.pathname).toBe("/stories/story-1/chapters/ch2");
    await act(async () => {
      fireEvent.click(screen.getByRole("link", { name: "戻る" }));
    });
    await press("保存せずに閉じる");
    await waitFor(() => expect(router.state.location.pathname).toBe("/stories/story-1"));
  });

  it("保存している間に戻る: 確かめを出さず、保存が済んでから移る", async () => {
    const put = hold();
    const router = await show();
    await text("挿絵・4コマ・クリップ");
    type("章タイトル", "雨の帰り道");
    reply = () => put.promise;
    await press("章を保存");
    await button("保存しています");
    await act(async () => {
      fireEvent.click(screen.getByRole("link", { name: "戻る" }));
    });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(router.state.location.pathname).toBe("/stories/story-1/chapters/ch2");
    await put.release(ok());
    await waitFor(() => expect(router.state.location.pathname).toBe("/stories/story-1"));
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("読み込んでいる間: 骨組みを出す", async () => {
    server.load = "wait";
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await show();
    await act(() => vi.advanceTimersByTimeAsync(1500));
    expect(await screen.findByRole("status", { name: "読み込んでいます" })).toBeTruthy();
  });

  it("読み込めない時: 文と「もう一度」を出し、押すと読み直す", async () => {
    server.load = "fail";
    await show();
    await text("章を読み込めませんでした。");
    server.load = "ok";
    await press("もう一度 読み込む");
    await text("挿絵・4コマ・クリップ");
  });

  it("章が見つからない時: ストーリーの編集へ戻る行き先を出す", async () => {
    await show("gone");
    await text("この章が見つかりませんでした");
    await text("削除したか、開けなくなった章です。");
    expect(screen.getByRole("link", { name: "ストーリーの編集へ" }).getAttribute("href")).toBe(
      "/stories/story-1",
    );
  });
});

describe("章の編集（板に無い道）", () => {
  it("開いた時にクリップがつくり途中なら、続きから待つ", async () => {
    server.story = story({ videoTaskId: "task-1" });
    reply = pending;
    await show();
    await text("つくっています");
    expect(sent("GET", "/video")).toHaveLength(1);
  });

  // POST の返事を後から届ける。クリップの起動中にあたる
  const launch = async () => {
    server.story = story({ videoKey: null });
    const job = hold();
    reply = (call) => {
      if (call.method === "DELETE") return ok();
      return call.method === "POST" ? job.promise : pending();
    };
    await show();
    await press("クリップをつくる");
    return () => job.release(ok({ status: "processing" }, 202));
  };
  const leave = async () => {
    await act(async () => {
      fireEvent.click(screen.getByRole("link", { name: "戻る" }));
    });
    await text("ストーリーの編集の画面");
  };

  it("クリップの起動中に画面を離れても、生成は止めない", async () => {
    const started = await launch();
    await leave();
    await started();
    expect(sent("DELETE", "/video")).toHaveLength(0);
  });

  it.each([
    ["止めた", async () => {}],
    ["止めてから離れた", leave],
  ])("クリップの起動中に%s時は、起動の返事のあとにも止めを送る", async (_name, after) => {
    const started = await launch();
    await press("クリップをつくるのを止める");
    await after();
    await started();
    expect(sent("DELETE", "/video")).toHaveLength(2);
  });

  it("止めを送れなかった時は、描いている表示のままにする", async () => {
    server.story = story(blank);
    reply = (call) => (call.method === "DELETE" ? down() : pending());
    await show();
    await press("挿絵を描く");
    await press("挿絵を描くのを止める");
    await text("描いています");
    expect(screen.queryByText("止めました")).toBeNull();
  });
});
