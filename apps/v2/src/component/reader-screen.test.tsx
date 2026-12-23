// 板 Reader の 12 状態。
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ReaderError, ReaderLoading, ReaderNotFound, ReaderScreen } from "./reader-screen";

import type { StoryDetailRow, ChapterRow } from "../server/api-stories";
import type { AnyRootRoute } from "@tanstack/react-router";

const chapter = (ord: number, patch: Partial<ChapterRow> = {}): ChapterRow => ({
  id: `ch${ord}`,
  ord,
  title: `散歩の${ord + 1}日め`,
  body: "朝の公園を歩いた。\nベンチで休んだ。",
  narration: "",
  imageKey: null,
  comicKeys: null,
  videoKey: null,
  videoTaskId: null,
  updatedAt: 0,
  ...patch,
});

const story = (chapters: ChapterRow[], patch: Partial<StoryDetailRow> = {}): StoryDetailRow => ({
  id: "story-1",
  title: "公園の記録",
  characterId: "char-1",
  characterName: "案内役",
  worldview: "",
  createdAt: 0,
  updatedAt: 0,
  chapters,
  ...patch,
});

const show = async (node: React.ReactNode) => {
  const root = createRootRoute();
  const paths = ["/stories/$id/read", "/stories", "/stories/$id", "/chat/$id"];
  const router = createRouter({
    routeTree: root.addChildren(
      paths.map((path, index) =>
        createRoute({
          getParentRoute: (): AnyRootRoute => root,
          path,
          component: () => (index === 0 ? node : <p>移った先</p>),
        }),
      ),
    ),
    history: createMemoryHistory({ initialEntries: ["/stories/story-1/read"] }),
  });
  render(<RouterProvider router={router} />);
  await waitFor(() => expect(screen.getByRole("button", { name: "戻る" })).toBeInTheDocument());
  return router;
};

const nextChapter = () => fireEvent.click(screen.getByRole("button", { name: "次の章" }));
const media = async (selector: string): Promise<Element> =>
  waitFor(() => {
    const element = document.querySelector(selector);
    if (!element) throw new Error(`${selector} が無い`);
    return element;
  });

afterEach(cleanup);

