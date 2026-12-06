import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LoreRequestError, type LoreEntry } from "../lib/lore";
import { CharacterLoreSection } from "./character-lore-section";

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
}));

vi.mock("../lib/lore", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/lore")>();
  return {
    ...actual,
    listLoreEntries: mocks.list,
    createLoreEntry: mocks.create,
    updateLoreEntry: mocks.update,
    deleteLoreEntry: mocks.remove,
  };
});

const entry = (overrides: Partial<LoreEntry> = {}): LoreEntry => ({
  id: "lore-1",
  keyword: "王都",
  content: "城壁に囲まれた都。",
  createdAt: 1,
  updatedAt: 1,
  ...overrides,
});

const openSection = async () => {
  fireEvent.click(screen.getByRole("button", { name: /^資料（キーワード）/ }));
  await waitFor(() => expect(mocks.list).toHaveBeenCalled());
};

beforeEach(() => {
  mocks.list.mockResolvedValue([]);
  mocks.create.mockReset();
  mocks.update.mockReset();
  mocks.remove.mockReset();
  mocks.list.mockClear();
});

afterEach(cleanup);

describe("CharacterLoreSection", () => {
  it("畳んだ時は件数だけを出し、開くまで読まない", () => {
    render(<CharacterLoreSection characterId="char-1" />);
    const toggle = screen.getByRole("button", { name: /^資料（キーワード）/ });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(toggle).toHaveTextContent("登録語で返答に使う資料");
    expect(mocks.list).not.toHaveBeenCalled();
  });

  it("開くと資料一覧を読み、語と本文を出す", async () => {
    mocks.list.mockResolvedValue([entry()]);
    render(<CharacterLoreSection characterId="char-1" />);
    await openSection();
    expect(await screen.findByText("王都")).toBeInTheDocument();
    expect(screen.getByText("城壁に囲まれた都。")).toBeInTheDocument();
    expect(mocks.list).toHaveBeenCalledWith("char-1", expect.any(AbortSignal));
  });

  it("追加すると API へ送り、一覧へ足す", async () => {
    const created = entry({ id: "lore-new", keyword: "魔剣", content: "封印された剣。" });
    mocks.create.mockResolvedValue(created);
    render(<CharacterLoreSection characterId="char-1" />);
    await openSection();
    fireEvent.click(screen.getByRole("button", { name: "資料を追加する" }));
    fireEvent.change(screen.getByLabelText("登録語"), { target: { value: "魔剣" } });
    fireEvent.change(screen.getByLabelText("本文"), { target: { value: "封印された剣。" } });
    fireEvent.click(screen.getByRole("button", { name: "追加する" }));
    await waitFor(() =>
      expect(mocks.create).toHaveBeenCalledWith("char-1", {
        keyword: "魔剣",
        content: "封印された剣。",
      }),
    );
    expect(await screen.findByText("魔剣")).toBeInTheDocument();
    expect(screen.queryByLabelText("登録語")).toBeNull();
  });

  it("空のまま送信すると分かる文言を出し、APIは呼ばない", async () => {
    render(<CharacterLoreSection characterId="char-1" />);
    await openSection();
    fireEvent.click(screen.getByRole("button", { name: "資料を追加する" }));
    fireEvent.click(screen.getByRole("button", { name: "追加する" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("登録語と本文を入力してください。");
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("重複・上限・入力不正を画面で分かる文言にする", async () => {
    mocks.create
      .mockRejectedValueOnce(new LoreRequestError(409, "duplicate_keyword"))
      .mockRejectedValueOnce(new LoreRequestError(409, "limit_reached"))
      .mockRejectedValueOnce(new LoreRequestError(422, "invalid"));
    render(<CharacterLoreSection characterId="char-1" />);
    await openSection();
    fireEvent.click(screen.getByRole("button", { name: "資料を追加する" }));
    fireEvent.change(screen.getByLabelText("登録語"), { target: { value: "魔剣" } });
    fireEvent.change(screen.getByLabelText("本文"), { target: { value: "封印された剣。" } });

    fireEvent.click(screen.getByRole("button", { name: "追加する" }));
    expect(await screen.findByText(/同じ登録語の資料があります/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "追加する" }));
    expect(await screen.findByText(/資料は100件までです/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "追加する" }));
    expect(await screen.findByText(/登録語は1〜40文字/)).toBeInTheDocument();
  });

  it("編集すると API へ送り、一覧の内容を入れ替える", async () => {
    const original = entry();
    const saved = entry({ keyword: "旧王都", content: "滅んだ都。", updatedAt: 2 });
    mocks.list.mockResolvedValue([original]);
    mocks.update.mockResolvedValue(saved);
    render(<CharacterLoreSection characterId="char-1" />);
    await openSection();
    fireEvent.click(await screen.findByRole("button", { name: "王都を編集" }));
    expect(screen.getByLabelText("登録語")).toHaveValue("王都");
    fireEvent.change(screen.getByLabelText("登録語"), { target: { value: "旧王都" } });
    fireEvent.change(screen.getByLabelText("本文"), { target: { value: "滅んだ都。" } });
    fireEvent.click(screen.getByRole("button", { name: "保存する" }));
    await waitFor(() =>
      expect(mocks.update).toHaveBeenCalledWith("char-1", "lore-1", {
        keyword: "旧王都",
        content: "滅んだ都。",
      }),
    );
    expect(await screen.findByText("旧王都")).toBeInTheDocument();
    expect(screen.getByText("滅んだ都。")).toBeInTheDocument();
  });

  it("削除は確認してから API へ送り、一覧から外す", async () => {
    mocks.list.mockResolvedValue([entry()]);
    mocks.remove.mockResolvedValue(undefined);
    render(<CharacterLoreSection characterId="char-1" />);
    await openSection();
    fireEvent.click(await screen.findByRole("button", { name: "王都を削除" }));
    expect(mocks.remove).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "削除する" }));
    await waitFor(() => expect(mocks.remove).toHaveBeenCalledWith("char-1", "lore-1"));
    await waitFor(() => expect(screen.queryByText("王都")).toBeNull());
    expect(screen.getByText("まだ資料はありません。")).toBeInTheDocument();
  });
});
