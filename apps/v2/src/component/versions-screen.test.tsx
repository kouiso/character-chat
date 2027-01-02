// 版の履歴（板 Versions）。版の選択・中身の表示・戻す確かめ・失敗の全面形を確かめる。
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { characterContentSchema } from "@v2/db/character-version";
import { afterEach, describe, expect, it, vi } from "vitest";

import { characterDraftKey } from "../lib/character-draft";
import * as openings from "../lib/openings";
import { VersionsLoadingState, VersionsScreen, type VersionsRow } from "./versions-screen";

import type { AnyRootRoute } from "@tanstack/react-router";

const CHARACTER = { id: "char-1", name: "さくら", revision: 5, ownerUserId: "local" };

// 画面は日本時間で出すので、端末の時刻帯に寄らないように作る
const V1 = { id: "v1", version: 1, createdAt: Date.UTC(2026, 10, 1, 15, 41) };
const V2 = { id: "v2", version: 2, createdAt: Date.UTC(2026, 10, 5, 14, 12) };
const V3 = { id: "v3", version: 3, createdAt: Date.UTC(2026, 10, 7, 12, 30) };

const versions: VersionsRow[] = [V3, V2, V1];

const content = characterContentSchema.parse({
  name: "さくら",
  tagline: "カフェの店員",
  personality: "明るくて聞き上手。",
  speechStyle: "やわらかい話し方。",
  greeting: "「いらっしゃい」",
  prologue: "閉店まぎわのカフェ。",
  appearance: "茶色の髪",
  background: "店の鍵を預かっている。",
  worldSetting: "いまの東京。",
  privateNotes: "閉店の札を少し待つ。",
  userRelationship: "幼なじみで同じカフェの常連",
  memoryInstruction: "",
  memoryKinds: ["fact", "preference"],
  tags: ["再会", "甘々"],
});

const renderWithRouter = async (node: React.ReactNode) => {
  const root = createRootRoute({ component: () => <Outlet /> });
  const children = [
    createRoute({
      getParentRoute: (): AnyRootRoute => root,
      path: "/characters/$id/versions",
      component: () => node,
    }),
    createRoute({
      getParentRoute: (): AnyRootRoute => root,
      path: "/characters/$id/edit",
      component: () => <p>edit</p>,
    }),
    createRoute({
      getParentRoute: (): AnyRootRoute => root,
      path: "/chat/$id",
      component: () => <p>chat</p>,
    }),
  ];
  const router = createRouter({
    routeTree: root.addChildren(children),
    history: createMemoryHistory({ initialEntries: ["/characters/char-1/versions"] }),
  });
  render(<RouterProvider router={router} />);
  await waitFor(() => expect(screen.getByRole("link", { name: "戻る" })).toBeInTheDocument());
};

const detailStamp = (id: string): number => {
  if (id === V1.id) return V1.createdAt;
  if (id === V2.id) return V2.createdAt;
  if (id === V3.id) return V3.createdAt;
  return V1.createdAt;
};

const detailVersion = (id: string): number => {
  const parsed = Number(id.replace(/^v/, ""));
  return Number.isInteger(parsed) && parsed > 0 ? parsed : 1;
};

const stubDetail = (status = 200, detailContent: typeof content = content) => {
  const calls: { url: string; init?: RequestInit }[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    const hit = /\/versions\/([^/]+)$/.exec(url);
    if (hit) {
      return status === 200
        ? Response.json({
            id: hit[1],
            version: detailVersion(hit[1]),
            createdAt: detailStamp(hit[1]),
            content: detailContent,
          })
        : new Response("{}", { status });
    }
    return new Response("{}", { status: 500 });
  });
  return calls;
};

const renderScreen = (props?: { currentVersionId?: string | null; rows?: VersionsRow[] }) =>
  renderWithRouter(
    <VersionsScreen
      character={CHARACTER}
      currentVersionId={props?.currentVersionId ?? V3.id}
      versions={props?.rows ?? versions}
    />,
  );

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  openings.clearOpeningsCache();
});

