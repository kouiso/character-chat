// #325: 板 Stories の 13 状態と StoryEdit の 20 状態。実際のルート定義を組んで出す。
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
import { Route as EditRoute } from "../routes/stories/$id";
import { Route as ListRoute } from "../routes/stories/index";

import { StoryEditLoading } from "./story-edit-screen";
import { StoryListLoading } from "./story-list-screen";

import type { StoryDetailRow, StoryListRow } from "../server/api-stories";
import type { CharacterListItem } from "../server/characters";
import type { AnyRootRoute } from "@tanstack/react-router";

const server = vi.hoisted(() => ({
  characters: [] as unknown[],
  stories: [] as unknown[],
  story: null as unknown,
  fail: false,
  holdStories: false,
  releaseStories: undefined as undefined | (() => void),
}));
vi.mock("../server/characters", () => ({ listCharacters: async () => server.characters }));
vi.mock("../server/stories", () => ({
  listStories: async () => {
    if (server.holdStories) {
      await new Promise<void>((resolve) => {
        server.releaseStories = resolve;
      });
    }
    if (server.fail) throw new Error("load");
    return server.stories;
  },
  getStory: async () => {
    if (server.fail) throw new Error("load");
    return server.story;
  },
}));
vi.mock("../component/foreshadow-editor", () => ({ ForeshadowEditor: () => <p>伏線の欄</p> }));

const guide: CharacterListItem = {
  id: "char-1",
  name: "案内役",
  avatar: null,
  tags: ["図書館の人"],
  canEdit: true,
  playCount: 0,
};

const row = (patch: Partial<StoryListRow> = {}): StoryListRow => ({
  id: "story-1",
  title: "公園の記録",
  characterId: "char-1",
  characterName: "案内役",
  worldview: "",
  updatedAt: Date.now(),
  chapterCount: 2,
  ...patch,
});

const chapter = (ord: number, title: string) => ({
  id: `ch${ord}`,
  ord,
  title,
  body: "",
  narration: "",
  imageKey: null,
  comicKeys: null,
  videoKey: null,
  videoTaskId: null,
  updatedAt: 0,
});

const detail = (patch: Partial<StoryDetailRow> = {}): StoryDetailRow => ({
  id: "story-1",
  title: "公園の記録",
  characterId: "char-1",
  characterName: "案内役",
  worldview: "朝の公園を歩く話。",
  createdAt: 0,
  updatedAt: 0,
  chapters: [chapter(0, "池のそば"), chapter(1, "")],
  ...patch,
});

type Call = { method: string; url: string; body: unknown };
const calls: Call[] = [];
// 待たせる・落とす要求は method と URL の末尾で指定する
let reply: (call: Call) => Response | Promise<Response>;
const ok = (body: unknown = { ok: true }, status = 200) => Response.json(body, { status });
const down = () => ok({ error: "x" }, 500);
const pending = () => new Promise<Response>(() => {});

