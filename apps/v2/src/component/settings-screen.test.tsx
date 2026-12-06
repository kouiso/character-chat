// 設定（板 Settings）。押してすぐ効く切替の見た目、楽観切替・失敗時の巻き戻しと
// 「もう一度」の再送、骨組み・読み込み失敗の形を板どおりに出せることを確かめる。
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  SettingsErrorState,
  SettingsLoadingState,
  SettingsScreen,
  type UserSettings,
} from "./settings-screen";

import type { AnyRootRoute } from "@tanstack/react-router";

const BASE: UserSettings = {
  chatMode: "standard",
  style: "balanced",
  narrationPov: "first",
  replyStyle: "normal",
  voiceAutoplay: false,
  handedness: "right",
};

const renderWithRouter = async (node: React.ReactNode) => {
  const root = createRootRoute({ component: () => <Outlet /> });
  const children = [
    createRoute({
      getParentRoute: (): AnyRootRoute => root,
      path: "/settings",
      component: () => node,
    }),
    createRoute({
      getParentRoute: (): AnyRootRoute => root,
      path: "/my",
      component: () => <p>my</p>,
    }),
  ];
  const router = createRouter({
    routeTree: root.addChildren(children),
    history: createMemoryHistory({ initialEntries: ["/settings"] }),
  });
  render(<RouterProvider router={router} />);
  await waitFor(() => expect(screen.getByRole("link", { name: "戻る" })).toBeInTheDocument());
};

const renderScreen = (settings: UserSettings = BASE) =>
  renderWithRouter(<SettingsScreen settings={settings} />);

const stubSettingsPut = (impl: (body: Record<string, unknown>) => Promise<{ ok: boolean }>) => {
  const calls: Record<string, unknown>[] = [];
  vi.stubGlobal("fetch", async (_input: RequestInfo | URL, init?: RequestInit) => {
    calls.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    const result = await impl(calls[calls.length - 1]);
    return new Response("{}", { status: result.ok ? 200 : 500 });
  });
  return calls;
};

const stubSettingsPutThrow = () => {
  const calls: Record<string, unknown>[] = [];
  vi.stubGlobal("fetch", async (_input: RequestInfo | URL, init?: RequestInit) => {
    calls.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    throw new TypeError("fetch failed");
  });
  return calls;
};

