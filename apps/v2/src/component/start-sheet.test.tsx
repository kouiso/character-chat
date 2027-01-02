// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { StartSheet, clearOpeningsCache } from "./start-sheet";

const openings = {
  openings: [
    { scene: "夜勤明けの朝、駅前のベンチで", relation: "初めて会う人" },
    { scene: "休みの前の夜、いつもの居酒屋で", relation: "飲み友だち" },
  ],
};

const renderSheet = (onStart = vi.fn(async () => true)) => {
  const utils = render(
    <StartSheet characterId="c1" characterName="ひなた" onStart={onStart} onClose={() => {}} />,
  );
  return { onStart, ...utils };
};

beforeEach(() => {
  vi.restoreAllMocks();
});

afterEach(() => {
  clearOpeningsCache();
  cleanup();
});

describe("StartSheet（板 Start）", () => {
  it("開いた時: 読み込み中のあと、場面とふつうに話しかけると自分で決めるが出る", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify(openings), { status: 200 }),
    );
    renderSheet();
    expect(screen.getByRole("status")).toBeTruthy();
    await waitFor(() => screen.getByText("夜勤明けの朝、駅前のベンチで"));
    // 見出しと関係は折り返しの単位を分けるために別の要素なので、札の説明全体で読む
    expect(screen.getByText("初めて会う人").parentElement?.textContent).toBe(
      "ふたりの関係　初めて会う人",
    );
    expect(screen.getByText("ふつうに話しかける")).toBeTruthy();
    expect(screen.getByText("自分で決める")).toBeTruthy();
  });

  it("読み込めなかった時: 板の文言ともう一度が出て、押すと取り直す", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(null, { status: 502 }))
      .mockResolvedValue(new Response(JSON.stringify(openings), { status: 200 }));
    renderSheet();
    await waitFor(() => screen.getByText("始まり方を読み込めませんでした。"));
    fireEvent.click(screen.getByText("もう一度"));
    await waitFor(() => screen.getByText("夜勤明けの朝、駅前のベンチで"));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("用意した始まり方が無い子の時: 場面が無くてもふつうに話しかけるは出る", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ openings: [] }), { status: 200 }),
    );
    renderSheet();
    await waitFor(() => screen.getByText("ふつうに話しかける"));
    expect(screen.queryByText("ふたりの関係")).toBeNull();
  });

  it("開いた時: 最初の場面が選ばれている（板 Start）", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify(openings), { status: 200 }),
    );
    renderSheet();
    await waitFor(() => screen.getByText("夜勤明けの朝、駅前のベンチで"));
    expect(
      screen
        .getByText("夜勤明けの朝、駅前のベンチで")
        .closest("button")
        ?.getAttribute("aria-pressed"),
    ).toBe("true");
  });

  it("場面を選んで話すと opening の選択が親へ渡る", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify(openings), { status: 200 }),
    );
    const { onStart } = renderSheet();
    await waitFor(() => screen.getByText("夜勤明けの朝、駅前のベンチで"));
    fireEvent.click(screen.getByText("夜勤明けの朝、駅前のベンチで"));
    fireEvent.click(screen.getByText("話す"));
    await waitFor(() =>
      expect(onStart).toHaveBeenCalledWith({
        kind: "opening",
        scene: "夜勤明けの朝、駅前のベンチで",
        relation: "初めて会う人",
      }),
    );
  });

  it("自分で決める: 自由に書くで空のまま進むと板の文言が出て始めない", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify(openings), { status: 200 }),
    );
    const { onStart } = renderSheet();
    await waitFor(() => screen.getByText("自分で決める"));
    fireEvent.click(screen.getByText("自分で決める"));
    fireEvent.click(screen.getByText("自由に書く"));
    fireEvent.click(screen.getByText("これで話す"));
    await waitFor(() => screen.getByText("立場を書くか、ほかの立場を選んでください。"));
    expect(onStart).not.toHaveBeenCalled();
  });

  it("自分で決める: 立場と主導と態度が custom の選択として親へ渡る", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify(openings), { status: 200 }),
    );
    const { onStart } = renderSheet();
    await waitFor(() => screen.getByText("自分で決める"));
    fireEvent.click(screen.getByText("自分で決める"));
    fireEvent.click(screen.getByText("王様"));
    fireEvent.click(screen.getByText("ひなたが主導"));
    fireEvent.click(screen.getByText("従順"));
    fireEvent.click(screen.getByText("これで話す"));
    await waitFor(() =>
      expect(onStart).toHaveBeenCalledWith({
        kind: "custom",
        position: "王様",
        lead: "character",
        attitude: "従順",
      }),
    );
  });

  it("話し始められなかった時: 板の文言が出て入力は残る", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify(openings), { status: 200 }),
    );
    renderSheet(vi.fn(async () => false));
    await waitFor(() => screen.getByText("自分で決める"));
    fireEvent.click(screen.getByText("自分で決める"));
    fireEvent.click(screen.getByText("王様"));
    fireEvent.click(screen.getByText("これで話す"));
    await waitFor(() => screen.getByText("会話を始められませんでした。入れた内容は残っています。"));
    // 入力が残っている（板「入れた内容は残っています」）ことを、選んだ立場で確かめる。
    expect(screen.getByText("王様").getAttribute("aria-pressed")).toBe("true");
  });

  it("送っている間は選び直せない（送った受付と違う文にならないように）", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify(openings), { status: 200 }),
    );
    let finish: (ok: boolean) => void = () => {};
    const pending = new Promise<boolean>((resolve) => {
      finish = resolve;
    });
    renderSheet(vi.fn(() => pending));
    await waitFor(() => screen.getByText("夜勤明けの朝、駅前のベンチで"));
    fireEvent.click(screen.getByText("夜勤明けの朝、駅前のベンチで"));
    fireEvent.click(screen.getByText("話す"));
    await waitFor(() => screen.getByText("始めています"));
    expect(screen.getByText("ふつうに話しかける").closest("button")).toBeDisabled();
    expect(screen.getByText("休みの前の夜、いつもの居酒屋で").closest("button")).toBeDisabled();
    finish(false);
    await waitFor(() => screen.getByText("会話を始められませんでした。入れた内容は残っています。"));
    // 失敗の後も選び直せない。「もう一度」は同じ受付を送り直すだけ。
    expect(screen.getByText("ふつうに話しかける").closest("button")).toBeDisabled();
  });
});