beforeEach(() => {
  calls.length = 0;
  // jsdom は画面送りを実装していない
  window.scrollTo = () => {};
  server.characters = [guide];
  server.stories = [row()];
  server.story = detail();
  server.fail = false;
  server.holdStories = false;
  server.releaseStories = undefined;
  reply = () => ok({ id: "new-1" });
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const call = {
      method: init?.method ?? "GET",
      url,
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
  vi.restoreAllMocks();
});

const show = async (path: string, options?: { wait?: boolean }) => {
  const root = createRootRoute({ component: Outlet });
  const stub = (to: string, text: string) =>
    createRoute({
      getParentRoute: (): AnyRootRoute => root,
      path: to,
      component: () => <p>{text}</p>,
    });
  const wired = (to: string, options: typeof ListRoute.options | typeof EditRoute.options) =>
    createRoute({ ...(options as object), getParentRoute: (): AnyRootRoute => root, path: to });
  const router = createRouter({
    routeTree: root.addChildren([
      wired("/stories/", ListRoute.options),
      wired("/stories/$id", EditRoute.options),
      stub("/stories/$id/read", "読む画面"),
      stub("/stories/$id_/chapters/$cid", "章の画面"),
      stub("/chat/$id", "会話の画面"),
      stub("/create", "つくる画面"),
    ]),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  render(<RouterProvider router={router} />);
  if (options?.wait === false) {
    void router.load();
    // CI の worker が重い時は、最初の描画が 1 拍より後になる。読み込み中の試験なので、描画を待ってから返す
    expect(
      await screen.findByRole("status", { name: "読み込んでいます" }, { timeout: 10_000 }),
    ).toBeInTheDocument();
    return router;
  }
  await act(() => router.load());
  return router;
};

const text = (value: string | RegExp) => screen.findByText(value);
const button = (name: string | RegExp) => screen.findByRole("button", { name });
const click = async (name: string | RegExp) => fireEvent.click(await button(name));
const offline = () => vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
const titleField = () => screen.getByLabelText("タイトル") as HTMLInputElement;
const synopsisField = () => screen.getByLabelText("あらすじ") as HTMLTextAreaElement;
const type = (field: HTMLElement, value: string) => fireEvent.change(field, { target: { value } });

describe("板 Stories", () => {
  it("ストーリーの一覧", async () => {
    await show("/stories");
    expect(await text("公園の記録")).toBeInTheDocument();
    expect(screen.getByText("案内役・2 章")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "「公園の記録」を読む" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "ストーリーをつくる" })).toBeEnabled();
  });

  it("行の「…」を開いた時", async () => {
    const router = await show("/stories");
    await click("「公園の記録」の操作（編集・削除）");
    const sheet = screen.getByRole("dialog", { name: "公園の記録" });
    expect(within(sheet).getByRole("button", { name: "削除" })).toBeInTheDocument();
    fireEvent.click(within(sheet).getByRole("button", { name: "編集" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/stories/story-1"));
  });

  it("新しいストーリー", async () => {
    await show("/stories");
    await click("ストーリーをつくる");
    expect(screen.getByRole("dialog", { name: "新しいストーリー" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /案内役/ })).toBeChecked();
    expect(screen.getByPlaceholderText("例: 日曜の夜の再放送")).toBeInTheDocument();
    await click("新しいストーリーを閉じる");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("タイトルが空の時", async () => {
    await show("/stories");
    await click("ストーリーをつくる");
    expect(screen.getByText("タイトルを入れると、つくれます。")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "つくる" })).toBeDisabled();
  });

  it("つくっている間", async () => {
    reply = pending;
    await show("/stories");
    await click("ストーリーをつくる");
    type(titleField(), "雨の日");
    await click("つくる");
    expect(await button("つくっています")).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "つくっています" }));
    expect(calls).toHaveLength(1);
  });

  it("つくれなかった時", async () => {
    reply = down;
    const router = await show("/stories");
    await click("ストーリーをつくる");
    type(titleField(), "雨の日");
    await click("つくる");
    expect(await text("ストーリーをつくれませんでした。")).toBeInTheDocument();
    expect(screen.getByText("入れた内容は残っています。")).toBeInTheDocument();
    expect(titleField().value).toBe("雨の日");
    reply = () => ok({ id: "new-1" }, 201);
    await click("もう一度");
    await waitFor(() => expect(router.state.location.pathname).toBe("/stories/new-1"));
  });

  it("ストーリーがまだ無い時", async () => {
    server.stories = [];
    await show("/stories");
    expect(await text("まだ、ストーリーはありません")).toBeInTheDocument();
    expect(screen.getByText(/章ごとに書いていけます。/)).toBeInTheDocument();
    await click("ストーリーをつくる");
    expect(screen.getByRole("dialog", { name: "新しいストーリー" })).toBeInTheDocument();
  });

  it("たくさんある時・長い題", async () => {
    const long = "長い題".repeat(20);
    server.stories = Array.from({ length: 12 }, (_, i) =>
      row({ id: `s${i}`, title: i === 0 ? long : `記録 ${i}`, chapterCount: i === 1 ? 0 : 1 }),
    );
    await show("/stories");
    expect(await text(long)).toHaveClass("v2-make-row-name");
    expect(screen.getAllByRole("button", { name: /の操作（編集・削除）$/ })).toHaveLength(12);
    expect(
      screen.getByRole("link", { name: "「記録 1」を編集（まだ章がありません）" }),
    ).toBeInTheDocument();
  });

  it("読み込んでいる間", async () => {
    await showNode(<StoryListLoading />);
    expect(screen.getByRole("status", { name: "読み込んでいます" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "ストーリーをつくる" })).toBeInTheDocument();
    expect(screen.queryByText("時間がかかっています。")).toBeNull();
  });

  it("読み込み中に「つくる」を押した時: 一覧が出たらシートを開く", async () => {
    server.holdStories = true;
    await show("/stories", { wait: false });
    await click("ストーリーをつくる");
    server.holdStories = false;
    server.releaseStories?.();
    expect(await screen.findByRole("dialog", { name: "新しいストーリー" })).toBeInTheDocument();
  });

  it("読み込み中に「つくる」を押して別の画面へ移った時: 次の一覧では開かない", async () => {
    server.holdStories = true;
    const router = await show("/stories", { wait: false });
    await click("ストーリーをつくる");
    await act(() => router.navigate({ to: "/create" }));
    expect(await text("つくる画面")).toBeInTheDocument();
    server.holdStories = false;
    server.releaseStories?.();
    await act(() => router.navigate({ to: "/stories" }));
    expect(await text("公園の記録")).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "新しいストーリー" })).toBeNull();
  });

  it("読み込みが失敗した後に別の画面へ移った時も: 次の一覧では開かない", async () => {
    server.holdStories = true;
    const router = await show("/stories", { wait: false });
    await click("ストーリーをつくる");
    server.fail = true;
    server.holdStories = false;
    server.releaseStories?.();
    expect(await text("ストーリーを読み込めませんでした。")).toBeInTheDocument();
    await act(() => router.navigate({ to: "/create" }));
    expect(await text("つくる画面")).toBeInTheDocument();
    server.fail = false;
    await act(() => router.navigate({ to: "/stories" }));
    expect(await text("公園の記録")).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "新しいストーリー" })).toBeNull();
  });

  it("読み込みが長引いた時", async () => {
    await showNode(<StoryListLoading />, () => vi.useFakeTimers());
    act(() => vi.advanceTimersByTime(5000));
    expect(screen.getByText("時間がかかっています。")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "もう一度 読み込む" })).toBeInTheDocument();
  });

  it("読み込めない時", async () => {
    server.fail = true;
    await show("/stories");
    expect(await text("ストーリーを読み込めませんでした。")).toBeInTheDocument();
    server.fail = false;
    await click("もう一度 読み込む");
    expect(await text("公園の記録")).toBeInTheDocument();
  });

  it("オフラインの時", async () => {
    server.fail = true;
    offline();
    await show("/stories");
    expect(await text("オフラインです。")).toBeInTheDocument();
    expect(screen.getByText("つながったら、もう一度読み込めます。")).toBeInTheDocument();
  });

  it("通信の有無が分からない環境（サーバで描く時）では、オフラインと言わない", async () => {
    vi.stubGlobal("navigator", { userAgent: "" });
    server.fail = true;
    await show("/stories");
    expect(await text("ストーリーを読み込めませんでした。")).toBeInTheDocument();
    expect(screen.queryByText("オフラインです。")).toBeNull();
  });

  it("ストーリーを削除したあと", async () => {
    await show("/stories");
    await click("「公園の記録」の操作（編集・削除）");
    await click("削除");
    const confirm = screen.getByRole("alertdialog", { name: "このストーリーを削除しますか？" });
    expect(within(confirm).getByText("2 つの章と、挿絵・4コマ・クリップも")).toBeInTheDocument();
    server.stories = [];
    await click("削除する");
    await waitFor(() => expect(currentToast()?.text).toBe("ストーリーを削除しました"));
    expect(calls).toMatchObject([{ method: "DELETE", url: "/api/stories/story-1" }]);
    expect(await text("まだ、ストーリーはありません")).toBeInTheDocument();
  });
});