describe("VersionsScreen", () => {
  it("古い版を選ぶと中身を読んで欄ごとに出し、戻すボタンが出る", async () => {
    stubDetail();
    await renderScreen();
    fireEvent.click(await screen.findByRole("button", { name: "11月2日 0:41の設定を見る" }));
    const detail = await screen.findByRole("region", { name: "選んだ設定の中身" });
    await within(detail).findByRole("heading", { name: "11月2日の設定" });
    expect(within(detail).getByText("カフェの店員")).toBeInTheDocument();
    expect(within(detail).getByText("明るくて聞き上手。")).toBeInTheDocument();
    expect(within(detail).getByText("あなたとの関係性")).toBeInTheDocument();
    expect(within(detail).getByText("幼なじみで同じカフェの常連")).toBeInTheDocument();
    expect(within(detail).getByText("事実、好み")).toBeInTheDocument();
    // 紹介・始まり方・絵の見た目・何を覚えるかは、この版では空。
    expect(within(detail).getAllByText("入っていません").length).toBeGreaterThanOrEqual(4);
    expect(screen.getByRole("button", { name: "この設定に戻す" })).toBeInTheDocument();
  });

  it("いまを選ぶと中身は出さず「いまの設定です」になる", async () => {
    stubDetail();
    await renderScreen();
    fireEvent.click(await screen.findByRole("button", { name: "11月7日 21:30の設定を見る" }));
    expect(screen.getByText("いまの設定です。戻す必要はありません。")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "この設定に戻す" })).not.toBeInTheDocument();
  });

  it("版が現行だけなら「前の設定は、まだありません。」", async () => {
    await renderScreen({ rows: [V3], currentVersionId: V3.id });
    expect(screen.getByText("前の設定は、まだありません。")).toBeInTheDocument();
  });

  it("戻す→確かめ→POST restore→戻した版がいまになり知らせが出る", async () => {
    const calls = stubDetail();
    await renderScreen();
    fireEvent.click(await screen.findByRole("button", { name: "11月2日 0:41の設定を見る" }));
    fireEvent.click(await screen.findByRole("button", { name: "この設定に戻す" }));
    const sheet = await screen.findByRole("alertdialog");
    expect(within(sheet).getByText("11月2日の設定に戻しますか？")).toBeInTheDocument();
    calls.length = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({ url: String(input), init });
        if (init?.method === "POST")
          return Response.json({ id: "char-1", revision: 6, versionId: "v1" });
        return Response.json({ id: "v1", version: 1, createdAt: V1.createdAt, content });
      }),
    );
    fireEvent.click(within(sheet).getByRole("button", { name: "戻す" }));
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent("前の設定に戻しました"),
    );
    expect(calls[0].url).toBe("/api/characters/char-1/restore");
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({
      versionId: "v1",
      expectedRevision: 5,
    });
    const restoredRow = screen.getByRole("button", { name: "11月2日 0:41の設定を見る" });
    expect(within(restoredRow).getByText("いま")).toBeInTheDocument();
    expect(screen.getByText("いまの設定です。戻す必要はありません。")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "この設定に戻す" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "新しい会話を始める" })).toBeInTheDocument();
  });

  it("戻せたら、画面に覚えていた始まり方を捨てて読み直す", async () => {
    let scene = "図書館の窓ぎわで";
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url = String(input);
      // 手で足した始まり方は、鍵の無い答えで返る
      if (url.endsWith("/openings")) {
        return Response.json({ openings: [{ scene, relation: "" }] });
      }
      if (url.endsWith("/restore")) {
        scene = "公園の並木道で";
        return Response.json({ id: "char-1", versionId: V1.id, revision: 6 });
      }
      return Response.json({ id: V1.id, version: 1, createdAt: V1.createdAt, content });
    });
    const scenes = async () =>
      (await openings.sharedOpenings("char-1")).map((opening) => opening.scene);
    expect(await scenes()).toEqual(["図書館の窓ぎわで"]);
    await renderScreen();
    fireEvent.click(await screen.findByRole("button", { name: "11月2日 0:41の設定を見る" }));
    fireEvent.click(await screen.findByRole("button", { name: "この設定に戻す" }));
    fireEvent.click(await screen.findByRole("button", { name: "戻す" }));
    await waitFor(async () => expect(await scenes()).toEqual(["公園の並木道で"]));
  });

  // 戻しはサーバで済んでいるかもしれないので、失敗の時も覚えた場面を持ち続けない
  it.each([
    ["409 が返った", () => Response.json({ message: "conflict" }, { status: 409 })],
    [
      "応答が届かない",
      (): Response => {
        throw new TypeError("Failed to fetch");
      },
    ],
  ])("戻しで%s時も、画面に覚えていた始まり方を捨てて読み直す", async (_name, answer) => {
    let scene = "図書館の窓ぎわで";
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/openings")) {
        return Response.json({ openings: [{ scene, relation: "" }] });
      }
      if (url.endsWith("/restore")) {
        scene = "公園の並木道で";
        return answer();
      }
      if (url === "/api/characters/char-1") {
        return Response.json({ id: "char-1", revision: 6, currentVersionId: "v3", content });
      }
      return Response.json({ id: V1.id, version: 1, createdAt: V1.createdAt, content });
    });
    const scenes = async () =>
      (await openings.sharedOpenings("char-1")).map((opening) => opening.scene);
    expect(await scenes()).toEqual(["図書館の窓ぎわで"]);
    await renderScreen();
    fireEvent.click(await screen.findByRole("button", { name: "11月2日 0:41の設定を見る" }));
    fireEvent.click(await screen.findByRole("button", { name: "この設定に戻す" }));
    fireEvent.click(await screen.findByRole("button", { name: "戻す" }));
    await waitFor(async () => expect(await scenes()).toEqual(["公園の並木道で"]));
  });

  it("戻せなかった時は知らせを出し「もう一度」で同じ戻しをやり直す", async () => {
    stubDetail();
    await renderScreen();
    fireEvent.click(await screen.findByRole("button", { name: "11月2日 0:41の設定を見る" }));
    fireEvent.click(await screen.findByRole("button", { name: "この設定に戻す" }));
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("{}", { status: 503 })),
    );
    const sheet = await screen.findByRole("alertdialog");
    fireEvent.click(within(sheet).getByRole("button", { name: "戻す" }));
    expect(await screen.findByText("前の設定に戻せませんでした。")).toBeInTheDocument();
    const retry = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "POST")
        return Response.json({ id: "char-1", revision: 6, versionId: "v1" });
      return Response.json({ id: "v1", version: 1, createdAt: V1.createdAt, content });
    });
    vi.stubGlobal("fetch", retry);
    fireEvent.click(screen.getByRole("button", { name: "もう一度" }));
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent("前の設定に戻しました"),
    );
    expect(JSON.parse(String(retry.mock.calls[0][1]?.body))).toEqual({
      versionId: "v1",
      expectedRevision: 5,
    });
  });

  it("顔の読み込み失敗は代替文へ切り替え、別の版では画像を出す", async () => {
    stubDetail(200, { ...content, avatarRef: "face-key" });
    await renderScreen();
    const image = await screen.findByAltText("11月5日の顔");
    fireEvent.error(image);
    await waitFor(() => expect(screen.queryByAltText("11月5日の顔")).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "11月2日 0:41の設定を見る" }));
    expect(await screen.findByAltText("11月2日の顔")).toBeInTheDocument();
  });

  it("確かめシートは「やめる」へ focus を移し、閉じると元へ戻す", async () => {
    stubDetail();
    await renderScreen();
    fireEvent.click(await screen.findByRole("button", { name: "11月2日 0:41の設定を見る" }));
    const openButton = await screen.findByRole("button", { name: "この設定に戻す" });
    openButton.focus();
    fireEvent.click(openButton);
    const sheet = await screen.findByRole("alertdialog");
    const cancel = within(sheet).getByRole("button", { name: "やめる" });
    await waitFor(() => expect(cancel).toHaveFocus());
    fireEvent.click(cancel);
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(openButton).toHaveFocus();
  });

  it("409 なら最新 revision を読み直し、確かめたまま次は新しい revision で戻す", async () => {
    stubDetail();
    await renderScreen();
    fireEvent.click(await screen.findByRole("button", { name: "11月2日 0:41の設定を見る" }));
    fireEvent.click(await screen.findByRole("button", { name: "この設定に戻す" }));
    const posts: { versionId: string; expectedRevision: number }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (init?.method === "POST") {
          posts.push(JSON.parse(String(init.body)));
          if (posts.length === 1) return Response.json({ message: "conflict" }, { status: 409 });
          return Response.json({ id: "char-1", revision: 7, versionId: "v1" });
        }
        if (url === "/api/characters/char-1") {
          return Response.json({ id: "char-1", revision: 6, currentVersionId: "v3", content });
        }
        return Response.json({ id: "v1", version: 1, createdAt: V1.createdAt, content });
      }),
    );
    const sheet = await screen.findByRole("alertdialog");
    fireEvent.click(within(sheet).getByRole("button", { name: "戻す" }));
    const reopened = await screen.findByRole("alertdialog");
    expect(within(reopened).getByText(/別の画面で変更がありました/)).toBeInTheDocument();
    const reconfirm = within(reopened).getByRole("button", { name: "戻す" });
    await waitFor(() => expect(reconfirm).toBeEnabled());
    fireEvent.click(reconfirm);
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent("前の設定に戻しました"),
    );
    expect(posts).toEqual([
      { versionId: "v1", expectedRevision: 5 },
      { versionId: "v1", expectedRevision: 6 },
    ]);
  });

  it("失敗からの再試行が 409 なら最新値を読み直して確かめシートへ戻る", async () => {
    stubDetail();
    await renderScreen();
    fireEvent.click(await screen.findByRole("button", { name: "11月2日 0:41の設定を見る" }));
    fireEvent.click(await screen.findByRole("button", { name: "この設定に戻す" }));
    let posts = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (init?.method === "POST") {
          posts += 1;
          return posts === 1
            ? Response.json({ message: "unavailable" }, { status: 503 })
            : Response.json({ message: "conflict" }, { status: 409 });
        }
        if (url === "/api/characters/char-1") {
          return Response.json({ id: "char-1", revision: 6, currentVersionId: "v3", content });
        }
        return Response.json({ id: "v1", version: 1, createdAt: V1.createdAt, content });
      }),
    );
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "戻す" }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "もう一度" }));
    const reopened = await screen.findByRole("alertdialog");
    expect(within(reopened).getByText(/別の画面で変更がありました/)).toBeInTheDocument();
    expect(screen.queryByText("前の設定に戻せませんでした。")).not.toBeInTheDocument();
  });

  it("下書き削除の失敗は戻し成功と分けて知らせ、削除だけやり直せる", async () => {
    const draftKey = characterDraftKey(CHARACTER.ownerUserId, CHARACTER.id);
    localStorage.setItem(draftKey, "draft");
    stubDetail();
    await renderScreen();
    fireEvent.click(await screen.findByRole("button", { name: "11月2日 0:41の設定を見る" }));
    fireEvent.click(await screen.findByRole("button", { name: "この設定に戻す" }));
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === "POST")
          return Response.json({ id: "char-1", revision: 6, versionId: "v1" });
        return Response.json({ id: "v1", version: 1, createdAt: V1.createdAt, content });
      }),
    );
    let failOnce = true;
    const shouldFail = (key: string) => {
      if (!failOnce || key !== draftKey) return false;
      failOnce = false;
      return true;
    };
    // Node 26 では localStorage が Storage 型の実装へ載らず、型と実体の両方へ仕掛けると片方が効かない。
    if (Object.getPrototypeOf(localStorage) === Storage.prototype) {
      const originalRemove = Storage.prototype.removeItem;
      vi.spyOn(Storage.prototype, "removeItem").mockImplementation(function (
        this: Storage,
        key: string,
      ) {
        if (shouldFail(key)) throw new Error("storage denied");
        originalRemove.call(this, key);
      });
    } else {
      const originalRemove = localStorage.removeItem.bind(localStorage);
      vi.spyOn(localStorage, "removeItem").mockImplementation((key: string) => {
        if (shouldFail(key)) throw new Error("storage denied");
        originalRemove(key);
      });
    }
    const sheet = await screen.findByRole("alertdialog");
    fireEvent.click(within(sheet).getByRole("button", { name: "戻す" }));
    expect(
      await screen.findByText("前の設定に戻しました。端末の下書きは残っています。"),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "もう一度" }));
    await waitFor(() =>
      expect(
        screen.queryByText("前の設定に戻しました。端末の下書きは残っています。"),
      ).not.toBeInTheDocument(),
    );
    expect(localStorage.getItem(draftKey)).toBeNull();
    expect(screen.getByRole("link", { name: "新しい会話を始める" })).toBeInTheDocument();
  });

  it("版の中身が 404 なら「この設定が見つかりませんでした。」", async () => {
    // 開いた時点で先に選ばれる古い版（v2）の中身が無い形。
    stubDetail(404);
    await renderScreen();
    expect(await screen.findByText("この設定が見つかりませんでした。")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "編集に戻る" })).toBeInTheDocument();
  });

  it("版の中身が読めない時は「もう一度」で読み直す", async () => {
    stubDetail(500);
    await renderScreen();
    expect(await screen.findByText("この設定の中身を読み込めませんでした。")).toBeInTheDocument();
    stubDetail();
    fireEvent.click(screen.getByRole("button", { name: "もう一度" }));
    expect(await screen.findByText("カフェの店員")).toBeInTheDocument();
  });

  it("版が多い時は 5 行まで「もっと前を見る」で全部出す", async () => {
    stubDetail();
    const many: VersionsRow[] = Array.from({ length: 7 }, (_, i) => ({
      id: `v${i + 1}`,
      version: i + 1,
      createdAt: V1.createdAt + i * 86_400_000,
    }));
    await renderScreen({ rows: many, currentVersionId: many[0].id });
    const group = screen.getByRole("group", { name: "前の設定" });
    expect(within(group).getAllByRole("button")).toHaveLength(5);
    fireEvent.click(screen.getByRole("button", { name: "もっと前を見る" }));
    expect(within(group).getAllByRole("button")).toHaveLength(7);
  });

  const restoreRejected = async (reply: () => Response) => {
    stubDetail();
    await renderScreen();
    fireEvent.click(await screen.findByRole("button", { name: "11月2日 0:41の設定を見る" }));
    fireEvent.click(await screen.findByRole("button", { name: "この設定に戻す" }));
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => reply()),
    );
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "戻す" }),
    );
  };

  it.each([
    [422, { message: "未成年を思わせる表現が含まれているため保存できません" }],
    [409, { code: "avatar_missing", message: "選んだ顔の画像が見つかりません。" }],
  ])("%i で断られた版は理由を出し、送り直しを勧めない", async (status, body) => {
    await restoreRejected(() => Response.json(body, { status }));
    expect(await screen.findByText(body.message)).toBeInTheDocument();
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "もう一度" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "この設定に戻す" })).toBeDisabled();
  });

  it("失敗の後に別の版を選ぶと、失敗の表示と「もう一度」は消える", async () => {
    await restoreRejected(() => new Response("{}", { status: 503 }));
    await screen.findByRole("button", { name: "もう一度" });
    fireEvent.click(screen.getByRole("button", { name: "11月5日 23:12の設定を見る" }));
    expect(screen.queryByText("前の設定に戻せませんでした。")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "もう一度" })).not.toBeInTheDocument();
  });

  it("戻したら、始まり方の読み置きを捨てる", async () => {
    const forget = vi.spyOn(openings, "forgetOpenings");
    stubDetail();
    await renderScreen();
    fireEvent.click(await screen.findByRole("button", { name: "11月2日 0:41の設定を見る" }));
    fireEvent.click(await screen.findByRole("button", { name: "この設定に戻す" }));
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ id: "char-1", revision: 6, versionId: "v1" })),
    );
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "戻す" }),
    );
    await screen.findByText("前の設定に戻しました");
    expect(forget).toHaveBeenCalledWith("char-1");
  });

  it("絵の見た目は入っている欄を名前つきで出し、始まり方は 1 件ずつ出す", async () => {
    stubDetail(200, {
      ...content,
      openingScenes: ["雨宿りの軒先", "本屋の前"],
      lookHair: "茶色",
      lookOutfit: "白いシャツ",
    });
    await renderScreen();
    expect(await screen.findByText("髪: 茶色")).toBeInTheDocument();
    expect(screen.getByText("いつもの服: 白いシャツ")).toBeInTheDocument();
    expect(screen.queryByText(/^目: /)).not.toBeInTheDocument();
    expect(screen.getByText("雨宿りの軒先")).toBeInTheDocument();
    expect(screen.getByText("本屋の前")).toBeInTheDocument();
  });

  const confirmRestore = async () => {
    fireEvent.click(await screen.findByRole("button", { name: "この設定に戻す" }));
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "戻す" }),
    );
  };

  it("成功の後に別の版で失敗したら、前の成功の知らせは残らない", async () => {
    let posts = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === "POST") {
          posts += 1;
          return posts === 1
            ? Response.json({ id: "char-1", revision: 6, versionId: "v1" })
            : new Response("{}", { status: 503 });
        }
        const id = String(input).split("/").at(-1) ?? "";
        return Response.json({ id, version: 1, createdAt: detailStamp(id), content });
      }),
    );
    await renderScreen();
    fireEvent.click(await screen.findByRole("button", { name: "11月2日 0:41の設定を見る" }));
    await confirmRestore();
    await screen.findByText("前の設定に戻しました");
    fireEvent.click(screen.getByRole("button", { name: "11月5日 23:12の設定を見る" }));
    await confirmRestore();
    await screen.findByText("前の設定に戻せませんでした。");
    expect(screen.queryByText("前の設定に戻しました")).not.toBeInTheDocument();
  });

  it("送り直しの間は、別の版を選べない", async () => {
    await restoreRejected(() => new Response("{}", { status: 503 }));
    const retry = await screen.findByRole("button", { name: "もう一度" });
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>(() => {})),
    );
    fireEvent.click(retry);
    const other = screen.getByRole("button", { name: "11月5日 23:12の設定を見る" });
    fireEvent.click(other);
    expect(other).toHaveAttribute("aria-pressed", "false");
  });

  it("戻している間にシートへ cancel(Esc) が届いても、シートは残る", async () => {
    stubDetail();
    await renderScreen();
    fireEvent.click(await screen.findByRole("button", { name: "11月2日 0:41の設定を見る" }));
    fireEvent.click(await screen.findByRole("button", { name: "この設定に戻す" }));
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>(() => {})),
    );
    const sheet = await screen.findByRole("alertdialog");
    fireEvent.click(within(sheet).getByRole("button", { name: "戻す" }));
    await within(sheet).findByRole("button", { name: "戻しています" });
    const cancel = new Event("cancel", { bubbles: false, cancelable: true });
    fireEvent(sheet, cancel);
    expect(cancel.defaultPrevented).toBe(true);
    expect(screen.getByRole("alertdialog")).toBe(sheet);
  });

  it("読み込み中は、板と同じ 3 行の面だけを出す", async () => {
    await renderWithRouter(<VersionsLoadingState characterId="char-1" />);
    const skeleton = screen.getByRole("status", { name: "読み込んでいます" });
    expect(skeleton.querySelectorAll(".v2-versions-skeleton-row")).toHaveLength(3);
    expect(skeleton.querySelectorAll(".v2-versions-skeleton-bar")).toHaveLength(3);
    expect(skeleton.querySelector(".v2-versions-skeleton-line")).toBeNull();
  });
});