describe("composeStartText（初手へ渡す文）", () => {
  it("場面を選んだ時: 場面と関係がカッコ書きの一文になる", async () => {
    const { composeStartText } = await import("./start-sheet");
    expect(
      composeStartText({
        kind: "opening",
        scene: "夜勤明けの朝、駅前のベンチで",
        relation: "初めて会う人",
      }),
    ).toBe("（夜勤明けの朝、駅前のベンチで。ふたりの関係は初めて会う人）");
  });

  it("ふつうに話しかける: 文は組まない（null）。自分で書いて始める", async () => {
    const { composeStartText } = await import("./start-sheet");
    expect(composeStartText({ kind: "plain" })).toBeNull();
  });

  it("自分で決める: 立場・主導・態度の入った分だけ並ぶ", async () => {
    const { composeStartText } = await import("./start-sheet");
    expect(
      composeStartText({ kind: "custom", position: "王様", lead: "character", attitude: "甘々" }),
    ).toBe("（わたしの立場は王様。この場はあなたが主導。この場でのあなたの態度は甘々）");
    expect(composeStartText({ kind: "custom", position: null, lead: "user", attitude: null })).toBe(
      "（この場はわたしが主導）",
    );
  });

  it("自分で決めるで何も決めなかった時: 文は組まない（null）", async () => {
    const { composeStartText } = await import("./start-sheet");
    expect(
      composeStartText({ kind: "custom", position: null, lead: null, attitude: null }),
    ).toBeNull();
  });

  it("同じ子のシートを開き直しても、始まり方を作り直さない（モデルを呼び直さない）", async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({ openings: [{ scene: "雨の夜、駅で", relation: "初めて会う人" }] }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const first = render(
      <StartSheet
        characterId="c-cache"
        characterName="霜月 鈴"
        onStart={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    await screen.findByText("雨の夜、駅で", { exact: false });
    first.unmount();
    render(
      <StartSheet
        characterId="c-cache"
        characterName="霜月 鈴"
        onStart={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    await screen.findByText("雨の夜、駅で", { exact: false });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("形の崩れた答えは「読み込めなかった時」にする", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ openings: "壊れた" })),
    );
    render(
      <StartSheet characterId="c-broken" characterName="鈴" onStart={vi.fn()} onClose={vi.fn()} />,
    );
    expect(
      await screen.findByText("始まり方を読み込めませんでした。", { exact: false }),
    ).toBeTruthy();
  });
});