const showNode = async (node: React.ReactNode, before?: () => void) => {
  const root = createRootRoute({ component: () => node });
  const router = createRouter({
    routeTree: root,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  before?.();
  await act(async () => {
    render(<RouterProvider router={router} />);
  });
};

const showEdit = async () => {
  const router = await show("/stories/story-1");
  await screen.findByRole("heading", { name: "ストーリーの編集" });
  return router;
};

const openDelete = async () => {
  await click("ストーリーの操作（削除）");
  await click("ストーリーを削除");
};

describe("板 StoryEdit", () => {
  it("ストーリーの編集", async () => {
    const router = await showEdit();
    expect(screen.getByText("案内役・2 章")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "第1章「池のそば」を編集" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "第2章「無題」を編集" })).toBeInTheDocument();
    expect(synopsisField().value).toBe("朝の公園を歩く話。");
    expect(screen.getByText("9 / 2,000")).toBeInTheDocument();
    expect(screen.getByText("図書館の人")).toBeInTheDocument();
    expect(screen.getByText("登場する子は、あとから変えられません。")).toBeInTheDocument();
    expect(screen.getByText("伏線の欄")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "このストーリーで話す" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("link", { name: "第1章「池のそば」を編集" }));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/stories/story-1/chapters/ch0"),
    );
  });

  it("右上の「…」を開いた時", async () => {
    await showEdit();
    await click("ストーリーの操作（削除）");
    const sheet = screen.getByRole("dialog", { name: "公園の記録" });
    expect(within(sheet).getByRole("button", { name: "ストーリーを削除" })).toBeInTheDocument();
    await click("操作を閉じる");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("つくったばかりの時（章もあらすじもまだ無い）", async () => {
    server.story = detail({ chapters: [], worldview: "" });
    await showEdit();
    expect(screen.getByText(/まだ、章はありません。/)).toBeInTheDocument();
    expect(screen.getByText(/最初の章を足して、書きはじめましょう。/)).toBeInTheDocument();
    expect(screen.getByText("章を足すと読めます")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "読む" })).toBeNull();
    expect(screen.getByText("0 / 2,000")).toBeInTheDocument();
    expect(synopsisField().placeholder).toBe("例: 日曜の夜だけ、案内役の部屋で古い映画を観る。");
  });

  it("章が多い時・長い題", async () => {
    const long = "とても長い章の題".repeat(6);
    server.story = detail({
      chapters: Array.from({ length: 12 }, (_, i) => chapter(i, i === 3 ? long : `章 ${i}`)),
    });
    reply = () => ok();
    await showEdit();
    expect(screen.getByText(long)).toHaveClass("v2-story-chapter-title");
    expect(screen.getAllByRole("button", { name: /をつまんで並べ替える$/ })).toHaveLength(12);
    fireEvent.keyDown(screen.getByRole("button", { name: "「章 0」をつまんで並べ替える" }), {
      key: "ArrowDown",
    });
    await waitFor(() =>
      expect(calls.at(-1)).toMatchObject({
        url: "/api/stories/story-1/chapters/reorder",
        body: { ids: ["ch1", "ch0", ...Array.from({ length: 10 }, (_, i) => `ch${i + 2}`)] },
      }),
    );
  });

  it("並べ替えを送っている間も、つまむ印からフォーカスを外さない", async () => {
    reply = pending;
    await showEdit();
    const grip = screen.getByRole("button", { name: "「池のそば」をつまんで並べ替える" });
    grip.focus();
    fireEvent.keyDown(grip, { key: "ArrowDown" });
    await waitFor(() => expect(grip).toHaveAttribute("aria-disabled", "true"));
    expect(grip).not.toBeDisabled();
    expect(document.activeElement).toBe(grip);
    fireEvent.keyDown(grip, { key: "ArrowDown" });
    expect(
      calls.filter((call) => call.url === "/api/stories/story-1/chapters/reorder"),
    ).toHaveLength(1);
  });

  it("あらすじが長すぎる時", async () => {
    await showEdit();
    type(synopsisField(), "あ".repeat(2035));
    expect(
      screen.getByText(/あらすじは 2,000 文字までです。いま 2,035 文字です。/),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "保存" })).toBeDisabled();
  });

  it("保存している間（章を足す・並べ替えは止まる）", async () => {
    reply = pending;
    await showEdit();
    await click("保存");
    expect(await button("保存しています")).toBeDisabled();
    expect(screen.getByRole("button", { name: "章を足す" })).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "「池のそば」をつまんで並べ替える" }),
    ).toHaveAttribute("aria-disabled", "true");
  });

  it("章を足している間", async () => {
    reply = pending;
    await showEdit();
    await click("章を足す");
    expect(await button("章を足しています")).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "章を足しています" }));
    expect(calls).toHaveLength(1);
  });

  it("保存できた時", async () => {
    reply = () => ok();
    await showEdit();
    type(titleField(), "川べりの記録");
    await click("保存");
    await waitFor(() => expect(currentToast()?.text).toBe("保存しました"));
    expect(calls).toMatchObject([
      { method: "PUT", body: { title: "川べりの記録", worldview: "朝の公園を歩く話。" } },
    ]);
    expect(screen.getByText("川べりの記録")).toBeInTheDocument();
  });

  it("章を足せなかった時", async () => {
    reply = down;
    await showEdit();
    await click("章を足す");
    expect(await text("章を足せませんでした。")).toBeInTheDocument();
    reply = () => ok({ id: "ch9" }, 201);
    await click("もう一度 章を足す");
    expect(await screen.findByRole("link", { name: "第3章「無題」を編集" })).toBeInTheDocument();
    expect(screen.queryByText("章を足せませんでした。")).toBeNull();
  });

  it("章の順番を変えられなかった時", async () => {
    reply = down;
    await showEdit();
    fireEvent.keyDown(screen.getByRole("button", { name: "「池のそば」をつまんで並べ替える" }), {
      key: "ArrowDown",
    });
    expect(await text("章の順番を変えられませんでした。")).toBeInTheDocument();
    expect(screen.getByText("前の順番のままです。")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "第1章「池のそば」を編集" })).toBeInTheDocument();
    reply = () => ok();
    await click("もう一度 並べ替える");
    expect(
      await screen.findByRole("link", { name: "第2章「池のそば」を編集" }),
    ).toBeInTheDocument();
  });

  it("タイトルが空のまま保存した時", async () => {
    await showEdit();
    type(titleField(), "  ");
    await click("保存");
    expect(screen.getByText("タイトルを入れてください。")).toBeInTheDocument();
    expect(titleField()).toHaveAttribute("aria-invalid", "true");
    expect(calls).toHaveLength(0);
  });

  it("保存できなかった時", async () => {
    reply = down;
    await showEdit();
    type(titleField(), "川べりの記録");
    await click("保存");
    expect(await text("ストーリーを保存できませんでした。")).toBeInTheDocument();
    expect(screen.getByText("入れた内容は残っています。")).toBeInTheDocument();
    expect(titleField().value).toBe("川べりの記録");
    reply = () => ok();
    await click("もう一度");
    await waitFor(() => expect(currentToast()?.text).toBe("保存しました"));
    expect(screen.queryByText("ストーリーを保存できませんでした。")).toBeNull();
  });

  it("ストーリーを削除する前の確かめ", async () => {
    await showEdit();
    await openDelete();
    const confirm = screen.getByRole("alertdialog", { name: "このストーリーを削除しますか？" });
    expect(within(confirm).getByText("2 つの章と、挿絵・4コマ・クリップも")).toBeInTheDocument();
    expect(within(confirm).getByText("一緒に消えます。元に戻せません。")).toBeInTheDocument();
    await click("やめる");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it("ストーリーを削除している間", async () => {
    reply = pending;
    await showEdit();
    await openDelete();
    await click("削除する");
    expect(await button("削除しています")).toBeDisabled();
    expect(screen.getByRole("button", { name: "やめる" })).toBeDisabled();
  });

  it("ストーリーを削除できなかった時", async () => {
    reply = down;
    const router = await showEdit();
    await openDelete();
    await click("削除する");
    expect(await text("ストーリーを削除できませんでした。")).toBeInTheDocument();
    expect(screen.getByText("ストーリーは残っています。")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/stories/story-1");
    reply = () => ok();
    await click("もう一度");
    await waitFor(() => expect(router.state.location.pathname).toBe("/stories"));
    expect(currentToast()?.text).toBe("ストーリーを削除しました");
  });

  it("保存せずに戻ろうとした時の確かめ", async () => {
    const router = await showEdit();
    type(titleField(), "川べりの記録");
    fireEvent.click(screen.getByRole("link", { name: "戻る" }));
    expect(
      await screen.findByRole("alertdialog", { name: "保存せずに閉じますか？" }),
    ).toBeInTheDocument();
    await click("編集に戻る");
    expect(router.state.location.pathname).toBe("/stories/story-1");
    expect(titleField().value).toBe("川べりの記録");
    fireEvent.click(screen.getByRole("link", { name: "戻る" }));
    await click("保存せずに閉じる");
    await waitFor(() => expect(router.state.location.pathname).toBe("/stories"));
  });

  it("登場する子が削除された時", async () => {
    server.story = detail({ characterName: null });
    await showEdit();
    expect(screen.getByText("削除された子・2 章")).toBeInTheDocument();
    expect(screen.getByText(/この子は削除されています。/)).toHaveTextContent(
      "この子は削除されています。書いた章は、そのまま読めて直せます。挿絵・4コマ・クリップは、新しくつくれません。",
    );
    expect(screen.queryByRole("button", { name: "このストーリーで話す" })).toBeNull();
    expect(screen.queryByText("登場する子は、あとから変えられません。")).toBeNull();
  });

  it("読み込んでいる間", async () => {
    await showNode(<StoryEditLoading />);
    expect(screen.getByRole("status", { name: "読み込んでいます" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "ストーリーの編集" })).toBeInTheDocument();
  });

  it("読み込めない時", async () => {
    server.fail = true;
    await show("/stories/story-1");
    expect(await text("ストーリーを読み込めませんでした。")).toBeInTheDocument();
    server.fail = false;
    await click("もう一度 読み込む");
    expect(await text("案内役・2 章")).toBeInTheDocument();
  });

  it("ストーリーが見つからない時", async () => {
    server.story = null;
    await show("/stories/story-1");
    expect(await text("このストーリーが見つかりませんでした")).toBeInTheDocument();
    expect(screen.getByText(/削除したか、開けなくなった/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "一覧へ" })).toHaveAttribute("href", "/stories");
  });
});
