// #354/#309: キャラの削除。板の「キャラ」3 状態と、入口の振る舞いを固定する。
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CharacterDeleteButton } from "./character-delete-button";

const navigate = vi.fn().mockResolvedValue(undefined);
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => navigate }));

const stubFetch = (conversations: unknown[], listStatus = 200) => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) =>
      init?.method === "DELETE"
        ? Response.json({ deleted: true })
        : Response.json({ conversations }, { status: listStatus }),
    ),
  );
};

const open = async (name: string, onDeleted?: () => void) => {
  render(<CharacterDeleteButton characterId="c1" name={name} onDeleted={onDeleted} />);
  fireEvent.click(screen.getByRole("button", { name: "このキャラを解除する" }));
  return screen.findByRole("alertdialog");
};

describe("CharacterDeleteButton", () => {
  beforeEach(() => stubFetch([]));
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    navigate.mockClear();
  });

  it("キャラ: 会話が無い時の題と、残る物の説明", async () => {
    const sheet = await open("さくら");
    expect(sheet).toHaveAccessibleName("さくらを削除しますか？");
    expect(sheet.textContent).toContain(
      "さくらの記憶とアルバムが消えます。ストーリー・クリップ・グループの発言は、「削除された子」として残ります。元に戻せません。",
    );
  });

  it("キャラ（会話が残っている時）: 会話の名前と件数を並べる", async () => {
    stubFetch([{ id: "v1", name: "閉店まぎわのカフェで", updatedAt: Date.now() - 86_400_000 }]);
    const sheet = await open("さくら");
    expect(sheet.querySelector("h2")?.textContent).toBe("さくらを、会話ごと削除しますか？");
    expect(sheet.textContent).toContain("閉店まぎわのカフェできのう");
    expect(sheet.textContent).toContain("会話 1 件と、記憶・アルバムが消えます。");
  });

  it("キャラ（長い名前・長い会話の名前）: 全部の文字を出し、題の尾は折らない", async () => {
    const name = "エレオノーラ・ヴァレンティーナ";
    const long = "週末の夜、路地裏のバーのカウンターで、閉店のあとに二人きり";
    stubFetch([{ id: "v1", name: long, updatedAt: Date.now() }]);
    const sheet = await open(name);
    expect(sheet.querySelector("h2")?.textContent).toBe(`${name}を、会話ごと削除しますか？`);
    expect(sheet.textContent).toContain(long);
    expect(screen.getByText("会話ごと削除しますか？")).toHaveClass("v2-confirm-nowrap");
  });

  it("削除するで DELETE を出し、マイへ移る", async () => {
    await open("さくら");
    fireEvent.click(screen.getByRole("button", { name: "削除する" }));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith({ to: "/my" }));
    expect(fetch).toHaveBeenCalledWith("/api/characters/c1", { method: "DELETE" });
  });

  it("一覧の行から消した時は行の除去に任せる", async () => {
    const onDeleted = vi.fn();
    await open("さくら", onDeleted);
    fireEvent.click(screen.getByRole("button", { name: "削除する" }));
    await waitFor(() => expect(onDeleted).toHaveBeenCalledTimes(1));
    expect(navigate).not.toHaveBeenCalled();
  });

  it("会話を数えられない時は確かめを開かず、読み込めなかったと出す", async () => {
    stubFetch([], 500);
    render(<CharacterDeleteButton characterId="c1" name="さくら" />);
    fireEvent.click(screen.getByRole("button", { name: "このキャラを解除する" }));
    expect((await screen.findByRole("alert")).textContent).toBe("会話を読み込めませんでした。");
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
});