const selectedIn = (name: string) =>
  within(screen.getByRole("radiogroup", { name }))
    .getAllByRole("radio")
    .find((radio) => radio.getAttribute("aria-checked") === "true");

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("SettingsScreen（板 Settings）", () => {
  it("ふだん: 板の項目を順どおりに出し、いまの値が選ばれている", async () => {
    await renderScreen();

    expect(screen.getByRole("link", { name: "戻る" })).toBeInTheDocument();
    expect(screen.getByText("変えると、次の返事から、どの子にも効きます。")).toBeInTheDocument();

    const mode = screen.getByRole("radiogroup", { name: "返事の長さ" });
    expect(
      within(mode)
        .getAllByRole("radio")
        .map((r) => r.textContent),
    ).toEqual(["たっぷり", "ふつう", "短め"]);
    expect(selectedIn("返事の長さ")?.textContent).toBe("ふつう");

    const style = screen.getByRole("radiogroup", { name: "文体" });
    expect(
      within(style)
        .getAllByRole("radio")
        .map((r) => r.textContent),
    ).toEqual(["そのまま", "地の文重め", "会話重め"]);
    expect(selectedIn("文体")?.textContent).toBe("そのまま");

    const pov = screen.getByRole("radiogroup", { name: "語りの視点" });
    expect(
      within(pov)
        .getAllByRole("radio")
        .map((r) => r.textContent),
    ).toEqual(["一人称", "二人称", "三人称"]);
    expect(selectedIn("語りの視点")?.textContent).toBe("一人称");

    const reply = screen.getByRole("radiogroup", { name: "返答スタイル" });
    expect(
      within(reply)
        .getAllByRole("radio")
        .map((r) => r.textContent),
    ).toEqual(["ふつう", "選択肢", "連続"]);
    expect(selectedIn("返答スタイル")?.textContent).toBe("ふつう");

    const hand = screen.getByRole("radiogroup", { name: "持つ手" });
    expect(
      within(hand)
        .getAllByRole("radio")
        .map((r) => r.textContent),
    ).toEqual(["右", "左"]);
    expect(selectedIn("持つ手")?.textContent).toBe("右");

    expect(
      screen.getByRole("switch", { name: "声を自動で再生" }).getAttribute("aria-checked"),
    ).toBe("false");
    expect(screen.getByText("AI がおぼえた好み")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("「会話に合わせて AI が変える」注記は、長さ・文体・視点の後ろ、返答スタイルの前にある（#408）", async () => {
    await renderScreen();

    const note = screen.getByText("どちらも、会話に合わせて AI が変えることがあります。");
    const pov = screen.getByRole("radiogroup", { name: "語りの視点" });
    const reply = screen.getByRole("radiogroup", { name: "返答スタイル" });
    const follows = Node.DOCUMENT_POSITION_FOLLOWING;
    // 注記が返答スタイルの直後に来ると、AI が返答スタイルまで勝手に変えるように読める。
    expect(pov.compareDocumentPosition(note) & follows).toBeTruthy();
    expect(note.compareDocumentPosition(reply) & follows).toBeTruthy();
  });

  it("選ぶと先に切り替わり、/api/settings へその項目だけ PUT する", async () => {
    const calls = stubSettingsPut(async () => ({ ok: true }));
    await renderScreen();

    fireEvent.click(screen.getByRole("radio", { name: "たっぷり" }));
    expect(selectedIn("返事の長さ")?.textContent).toBe("たっぷり");
    await waitFor(() => expect(calls).toEqual([{ chatMode: "quality" }]));

    fireEvent.click(screen.getByRole("switch", { name: "声を自動で再生" }));
    expect(
      screen.getByRole("switch", { name: "声を自動で再生" }).getAttribute("aria-checked"),
    ).toBe("true");
    await waitFor(() => expect(calls).toEqual([{ chatMode: "quality" }, { voiceAutoplay: true }]));
  });

  it("返答スタイルを選ぶと replyStyle だけ PUT する（#408）", async () => {
    const calls = stubSettingsPut(async () => ({ ok: true }));
    await renderScreen();

    fireEvent.click(screen.getByRole("radio", { name: "選択肢" }));
    expect(selectedIn("返答スタイル")?.textContent).toBe("選択肢");
    await waitFor(() => expect(calls).toEqual([{ replyStyle: "choices" }]));
  });

  it("返答スタイルを「連続」にすると replyStyle=burst だけ PUT する（#435）", async () => {
    const calls = stubSettingsPut(async () => ({ ok: true }));
    await renderScreen();

    fireEvent.click(screen.getByRole("radio", { name: "連続" }));
    expect(selectedIn("返答スタイル")?.textContent).toBe("連続");
    await waitFor(() => expect(calls).toEqual([{ replyStyle: "burst" }]));
  });

  it("返答スタイルの保存成功でも props の object を書き換えない（#408）", async () => {
    const calls = stubSettingsPut(async () => ({ ok: true }));
    const settings = { ...BASE };
    await renderScreen(settings);

    fireEvent.click(screen.getByRole("radio", { name: "選択肢" }));
    expect(selectedIn("返答スタイル")?.textContent).toBe("選択肢");
    await waitFor(() => expect(calls).toEqual([{ replyStyle: "choices" }]));
    // PUT 完了後の確定値更新まで流してから見ないと、楽観更新だけで誤って緑になる。
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(settings.replyStyle).toBe("normal");
  });

  it("返答スタイルの保存に失敗すると選びを戻し、その欄へ「もう一度」を出す（#408）", async () => {
    const calls = stubSettingsPut(async () => ({ ok: false }));
    await renderScreen();

    fireEvent.click(screen.getByRole("radio", { name: "選択肢" }));
    expect(selectedIn("返答スタイル")?.textContent).toBe("選択肢");

    await waitFor(() =>
      expect(screen.getByText("保存できませんでした。前の設定のままです。")).toBeInTheDocument(),
    );
    expect(selectedIn("返答スタイル")?.textContent).toBe("ふつう");
    expect(screen.getAllByRole("alert")).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "もう一度" }));
    await waitFor(() =>
      expect(calls).toEqual([{ replyStyle: "choices" }, { replyStyle: "choices" }]),
    );
  });

  it("語りの視点を選ぶと narrationPov だけ PUT する（#347）", async () => {
    const calls = stubSettingsPut(async () => ({ ok: true }));
    await renderScreen();

    fireEvent.click(screen.getByRole("radio", { name: "三人称" }));
    expect(selectedIn("語りの視点")?.textContent).toBe("三人称");
    await waitFor(() => expect(calls).toEqual([{ narrationPov: "third" }]));
  });

  it("返答スタイルを選ぶと replyStyle だけ PUT する（#408）", async () => {
    const calls = stubSettingsPut(async () => ({ ok: true }));
    await renderScreen();

    fireEvent.click(screen.getByRole("radio", { name: "選択肢" }));
    expect(selectedIn("返答スタイル")?.textContent).toBe("選択肢");
    await waitFor(() => expect(calls).toEqual([{ replyStyle: "choices" }]));
  });

  it("左右・上下の矢印キーで選択が動き、保存の PUT が走る", async () => {
    const calls = stubSettingsPut(async () => ({ ok: true }));
    await renderScreen();
    const mode = screen.getByRole("radiogroup", { name: "返事の長さ" });
    const standard = within(mode).getByRole("radio", { name: "ふつう" });

    standard.focus();
    fireEvent.keyDown(standard, { key: "ArrowRight" });
    await waitFor(() => expect(calls).toEqual([{ chatMode: "light" }]));
    const light = within(mode).getByRole("radio", { name: "短め" });
    expect(light).toHaveAttribute("aria-checked", "true");
    expect(document.activeElement).toBe(light);

    fireEvent.keyDown(light, { key: "ArrowUp" });
    await waitFor(() => expect(calls).toEqual([{ chatMode: "light" }, { chatMode: "standard" }]));
    expect(standard).toHaveAttribute("aria-checked", "true");
    expect(document.activeElement).toBe(standard);
  });

  it("修飾キー付きの矢印キーでは設定を変えない", async () => {
    const calls = stubSettingsPut(async () => ({ ok: true }));
    await renderScreen();
    const mode = screen.getByRole("radiogroup", { name: "返事の長さ" });
    const standard = within(mode).getByRole("radio", { name: "ふつう" });

    standard.focus();
    fireEvent.keyDown(standard, { key: "ArrowRight", ctrlKey: true });
    fireEvent.keyDown(standard, { key: "ArrowLeft", altKey: true });
    fireEvent.keyDown(standard, { key: "ArrowDown", metaKey: true });
    await act(async () => {});

    expect(calls).toEqual([]);
    expect(standard).toHaveAttribute("aria-checked", "true");
  });

  it("Tab で入れる項目は選ばれている項目だけにする（roving tabindex）", async () => {
    await renderScreen();

    for (const name of ["返事の長さ", "文体", "語りの視点", "返答スタイル", "持つ手"]) {
      const group = screen.getByRole("radiogroup", { name });
      const radios = within(group).getAllByRole("radio");
      const selected = radios.find((radio) => radio.getAttribute("aria-checked") === "true");
      expect(selected).toHaveAttribute("tabindex", "0");
      for (const radio of radios.filter((entry) => entry !== selected)) {
        expect(radio).toHaveAttribute("tabindex", "-1");
      }
    }
  });

  it("保存に失敗すると選びを元に戻し、その項目の下に「もう一度」を出す", async () => {
    const calls = stubSettingsPut(async () => ({ ok: false }));
    await renderScreen();

    fireEvent.click(screen.getByRole("radio", { name: "左" }));
    expect(selectedIn("持つ手")?.textContent).toBe("左");

    await waitFor(() =>
      expect(screen.getByText("保存できませんでした。前の設定のままです。")).toBeInTheDocument(),
    );
    expect(selectedIn("持つ手")?.textContent).toBe("右");
    // 失敗は持つ手の項目の下にだけ出る
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(screen.queryByText("オフラインです。前の設定のままです。")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "もう一度" }));
    await waitFor(() => expect(calls).toEqual([{ handedness: "left" }, { handedness: "left" }]));
  });

  it("返答スタイルの保存に失敗すると「ふつう」に戻り、その欄の下に「もう一度」を出す（#408）", async () => {
    const calls = stubSettingsPut(async () => ({ ok: false }));
    await renderScreen();

    fireEvent.click(screen.getByRole("radio", { name: "選択肢" }));

    await waitFor(() =>
      expect(screen.getByText("保存できませんでした。前の設定のままです。")).toBeInTheDocument(),
    );
    expect(selectedIn("返答スタイル")?.textContent).toBe("ふつう");
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(
      within(screen.getByRole("region", { name: "返答スタイル" })).getByRole("alert"),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "もう一度" }));
    await waitFor(() =>
      expect(calls).toEqual([{ replyStyle: "choices" }, { replyStyle: "choices" }]),
    );
  });

  it("返答スタイルの欄に、会話画面にまだ出ないこととチップは別であることを書く（#408）", async () => {
    await renderScreen();

    const region = within(screen.getByRole("region", { name: "返答スタイル" }));
    // #359 の「分かれ道と候補チップは別」を利用者に伝える唯一の文なので、消えたら落とす。
    expect(region.getByText(/返事のあとに物語の分かれ道を並べる予定です/)).toBeInTheDocument();
    expect(region.getByText(/会話画面にはまだ出ません/)).toBeInTheDocument();
    expect(region.getByText(/連続も返事の出方にはまだ効きません/)).toBeInTheDocument();
    expect(
      region.getByText(/次に言う文の候補は、会話ごとの切り替えのままです/),
    ).toBeInTheDocument();
  });

  it("「選択肢」で描くと選択肢が選ばれており、「ふつう」へ戻すと replyStyle: normal を PUT する", async () => {
    const calls = stubSettingsPut(async () => ({ ok: true }));
    await renderScreen({ ...BASE, replyStyle: "choices" });

    expect(selectedIn("返答スタイル")?.textContent).toBe("選択肢");
    fireEvent.click(screen.getByRole("radio", { name: "ふつう", checked: false }));
    expect(selectedIn("返答スタイル")?.textContent).toBe("ふつう");
    await waitFor(() => expect(calls).toEqual([{ replyStyle: "normal" }]));
  });

  it("凍結した settings でも保存でき、渡した物は変わらず、確定値が次の巻き戻し先になる", async () => {
    // 成功は「選択肢」の1回目だけ。2回目（ふつう）は失敗させて、巻き戻し先を見る。
    const calls = stubSettingsPut(async () => ({ ok: calls.length === 1 }));
    const frozen = Object.freeze({ ...BASE });
    await renderScreen(frozen);

    fireEvent.click(screen.getByRole("radio", { name: "選択肢" }));
    await waitFor(() => expect(calls).toEqual([{ replyStyle: "choices" }]));
    fireEvent.click(screen.getByRole("radio", { name: "ふつう", checked: false }));

    await waitFor(() =>
      expect(screen.getByText("保存できませんでした。前の設定のままです。")).toBeInTheDocument(),
    );
    // 確定値を props の物へ直接書くと凍結で投げ、巻き戻し先が「ふつう」のまま残る。
    expect(selectedIn("返答スタイル")?.textContent).toBe("選択肢");
    expect(frozen).toEqual(BASE);
  });

  it("矢印キーで選択が隣へ動き、焦点も付いていき、その項目だけ PUT する（#416）", async () => {
    const calls = stubSettingsPut(async () => ({ ok: true }));
    await renderScreen();

    const mode = within(screen.getByRole("radiogroup", { name: "返事の長さ" }));
    const [quality, standard, light] = mode.getAllByRole("radio");
    act(() => standard.focus());

    fireEvent.keyDown(standard, { key: "ArrowRight" });
    expect(light).toHaveAttribute("aria-checked", "true");
    expect(standard).toHaveAttribute("aria-checked", "false");
    expect(light).toHaveFocus();

    // 端では反対側へ回る。
    fireEvent.keyDown(light, { key: "ArrowDown" });
    expect(quality).toHaveAttribute("aria-checked", "true");
    expect(quality).toHaveFocus();

    fireEvent.keyDown(quality, { key: "ArrowLeft" });
    expect(light).toHaveAttribute("aria-checked", "true");
    fireEvent.keyDown(light, { key: "ArrowUp" });
    expect(standard).toHaveAttribute("aria-checked", "true");
    fireEvent.keyDown(standard, { key: "End" });
    expect(light).toHaveAttribute("aria-checked", "true");
    fireEvent.keyDown(light, { key: "Home" });
    expect(quality).toHaveAttribute("aria-checked", "true");

    await waitFor(() =>
      expect(calls).toEqual([
        { chatMode: "light" },
        { chatMode: "quality" },
        { chatMode: "light" },
        { chatMode: "standard" },
        { chatMode: "light" },
        { chatMode: "quality" },
      ]),
    );
  });

  it("どの切り替えも Tab の入口は選択中の1つだけ（roving tabindex、#416）", async () => {
    stubSettingsPut(async () => ({ ok: true }));
    await renderScreen({ ...BASE, narrationPov: "second", replyStyle: "choices" });

    for (const name of ["返事の長さ", "文体", "語りの視点", "返答スタイル", "持つ手"]) {
      const radios = within(screen.getByRole("radiogroup", { name })).getAllByRole("radio");
      const stops = radios.filter((radio) => radio.tabIndex === 0);
      expect(stops, name).toHaveLength(1);
      expect(stops[0], name).toHaveAttribute("aria-checked", "true");
    }

    // 矢印で動くと入口も付いていく。
    const pov = within(screen.getByRole("radiogroup", { name: "語りの視点" }));
    fireEvent.keyDown(pov.getByRole("radio", { name: "二人称" }), { key: "ArrowRight" });
    expect(pov.getByRole("radio", { name: "三人称" }).tabIndex).toBe(0);
    expect(pov.getByRole("radio", { name: "二人称" }).tabIndex).toBe(-1);
  });

  it("矢印以外のキーは既定の動きに任せる（Tab・Space・Enter を奪わない、#416）", async () => {
    const calls = stubSettingsPut(async () => ({ ok: true }));
    await renderScreen();

    const left = screen.getByRole("radio", { name: "左" });
    // fireEvent は既定の動きが止められていなければ true を返す。
    for (const key of [" ", "Enter", "Tab"]) {
      expect(fireEvent.keyDown(left, { key }), key).toBe(true);
    }
    expect(selectedIn("持つ手")?.textContent).toBe("右");
    expect(calls).toEqual([]);
    // 押した時の選び（ブラウザでは Space・Enter がここに来る）はそのまま効く。
    fireEvent.click(left);
    expect(selectedIn("持つ手")?.textContent).toBe("左");
    await waitFor(() => expect(calls).toEqual([{ handedness: "left" }]));
  });

  it("圏外の失敗はオフラインの文に替わる", async () => {
    const calls = stubSettingsPutThrow();
    const onLine = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    await renderScreen();

    fireEvent.click(screen.getByRole("radio", { name: "会話重め" }));
    await waitFor(() =>
      expect(screen.getByText("オフラインです。前の設定のままです。")).toBeInTheDocument(),
    );
    expect(selectedIn("文体")?.textContent).toBe("そのまま");
    expect(calls).toEqual([{ style: "dialogue" }]);
    onLine.mockRestore();
  });

  it("新しい選択の途中で古い書き込みが失敗しても、新しい選びを巻き戻さない", async () => {
    // 「左」の書き込みだけ開いたままにして、あとから失敗させる。
    const deferred: { resolve: (v: { ok: boolean }) => void } = { resolve: () => {} };
    stubSettingsPut(
      (body) =>
        new Promise((resolve) => {
          if (body.handedness === "left") {
            deferred.resolve = resolve;
            return;
          }
          resolve({ ok: true });
        }),
    );
    await renderScreen();

    fireEvent.click(screen.getByRole("radio", { name: "左" }));
    fireEvent.click(screen.getByRole("radio", { name: "右" }));
    expect(selectedIn("持つ手")?.textContent).toBe("右");

    // 後から「左」の書き込みが失敗しても「右」の選びは残る
    await act(async () => {
      deferred.resolve({ ok: false });
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(selectedIn("持つ手")?.textContent).toBe("右");
  });
});

describe("SettingsLoadingState / SettingsErrorState", () => {
  it("読み込み中は骨組みだけ（読み上げは「読み込んでいます」）", async () => {
    await renderWithRouter(<SettingsLoadingState />);
    expect(screen.getByRole("status", { name: "読み込んでいます" })).toBeInTheDocument();
    expect(screen.queryByRole("radio")).toBeNull();
  });

  it("読み込めなかった時は札＋「もう一度」で、押すとやり直す", async () => {
    const onRetry = vi.fn();
    await renderWithRouter(<SettingsErrorState onRetry={onRetry} />);
    expect(screen.getByText("設定を読み込めませんでした。")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "もう一度" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});
