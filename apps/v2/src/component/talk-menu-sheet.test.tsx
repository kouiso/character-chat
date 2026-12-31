// 板 TalkMenu の 1〜8（9・10 は chat-view-turn-key.test.tsx）。状態の名前を試験名に入れる。
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { currentToast, dismissToast } from "../lib/toast";
import { expectBoardCopy } from "../test/board";
import { TalkMenuSheet } from "./talk-menu-sheet";

const META = { title: "朝の散歩", relation: "となりの部屋の住人", createdAt: 0, imageCount: 10 };

let meta = { ...META };
let patches: unknown[] = [];
let patchReply: () => Promise<Response> = async () => Response.json({});

const stubFetch = () =>
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (!url.includes("/conversation")) return Response.json({ settings: { enabled: false } });
      if (init?.method === "PATCH") {
        patches.push(JSON.parse(String(init.body)));
        return patchReply();
      }
      return Response.json(meta);
    }),
  );

const onClose = vi.fn();
const onRestart = vi.fn();

const renderMenu = (conversationId: string | null = "conv") =>
  render(
    <TalkMenuSheet
      characterId="a"
      characterName="紬"
      conversationId={conversationId}
      onRestart={onRestart}
      onJumpToMessage={vi.fn()}
      onChanged={vi.fn()}
      onDeleted={vi.fn()}
      onClose={onClose}
    />,
  );

const openRow = async (name: RegExp) => {
  const row = await screen.findByRole("button", { name });
  await waitFor(() => expect(row).toBeEnabled());
  fireEvent.click(row);
};
const save = () => fireEvent.click(screen.getByRole("button", { name: "保存" }));
const relationInput = () => screen.getByRole("textbox", { name: "ふたりの関係を書く" });
const type = (element: HTMLElement, value: string) =>
  fireEvent.change(element, { target: { value } });