describe("リーダー", () => {
  it("読む（途中の章）: 章の位置と本文を出し、前後の章へ移る", async () => {
    await show(<ReaderScreen story={story([chapter(0), chapter(1), chapter(2)])} />);
    expect(screen.getByText("公園の記録")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "このストーリーを編集" })).toHaveTextContent("編集");
    nextChapter();
    expect(screen.getByText("第2章")).toBeInTheDocument();
    expect(screen.getByText("全3章")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "散歩の2日め" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "前の章" }));
    expect(screen.getByText("第1章")).toBeInTheDocument();
  });

  it("挿絵・4コマ・クリップがそろった章（最初の章）: 絵を本文の間に置き、前の章は出さない", async () => {
    await show(
      <ReaderScreen
        story={story([
          chapter(0, {
            narration: "よく晴れた日。",
            imageKey: "i",
            comicKeys: '["a","b","c","d"]',
            videoKey: "v",
          }),
          chapter(1),
        ])}
      />,
    );
    await media("video");
    expect(screen.getByAltText("第1章の挿絵")).toBeInTheDocument();
    expect(screen.getByAltText("第1章 コマ4")).toHaveAttribute(
      "src",
      "/api/chapter-media/ch0?panel=3",
    );
    expect(screen.getByRole("group", { name: "第1章のクリップ" })).toBeInTheDocument();
    expect(screen.getByRole("progressbar", { name: "再生の位置" })).toBeInTheDocument();
    const order = [...document.querySelectorAll(".v2-reader-flow > *")].map((node) =>
      node.getAttribute("data-block"),
    );
    expect(order).toEqual(["text", "text", "illustration", "text", "comic", "clip"]);
    expect(screen.queryByRole("button", { name: "前の章" })).toBeNull();
  });

  it("挿絵・4コマ・クリップがそろった章（最初の章）: クリップは再生と一時停止を切り替える", async () => {
    const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
    await show(<ReaderScreen story={story([chapter(0, { videoKey: "v" })])} />);
    const video = await media("video");
    fireEvent.click(screen.getByRole("button", { name: "クリップを再生" }));
    expect(play).toHaveBeenCalled();
    fireEvent.play(video);
    expect(screen.getByRole("button", { name: "クリップを一時停止" })).toBeInTheDocument();
    play.mockRestore();
  });

  it("題の無い章・最後の章: さいごの章・おしまい・一覧へ・名前と話す（storyId つき）", async () => {
    const router = await show(
      <ReaderScreen story={story([chapter(0), chapter(1, { title: "" })])} />,
    );
    nextChapter();
    expect(screen.getByText("さいごの章")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "第2章" })).toBeInTheDocument();
    expect(screen.getByText("おしまい")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "一覧へ" })).toHaveAttribute("href", "/stories");
    expect(screen.queryByRole("button", { name: "次の章" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "案内役と話す" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/chat/char-1"));
    expect(router.state.location.search).toMatchObject({ storyId: "story-1" });
    expect(router.state.location.search).toHaveProperty("newChat");
  });

  it("4コマの絵を読み込めなかった時: 4コマと言って取り直す", async () => {
    await show(<ReaderScreen story={story([chapter(0, { comicKeys: '["a","b","c","d"]' })])} />);
    fireEvent.error(await media(".v2-reader-comic img"));
    expect(screen.getByRole("alert")).toHaveTextContent("4コマを読み込めませんでした。");
    fireEvent.click(screen.getByRole("button", { name: "もう一度 4コマを読み込む" }));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("ストーリーが見つからない時: 一覧へ", async () => {
    await show(<ReaderNotFound />);
    expect(screen.getByText("このストーリーが見つかりませんでした")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "一覧へ" })).toHaveAttribute("href", "/stories");
  });

  it("章が無い時: 案内と編集へ", async () => {
    await show(<ReaderScreen story={story([])} />);
    expect(screen.getByText("まだ、章はありません")).toBeInTheDocument();
    expect(screen.getByText("編集で章を足すと、ここで読めます。")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "編集へ" })).toHaveAttribute(
      "href",
      "/stories/story-1",
    );
  });

  it("長い題の時: 題を省かず読み上げに渡す", async () => {
    const title = "締め切り明けの路地裏で、傘を一本だけ持って帰った日のこと";
    await show(<ReaderScreen story={story([chapter(0)], { title })} />);
    expect(screen.getByText(title)).toBeInTheDocument();
  });

  it("本文がまだ無い章: 書いていないことと、この章を書く", async () => {
    await show(<ReaderScreen story={story([chapter(0, { body: "" }), chapter(1)])} />);
    expect(screen.getByText("この章は、まだ本文がありません。")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "この章を書く" })).toHaveAttribute(
      "href",
      "/stories/story-1",
    );
  });

  it("挿絵を読み込めなかった時: もう一度で取り直す", async () => {
    await show(<ReaderScreen story={story([chapter(0, { imageKey: "i" })])} />);
    fireEvent.error(await media(".v2-reader-illustration img"));
    expect(screen.getByRole("alert")).toHaveTextContent("挿絵を読み込めませんでした。");
    fireEvent.click(screen.getByRole("button", { name: "もう一度 挿絵を読み込む" }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByAltText("第1章の挿絵")).toHaveAttribute(
      "src",
      "/api/chapter-media/ch0?retry=1",
    );
  });

  it("4コマの 1 コマが欠けている時: 欠けたコマを言い、編集で描き直す", async () => {
    await show(<ReaderScreen story={story([chapter(0, { comicKeys: '["a","b",null,"d"]' })])} />);
    expect(screen.getByText("3 コマめは、まだ描けていません。")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "編集で描き直す" })).toHaveAttribute(
      "href",
      "/stories/story-1",
    );
    await media(".v2-reader-comic img");
    expect(document.querySelectorAll(".v2-reader-comic img")).toHaveLength(3);
  });

  it("クリップを再生できなかった時: もう一度で取り直す", async () => {
    await show(<ReaderScreen story={story([chapter(0, { videoKey: "v" })])} />);
    fireEvent.error(await media("video"));
    expect(screen.getByRole("alert")).toHaveTextContent("クリップを再生できませんでした。");
    fireEvent.click(screen.getByRole("button", { name: "もう一度 クリップを再生する" }));
    expect(document.querySelector("video")).toHaveAttribute(
      "src",
      "/api/chapter-video/ch0?retry=1",
    );
  });

  it("登場する子が削除された時（最後の章）: 話すを出さず、下の主ボタンが一覧へ", async () => {
    await show(<ReaderScreen story={story([chapter(0), chapter(1)], { characterName: null })} />);
    nextChapter();
    expect(screen.getByText("おしまい")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /と話す/ })).toBeNull();
    expect(screen.getByRole("link", { name: "一覧へ" })).toHaveClass("v2-reader-primary");
    expect(screen.getByRole("button", { name: "前の章" })).toBeInTheDocument();
  });

  it("読み込んでいる間: 骨組みと戻る", async () => {
    await show(<ReaderLoading />);
    expect(screen.getByRole("status", { name: "読み込んでいます" })).toBeInTheDocument();
  });

  it("読み込めない時: 理由ともう一度", async () => {
    const onRetry = vi.fn();
    await show(<ReaderError onRetry={onRetry} />);
    expect(screen.getByRole("alert")).toHaveTextContent("ストーリーを読み込めませんでした。");
    fireEvent.click(screen.getByRole("button", { name: "もう一度 読み込む" }));
    expect(onRetry).toHaveBeenCalledOnce();
  });
});
