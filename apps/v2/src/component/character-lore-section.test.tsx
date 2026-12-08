import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LORE_CONTENT_MAX, LORE_KEYWORD_MAX } from "@v2/db/lore-limits";

import { LoreRequestError, type LoreEntry } from "../lib/lore";
import { CharacterLoreSection } from "./character-lore-section";

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
}));

vi.mock("../lib/lore", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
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
  it("畳んだ時は説明文だけを出し、開くまで読まない", () => {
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
        expectedUpdatedAt: 1,
      }),
    );
    expect(await screen.findByText("旧王都")).toBeInTheDocument();
    expect(screen.getByText("滅んだ都。")).toBeInTheDocument();
  });

  it("読み込み中に畳んでも開き直しで再読み込みできる", async () => {
    let resolveFirst: (value: LoreEntry[]) => void = () => {};
    mocks.list
      .mockImplementationOnce(
        () =>
          new Promise<LoreEntry[]>((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockResolvedValueOnce([entry()]);
    render(<CharacterLoreSection characterId="char-1" />);
    await openSection();
    fireEvent.click(screen.getByRole("button", { name: /^資料（キーワード）/ }));
    fireEvent.click(screen.getByRole("button", { name: /^資料（キーワード）/ }));
    resolveFirst([]);
    expect(await screen.findByText("王都")).toBeInTheDocument();
    expect(mocks.list).toHaveBeenCalledTimes(2);
  });

  it("畳んで開き直しても未保存の入力を残す", async () => {
    render(<CharacterLoreSection characterId="char-1" />);
    await openSection();
    fireEvent.click(screen.getByRole("button", { name: "資料を追加する" }));
    fireEvent.change(screen.getByLabelText("登録語"), { target: { value: "魔剣" } });
    fireEvent.change(screen.getByLabelText("本文"), { target: { value: "封印された剣。" } });
    fireEvent.click(screen.getByRole("button", { name: /^資料（キーワード）/ }));
    fireEvent.click(screen.getByRole("button", { name: /^資料（キーワード）/ }));
    expect(await screen.findByLabelText("登録語")).toHaveValue("魔剣");
    expect(screen.getByLabelText("本文")).toHaveValue("封印された剣。");
  });

  it("別場所で更新されていたら入力を残して読み直し、新版で保存できる", async () => {
    mocks.list
      .mockResolvedValueOnce([entry()])
      .mockResolvedValueOnce([entry({ keyword: "新しい王都", updatedAt: 2 })]);
    mocks.update
      .mockRejectedValueOnce(new LoreRequestError(409, "conflict"))
      .mockResolvedValueOnce(entry({ content: "古い画面の本文。", updatedAt: 3 }));
    render(<CharacterLoreSection characterId="char-1" />);
    await openSection();
    fireEvent.click(await screen.findByRole("button", { name: "王都を編集" }));
    fireEvent.change(screen.getByLabelText("本文"), { target: { value: "古い画面の本文。" } });
    fireEvent.click(screen.getByRole("button", { name: "保存する" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "別の場所で内容が変わっています。最新の内容を読み直してください。",
    );
    fireEvent.click(screen.getByRole("button", { name: "読み直す" }));
    expect(await screen.findByText("新しい王都")).toBeInTheDocument();
    expect(screen.getByLabelText("本文")).toHaveValue("古い画面の本文。");
    fireEvent.click(screen.getByRole("button", { name: "保存する" }));
    await waitFor(() =>
      expect(mocks.update).toHaveBeenLastCalledWith("char-1", "lore-1", {
        keyword: "新しい王都",
        content: "古い画面の本文。",
        expectedUpdatedAt: 2,
      }),
    );
  });

  it("元の値へ戻した編集も、読み直しでは利用者の入力として残す", async () => {
    mocks.list
      .mockResolvedValueOnce([entry()])
      .mockResolvedValueOnce([entry({ content: "別場所の最新本文。", updatedAt: 2 })]);
    mocks.update.mockRejectedValueOnce(new LoreRequestError(409, "conflict"));
    render(<CharacterLoreSection characterId="char-1" />);
    await openSection();
    fireEvent.click(await screen.findByRole("button", { name: "王都を編集" }));
    fireEvent.change(screen.getByLabelText("本文"), { target: { value: "一時的な本文。" } });
    fireEvent.change(screen.getByLabelText("本文"), {
      target: { value: "城壁に囲まれた都。" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存する" }));
    fireEvent.click(await screen.findByRole("button", { name: "読み直す" }));
    expect(await screen.findByText("別場所の最新本文。")).toBeInTheDocument();
    expect(screen.getByLabelText("本文")).toHaveValue("城壁に囲まれた都。");
  });

  it("エラー状態で畳んで開き直しても再取得せず再試行を残す", async () => {
    mocks.list.mockRejectedValueOnce(new LoreRequestError(0, null, true));
    render(<CharacterLoreSection characterId="char-1" />);
    await openSection();
    expect(await screen.findByRole("alert")).toHaveTextContent("接続できませんでした");
    fireEvent.click(screen.getByRole("button", { name: /^資料（キーワード）/ }));
    fireEvent.click(screen.getByRole("button", { name: /^資料（キーワード）/ }));
    expect(screen.getByRole("button", { name: "再試行" })).toBeInTheDocument();
    expect(mocks.list).toHaveBeenCalledTimes(1);
  });

  it("読み直しに失敗しても、もう一度読み直せる", async () => {
    mocks.list
      .mockResolvedValueOnce([entry()])
      .mockRejectedValueOnce(new LoreRequestError(0, null, true))
      .mockResolvedValueOnce([entry({ content: "最新の本文。", updatedAt: 2 })]);
    mocks.update.mockRejectedValue(new LoreRequestError(409, "conflict"));
    render(<CharacterLoreSection characterId="char-1" />);
    await openSection();
    fireEvent.click(await screen.findByRole("button", { name: "王都を編集" }));
    fireEvent.click(screen.getByRole("button", { name: "保存する" }));
    fireEvent.click(await screen.findByRole("button", { name: "読み直す" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("接続できませんでした");
    await waitFor(() => expect(screen.getByRole("button", { name: "読み直す" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "読み直す" }));
    await waitFor(() => expect(mocks.list).toHaveBeenCalledTimes(3));
    expect(await screen.findAllByText("最新の本文。")).toHaveLength(2);
    expect(screen.getByLabelText("本文")).toHaveValue("最新の本文。");
  });

  it("削除は確認してから API へ送り、一覧から外す", async () => {
    mocks.list.mockResolvedValue([entry()]);
    mocks.remove.mockResolvedValue(undefined);
    render(<CharacterLoreSection characterId="char-1" />);
    await openSection();
    fireEvent.click(await screen.findByRole("button", { name: "王都を削除" }));
    expect(mocks.remove).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "削除する" }));
    await waitFor(() => expect(mocks.remove).toHaveBeenCalledWith("char-1", "lore-1", 1));
    await waitFor(() => expect(screen.queryByText("王都")).toBeNull());
    expect(screen.getByText("まだ資料はありません。")).toBeInTheDocument();
  });

  it("開き直すと別タブの更新を読み直す", async () => {
    mocks.list
      .mockResolvedValueOnce([entry()])
      .mockResolvedValueOnce([entry({ content: "別タブの最新本文。", updatedAt: 2 })]);
    render(<CharacterLoreSection characterId="char-1" />);
    await openSection();
    expect(await screen.findByText("城壁に囲まれた都。")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^資料（キーワード）/ }));
    fireEvent.click(screen.getByRole("button", { name: /^資料（キーワード）/ }));
    expect(await screen.findByText("別タブの最新本文。")).toBeInTheDocument();
    expect(screen.queryByText("城壁に囲まれた都。")).toBeNull();
    expect(mocks.list).toHaveBeenCalledTimes(2);
  });

  it("削除確認を残して開き直すと確認を破棄し、最新版への確認へやり直させる", async () => {
    mocks.list
      .mockResolvedValueOnce([entry()])
      .mockResolvedValueOnce([entry({ content: "別タブの最新本文。", updatedAt: 2 })]);
    mocks.remove.mockResolvedValue(undefined);
    render(<CharacterLoreSection characterId="char-1" />);
    await openSection();
    fireEvent.click(await screen.findByRole("button", { name: "王都を削除" }));
    expect(screen.getByText("消しますか？")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^資料（キーワード）/ }));
    fireEvent.click(screen.getByRole("button", { name: /^資料（キーワード）/ }));
    expect(await screen.findByText("別タブの最新本文。")).toBeInTheDocument();
    expect(screen.queryByText("消しますか？")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "王都を削除" }));
    fireEvent.click(screen.getByRole("button", { name: "削除する" }));
    await waitFor(() => expect(mocks.remove).toHaveBeenCalledWith("char-1", "lore-1", 2));
  });

  it("削除の版が古ければ消さず、読み直しで最新へ戻せる", async () => {
    mocks.list
      .mockResolvedValueOnce([entry()])
      .mockResolvedValueOnce([entry({ content: "別タブの最新本文。", updatedAt: 2 })]);
    mocks.remove.mockRejectedValue(new LoreRequestError(409, "conflict"));
    render(<CharacterLoreSection characterId="char-1" />);
    await openSection();
    fireEvent.click(await screen.findByRole("button", { name: "王都を削除" }));
    fireEvent.click(screen.getByRole("button", { name: "削除する" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "別の場所で内容が変わっています。最新の内容を読み直してください。",
    );
    fireEvent.click(screen.getByRole("button", { name: "読み直す" }));
    expect(await screen.findByText("別タブの最新本文。")).toBeInTheDocument();
    expect(screen.queryByText("消しますか？")).toBeNull();
    expect(mocks.list).toHaveBeenCalledTimes(2);
  });

  it("重複エラーの後に送信した入力不正は文字数の案内を優先する", async () => {
    mocks.create.mockRejectedValueOnce(new LoreRequestError(409, "duplicate_keyword"));
    render(<CharacterLoreSection characterId="char-1" />);
    await openSection();
    fireEvent.click(screen.getByRole("button", { name: "資料を追加する" }));
    fireEvent.change(screen.getByLabelText("登録語"), { target: { value: "魔剣" } });
    fireEvent.change(screen.getByLabelText("本文"), { target: { value: "封印された剣。" } });
    fireEvent.click(screen.getByRole("button", { name: "追加する" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("同じ登録語の資料があります");
    fireEvent.change(screen.getByLabelText("登録語"), {
      target: { value: "あ".repeat(LORE_KEYWORD_MAX + 1) },
    });
    fireEvent.click(screen.getByRole("button", { name: "追加する" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      `登録語は${LORE_KEYWORD_MAX}文字以内で入力してください。`,
    );
    expect(mocks.create).toHaveBeenCalledTimes(1);
  });

  it("読み込み後に畳むと件数を出す", async () => {
    mocks.list.mockResolvedValue([entry()]);
    render(<CharacterLoreSection characterId="char-1" />);
    await openSection();
    await screen.findByText("王都");
    fireEvent.click(screen.getByRole("button", { name: /^資料（キーワード）/ }));
    expect(screen.getByRole("button", { name: /^資料（キーワード）/ })).toHaveTextContent("1件");
  });

  it("読み込み失敗では件数を0件と出さない", async () => {
    mocks.list.mockRejectedValueOnce(new LoreRequestError(0, null, true));
    render(<CharacterLoreSection characterId="char-1" />);
    await openSection();
    expect(await screen.findByRole("alert")).toHaveTextContent("接続できませんでした");
    fireEvent.click(screen.getByRole("button", { name: /^資料（キーワード）/ }));
    expect(screen.getByRole("button", { name: /^資料（キーワード）/ })).toHaveTextContent(
      "読み込めませんでした",
    );
  });

  it("読み込み失敗から再試行で読み直す", async () => {
    mocks.list
      .mockRejectedValueOnce(new LoreRequestError(0, null, true))
      .mockResolvedValueOnce([entry()]);
    render(<CharacterLoreSection characterId="char-1" />);
    await openSection();
    fireEvent.click(await screen.findByRole("button", { name: "再試行" }));
    expect(await screen.findByText("王都")).toBeInTheDocument();
    expect(mocks.list).toHaveBeenCalledTimes(2);
  });

  it("保存に失敗しても入力を残し、offlineを分かる文言で出す", async () => {
    mocks.create.mockRejectedValue(new LoreRequestError(0, null, true));
    render(<CharacterLoreSection characterId="char-1" />);
    await openSection();
    fireEvent.click(screen.getByRole("button", { name: "資料を追加する" }));
    fireEvent.change(screen.getByLabelText("登録語"), { target: { value: "魔剣" } });
    fireEvent.change(screen.getByLabelText("本文"), { target: { value: "封印された剣。" } });
    fireEvent.click(screen.getByRole("button", { name: "追加する" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("接続できませんでした");
    expect(screen.getByLabelText("登録語")).toHaveValue("魔剣");
    expect(screen.getByLabelText("本文")).toHaveValue("封印された剣。");
  });

  it("not_foundでは読み直す操作を出し、一覧を最新へ戻せる", async () => {
    mocks.list.mockResolvedValueOnce([entry()]).mockResolvedValueOnce([]);
    mocks.update.mockRejectedValue(new LoreRequestError(404, "not_found"));
    render(<CharacterLoreSection characterId="char-1" />);
    await openSection();
    fireEvent.click(await screen.findByRole("button", { name: "王都を編集" }));
    fireEvent.click(screen.getByRole("button", { name: "保存する" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("最新の内容を読み直してください");
    fireEvent.click(screen.getByRole("button", { name: "読み直す" }));
    expect(await screen.findByText("まだ資料はありません。")).toBeInTheDocument();
    expect(mocks.list).toHaveBeenCalledTimes(2);
    expect(screen.queryByLabelText("登録語")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("削除がnot_foundなら読み直す操作を出し、一覧を再取得する", async () => {
    mocks.list.mockResolvedValueOnce([entry()]).mockResolvedValueOnce([]);
    mocks.remove.mockRejectedValue(new LoreRequestError(404, "not_found"));
    render(<CharacterLoreSection characterId="char-1" />);
    await openSection();
    fireEvent.click(await screen.findByRole("button", { name: "王都を削除" }));
    fireEvent.click(screen.getByRole("button", { name: "削除する" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("最新の内容を読み直してください");
    fireEvent.click(screen.getByRole("button", { name: "読み直す" }));
    expect(await screen.findByText("まだ資料はありません。")).toBeInTheDocument();
    expect(mocks.list).toHaveBeenCalledTimes(2);
    expect(screen.queryByText("消しますか？")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("削除に失敗すると資料を残して失敗を出す", async () => {
    mocks.list.mockResolvedValue([entry()]);
    mocks.remove.mockRejectedValue(new LoreRequestError(500, null));
    render(<CharacterLoreSection characterId="char-1" />);
    await openSection();
    fireEvent.click(await screen.findByRole("button", { name: "王都を削除" }));
    fireEvent.click(screen.getByRole("button", { name: "削除する" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("資料を消せませんでした");
    expect(screen.getByText("王都")).toBeInTheDocument();
    expect(screen.getByText("消しますか？")).toBeInTheDocument();
  });

  it("削除確認をやめると API を呼ばず閉じる", async () => {
    mocks.list.mockResolvedValue([entry()]);
    render(<CharacterLoreSection characterId="char-1" />);
    await openSection();
    fireEvent.click(await screen.findByRole("button", { name: "王都を削除" }));
    fireEvent.click(screen.getByRole("button", { name: "キャンセル" }));
    expect(mocks.remove).not.toHaveBeenCalled();
    expect(screen.queryByText("消しますか？")).toBeNull();
    expect(screen.getByText("王都")).toBeInTheDocument();
  });

  it("前後の空白を除いて API へ送る", async () => {
    const created = entry({ id: "lore-new", keyword: "魔剣", content: "封印された剣。" });
    mocks.create.mockResolvedValue(created);
    render(<CharacterLoreSection characterId="char-1" />);
    await openSection();
    fireEvent.click(screen.getByRole("button", { name: "資料を追加する" }));
    fireEvent.change(screen.getByLabelText("登録語"), { target: { value: "  魔剣  " } });
    fireEvent.change(screen.getByLabelText("本文"), { target: { value: "  封印された剣。  " } });
    fireEvent.click(screen.getByRole("button", { name: "追加する" }));
    await waitFor(() =>
      expect(mocks.create).toHaveBeenCalledWith("char-1", {
        keyword: "魔剣",
        content: "封印された剣。",
      }),
    );
  });

  it("空白だけ・上限ちょうど・上限超えを区別する", async () => {
    const created = entry({ id: "lore-new" });
    mocks.create.mockResolvedValue(created);
    render(<CharacterLoreSection characterId="char-1" />);
    await openSection();
    fireEvent.click(screen.getByRole("button", { name: "資料を追加する" }));
    fireEvent.change(screen.getByLabelText("登録語"), { target: { value: "   " } });
    fireEvent.change(screen.getByLabelText("本文"), { target: { value: "   " } });
    fireEvent.click(screen.getByRole("button", { name: "追加する" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("登録語と本文を入力してください。");

    fireEvent.change(screen.getByLabelText("登録語"), {
      target: { value: "あ".repeat(LORE_KEYWORD_MAX) },
    });
    fireEvent.change(screen.getByLabelText("本文"), {
      target: { value: "い".repeat(LORE_CONTENT_MAX) },
    });
    fireEvent.click(screen.getByRole("button", { name: "追加する" }));
    await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole("button", { name: "資料を追加する" }));
    fireEvent.change(screen.getByLabelText("登録語"), {
      target: { value: "あ".repeat(LORE_KEYWORD_MAX + 1) },
    });
    expect(screen.getByLabelText("登録語")).not.toHaveAttribute("maxlength");
    fireEvent.change(screen.getByLabelText("本文"), { target: { value: "本文" } });
    fireEvent.click(screen.getByRole("button", { name: "追加する" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      `登録語は${LORE_KEYWORD_MAX}文字以内で入力してください。`,
    );
    expect(mocks.create).toHaveBeenCalledTimes(1);

    fireEvent.change(screen.getByLabelText("登録語"), { target: { value: "登録語" } });
    fireEvent.change(screen.getByLabelText("本文"), {
      target: { value: "い".repeat(LORE_CONTENT_MAX + 1) },
    });
    expect(screen.getByLabelText("本文")).not.toHaveAttribute("maxlength");
    fireEvent.click(screen.getByRole("button", { name: "追加する" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      `本文は${LORE_CONTENT_MAX}文字以内で入力してください。`,
    );
    expect(mocks.create).toHaveBeenCalledTimes(1);
  });
});