describe("TalkMenuSheet", () => {
  beforeEach(() => {
    meta = { ...META };
    patches = [];
    patchReply = async () => Response.json({});
    stubFetch();
  });
  afterEach(() => {
    cleanup();
    dismissToast();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("メニューを開いた時: 行と値と行き先が出る", async () => {
    renderMenu();
    expect(await screen.findByText("画像 10 枚")).toBeInTheDocument();
    for (const text of [
      "メニュー",
      "紬との設定",
      "声・話しかける",
      "ふたりの関係",
      "となりの部屋の住人",
      "会話の名前",
      "朝の散歩",
      "はじめから話す",
    ]) {
      expect(screen.getByText(text)).toBeInTheDocument();
    }
    const href = (name: RegExp) => screen.getByRole("link", { name }).getAttribute("href");
    expect(href(/紬との設定/)).toBe("/characters/a/settings");
    expect(href(/記憶/)).toBe("/chat/a/memory");
    expect(href(/資料/)).toBe("/chat/a/documents");
    expect(href(/プロフィール/)).toBe("/characters/a");
    expect(screen.getByRole("link", { name: /プロフィール/ })).toHaveTextContent(
      "つぶやき・日記 ほか",
    );
    expect(href(/この会話のアルバム/)).toBe("/chat/a/album?conversationId=conv");
    // 板に無いが残している入口
    expect(screen.getByRole("button", { name: "画像履歴" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "会話を削除" })).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "キャラから話しかける" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "はじめから話す" }));
    expect(onRestart).toHaveBeenCalledTimes(1);
  });

  it("名付けていない会話は、キャラの名前と始めた日（日本時間）を名前に出す", async () => {
    meta = { ...META, title: "", createdAt: Date.UTC(2026, 11, 22, 15, 30) };
    renderMenu();
    expect(await screen.findByText("紬 12月23日")).toBeInTheDocument();
  });

  it("まだ会話が無い時は、名前・関係・アルバムを押せない", () => {
    renderMenu(null);
    expect(screen.getByRole("button", { name: /ふたりの関係/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: /会話の名前/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: /この会話のアルバム/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: "はじめから話す" })).toBeEnabled();
  });

  it("読み込めない時: 理由ともう一度を出し、読み直せる", async () => {
    let fail = true;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (!String(input).includes("/conversation")) return Response.json({});
        return fail ? new Response(null, { status: 500 }) : Response.json(meta);
      }),
    );
    renderMenu();
    expect(await screen.findByText("この会話を読み込めませんでした。")).toBeInTheDocument();
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "もう一度" }));
    expect(await screen.findByText("朝の散歩")).toBeInTheDocument();
  });

  it("「会話の名前」を押した時: 保存すると知らせを出し、元に戻せる", async () => {
    renderMenu();
    await openRow(/会話の名前/);
    expect(screen.getByRole("dialog", { name: "会話の名前を変える" })).toBeInTheDocument();
    expect(screen.getByText("空にして保存すると「無題の会話」になります。")).toBeInTheDocument();
    // 「金曜の夜・鈴の部屋」は板の見本の名前
    expectBoardCopy("TalkMenu", "「会話の名前」を押した時", ["金曜の夜・鈴の部屋"]);
    type(screen.getByRole("textbox", { name: "会話の名前" }), "");
    save();
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(patches).toEqual([{ title: "" }]);
    expect(currentToast()?.text).toBe("会話の名前を変えました");
    act(() => currentToast()?.action?.run());
    await waitFor(() => expect(patches[1]).toEqual({ title: "朝の散歩" }));
  });

  it("名付けていない会話を、そのまま保存しても名前は固定しない", async () => {
    meta = { ...META, title: "" };
    renderMenu();
    await openRow(/会話の名前/);
    save();
    expect(patches).toEqual([]);
    expect(onClose).toHaveBeenCalled();
  });

  it("名前が 200 文字を超える時: 文と数えを出し、保存できない", async () => {
    renderMenu();
    await openRow(/会話の名前/);
    type(screen.getByRole("textbox", { name: "会話の名前" }), "あ".repeat(201));
    expect(
      screen.getByText("会話の名前は 200 文字までです。いま 201 文字です。"),
    ).toBeInTheDocument();
    expect(screen.getByText("201 / 200")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "保存" })).toBeDisabled();
  });

  it("名前を保存できなかった時: 入れた内容を残して、もう一度送れる", async () => {
    patchReply = async () => new Response(null, { status: 500 });
    renderMenu();
    await openRow(/会話の名前/);
    type(screen.getByRole("textbox", { name: "会話の名前" }), "夜の散歩");
    save();
    expect(await screen.findByText("名前を保存できませんでした。")).toBeInTheDocument();
    expect(screen.getByText("入れた内容は残っています。")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "会話の名前" })).toHaveValue("夜の散歩");
    patchReply = async () => Response.json({});
    fireEvent.click(screen.getByRole("button", { name: "もう一度" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(patches).toHaveLength(2);
  });

  it("関係や会話の名前が長い時: 1 行の省略の欄に全文を入れて出す", async () => {
    meta = { ...META, relation: "むかし同じ職場にいた、となりの部屋の住人" };
    renderMenu();
    expect(await screen.findByText(meta.relation)).toHaveClass("v2-talk-menu-value");
  });

  it("「ふたりの関係」を押した時: 今の値が選ばれ、案内が出る", async () => {
    renderMenu();
    await openRow(/ふたりの関係/);
    expect(screen.getByRole("dialog", { name: "ふたりの関係" })).toBeInTheDocument();
    for (const name of ["決めない", "友だち", "恋人", "それ以外を書く"]) {
      expect(screen.getByRole("button", { name })).toBeInTheDocument();
    }
    expect(screen.getByRole("button", { name: "それ以外を書く" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(relationInput()).toHaveValue("となりの部屋の住人");
    expect(relationInput()).toHaveAttribute("placeholder", "例: となりの部屋の住人");
    expect(screen.getByText(/次の返事から、この関係で進みます。/)).toHaveTextContent(
      "話しているうちに、自然に変わることもあります。",
    );
  });

  it("関係の欄が空のまま保存しようとした時: 欄の下に出して、送らない", async () => {
    renderMenu();
    await openRow(/ふたりの関係/);
    type(relationInput(), "　");
    save();
    expect(screen.getByText("関係を書くか、上から選んでください。")).toBeInTheDocument();
    expect(patches).toEqual([]);
  });

  it("関係を保存している間: 「保存しています」で二度は送らない", async () => {
    patchReply = () => new Promise<Response>(() => {});
    renderMenu();
    await openRow(/ふたりの関係/);
    fireEvent.click(screen.getByRole("button", { name: "友だち" }));
    save();
    const busy = await screen.findByRole("button", { name: "保存しています" });
    expect(busy).toBeDisabled();
    fireEvent.submit(busy.closest("form") as HTMLFormElement);
    expect(patches).toEqual([{ relation: "友だち" }]);
  });

  it("関係を保存できなかった時: 選んだ内容を残して、もう一度送れる", async () => {
    patchReply = async () => new Response(null, { status: 500 });
    renderMenu();
    await openRow(/ふたりの関係/);
    type(relationInput(), "幼なじみ");
    save();
    expect(await screen.findByText("関係を保存できませんでした。")).toBeInTheDocument();
    expect(screen.getByText("入れた内容は残っています。")).toBeInTheDocument();
    expect(relationInput()).toHaveValue("幼なじみ");
    fireEvent.click(screen.getByRole("button", { name: "もう一度" }));
    await waitFor(() => expect(patches).toHaveLength(2));
    expect(onClose).not.toHaveBeenCalled();
  });

  it("関係を保存できたあと: 閉じて知らせを出し、元に戻すで前の値を送る", async () => {
    renderMenu();
    await openRow(/ふたりの関係/);
    fireEvent.click(screen.getByRole("button", { name: "決めない" }));
    save();
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(currentToast()?.text).toBe("ふたりの関係を変えました");
    expect(currentToast()?.action?.label).toBe("元に戻す");
    act(() => currentToast()?.action?.run());
    await waitFor(() =>
      expect(patches).toEqual([{ relation: "" }, { relation: "となりの部屋の住人" }]),
    );
  });

  it("保存中に閉じて失敗した時は、知らせで伝える", async () => {
    let reject: (reason: Error) => void = () => {};
    patchReply = () => new Promise<Response>((_, no) => (reject = no));
    const view = renderMenu();
    await openRow(/ふたりの関係/);
    fireEvent.click(screen.getByRole("button", { name: "恋人" }));
    save();
    view.unmount();
    await act(async () => reject(new Error("offline")));
    expect(currentToast()?.text).toBe("関係を保存できませんでした。");
    expect(currentToast()?.action?.label).toBe("もう一度");
  });
});
