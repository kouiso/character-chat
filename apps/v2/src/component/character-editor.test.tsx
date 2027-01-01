import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { characterContentSchema } from "@v2/db/character-version";
import { afterEach, describe, expect, it, vi } from "vitest";

import { characterDraftKey } from "../lib/character-draft";

import { CharacterEditor } from "./character-editor";
import { ToastHost } from "./toast";

import type { AnyRootRoute } from "@tanstack/react-router";

const content = characterContentSchema.parse({
  name: "案内役",
  personality: "旅の案内人",
  speechStyle: "丁寧に話す",
  greeting: "こんにちは。",
});

const renderEditor = async (node: React.ReactNode) => {
  const root = createRootRoute({ component: () => <Outlet /> });
  const children = [
    "/characters/$id/edit",
    "/characters/$id",
    "/characters/$id/versions",
    "/characters/$id/voice",
    "/chat/$id/documents",
    "/characters/create",
  ].map((path, index) =>
    createRoute({
      getParentRoute: (): AnyRootRoute => root,
      path,
      component: () =>
        index === 0 ? (
          <>
            {node}
            <ToastHost />
          </>
        ) : (
          <p>移った先</p>
        ),
    }),
  );
  const router = createRouter({
    routeTree: root.addChildren(children),
    history: createMemoryHistory({ initialEntries: ["/characters/character/edit"] }),
  });
  render(<RouterProvider router={router} />);
  await screen.findByRole("button", { name: /^きほん|^もう一度/ });
  return router;
};

const open = (title: RegExp) => fireEvent.click(screen.getByRole("button", { name: title }));
const fill = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const reply = (detail: unknown, put: () => Response) => async (url: string, init?: RequestInit) => {
  if (init?.method === "PUT") return put();
  if (url.endsWith("/versions")) return Response.json({ currentVersionId: "v1", versions: [] });
  if (url.endsWith("/lore")) return Response.json({ lore: [] });
  return Response.json(detail);
};
const detail = { id: "character", revision: 2, currentVersionId: "v1", content };

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("CharacterEditor", () => {
  it("作成APIへ入力を送り、保存したキャラで新規会話へ進む", async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ id: "created", revision: 1 }));
    vi.stubGlobal("fetch", fetchMock);
    const onSaved = vi.fn().mockResolvedValue(undefined);
    await renderEditor(<CharacterEditor ownerUserId="local" onSaved={onSaved} />);
    open(/^きほん/);
    open(/^性格と話し方/);
    open(/^始まり/);
    fill("名前", content.name);
    fill("性格", content.personality);
    fill("話し方", content.speechStyle);
    fill("はじまりのひとこと", content.greeting);
    open(/^保存$/);
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith("created"));
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/characters",
      expect.objectContaining({ method: "POST" }),
    );
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).not.toHaveProperty("userId");
  });

  const fillNew = () => {
    open(/^きほん/);
    open(/^性格と話し方/);
    open(/^始まり/);
    fill("名前", content.name);
    fill("性格", content.personality);
    fill("話し方", content.speechStyle);
    fill("はじまりのひとこと", content.greeting);
  };
  const sentKeys = (fetchMock: ReturnType<typeof vi.fn>) =>
    fetchMock.mock.calls.map((call) => new Headers(call[1]?.headers).get("Idempotency-Key"));

  it("作った後の移動に失敗して直してから送り直すと、同じ作成 ID で直した中身を送る", async () => {
    const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () =>
      Response.json({ id: "created", revision: 1 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const onSaved = vi
      .fn()
      .mockRejectedValueOnce(new Error("移れない"))
      .mockResolvedValue(undefined);
    await renderEditor(<CharacterEditor ownerUserId="local" onSaved={onSaved} />);
    fillNew();
    open(/^保存$/);
    await screen.findByText("キャラを保存できませんでした。");
    fill("名前", "直した名前");
    open(/^(保存|もう一度)$/);
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(2));
    const keys = sentKeys(fetchMock);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
    expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body)).name).toBe("直した名前");
  });

  it("応答を失って読み込み直した後の保存も、同じ作成 ID を送る", async () => {
    const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () =>
      Response.json({ id: "created", revision: 1 }),
    );
    fetchMock.mockRejectedValueOnce(new TypeError("offline"));
    vi.stubGlobal("fetch", fetchMock);
    const onSaved = vi.fn().mockResolvedValue(undefined);
    await renderEditor(<CharacterEditor ownerUserId="local" onSaved={onSaved} />);
    fillNew();
    open(/^保存$/);
    await screen.findByText("キャラを保存できませんでした。");
    cleanup();
    await renderEditor(<CharacterEditor ownerUserId="local" onSaved={onSaved} />);
    open(/^保存$/);
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    const keys = sentKeys(fetchMock);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
  });

  it("直して保存すると画面に残り、知らせから新しい会話へ進む", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(reply(detail, () => Response.json({ id: "character", revision: 3 }))),
    );
    const onSaved = vi.fn().mockResolvedValue(undefined);
    await renderEditor(
      <CharacterEditor characterId="character" ownerUserId="local" onSaved={onSaved} />,
    );
    open(/^きほん/);
    fill("名前", "変更した名前");
    open(/^保存$/);
    expect(await screen.findByText("保存しました")).toBeInTheDocument();
    expect(onSaved).not.toHaveBeenCalled();
    open(/^新しい会話を始める$/);
    expect(onSaved).toHaveBeenCalledWith("character");
  });

  it("古いrevisionの保存を拒否されても入力を保持し、読み直すと最新になる", async () => {
    vi.stubGlobal("fetch", vi.fn(reply(detail, () => new Response(null, { status: 409 }))));
    const onSaved = vi.fn();
    await renderEditor(
      <CharacterEditor characterId="character" ownerUserId="local" onSaved={onSaved} />,
    );
    open(/^きほん/);
    fill("名前", "変更中の名前");
    open(/^保存$/);
    expect(await screen.findByText("ほかの画面で変えた内容があります。")).toBeInTheDocument();
    expect(screen.getByLabelText("名前")).toHaveValue("変更中の名前");
    expect(onSaved).not.toHaveBeenCalled();
    open(/^読み直す$/);
    open(/^捨てて読み直す$/);
    await waitFor(() =>
      expect(screen.queryByText("ほかの画面で変えた内容があります。")).toBeNull(),
    );
    open(/^きほん/);
    expect(screen.getByLabelText("名前")).toHaveValue("案内役");
  });

  it("読み直している間は編集に戻れず、読み直せなかった後は戻れる", async () => {
    let fail: (cause: Error) => void = () => {};
    let details = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn((input: string, init?: RequestInit) => {
        if (input === "/api/characters/character" && !init?.method) {
          details += 1;
          if (details > 1) return new Promise<Response>((_, reject) => (fail = reject));
        }
        return reply(detail, () => new Response(null, { status: 500 }))(input, init);
      }),
    );
    await renderEditor(
      <CharacterEditor characterId="character" ownerUserId="local" onSaved={vi.fn()} />,
    );
    open(/^ほか/);
    open(/^変更を捨てて読み直す$/);
    open(/^捨てて読み直す$/);
    const back = screen.getByRole("button", { name: "編集に戻る" });
    expect(back).toBeDisabled();
    fail(new Error("offline"));
    await waitFor(() => expect(back).toBeEnabled());
  });

  it("保存していない変更がある時は、戻る前に聞き、閉じると下書きを消す", async () => {
    vi.stubGlobal("fetch", vi.fn(reply(detail, () => new Response(null, { status: 500 }))));
    const router = await renderEditor(
      <CharacterEditor characterId="character" ownerUserId="local" onSaved={vi.fn()} />,
    );
    open(/^きほん/);
    fill("名前", "変更中の名前");
    await waitFor(() =>
      expect(localStorage.getItem(characterDraftKey("local", "character"))).not.toBeNull(),
    );
    fireEvent.click(screen.getByRole("link", { name: "戻る" }));
    // シートは出てから effect で開くので、押せるようになるまで待つ
    fireEvent.click(await screen.findByRole("button", { name: "保存せずに閉じる" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/characters/character"));
    expect(localStorage.getItem(characterDraftKey("local", "character"))).toBeNull();
  });

  it("版の一覧・資料・声へは「ほか」の節からつなぐ", async () => {
    vi.stubGlobal("fetch", vi.fn(reply(detail, () => new Response(null, { status: 500 }))));
    await renderEditor(
      <CharacterEditor characterId="character" ownerUserId="local" onSaved={vi.fn()} />,
    );
    open(/^ほか/);
    expect(screen.getByRole("link", { name: "前の設定" })).toHaveAttribute(
      "href",
      "/characters/character/versions",
    );
    expect(screen.getByRole("link", { name: "資料" })).toHaveAttribute(
      "href",
      "/chat/character/documents",
    );
    expect(screen.getByRole("button", { name: /^資料（キーワード）/ })).toBeInTheDocument();
  });
});
