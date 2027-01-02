// #309: 削除の確かめの共通シート。板 DeleteConfirm の状態を部品の形で固定する。
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { UnsavedConfirmSheet } from "./confirm-sheet";
import { DeleteConfirmSheet, type DeleteFailure } from "./delete-confirm-sheet";

const renderSheet = (onConfirm: () => Promise<DeleteFailure | void>) => {
  const onDone = vi.fn();
  const onClose = vi.fn();
  render(
    <DeleteConfirmSheet
      title="このグループを削除しますか？"
      body={["「宅飲みの夜」が消えます。", "元に戻せません。"]}
      failure={{ message: "グループを削除できませんでした。", note: "グループは残っています。" }}
      onConfirm={onConfirm}
      onDone={onDone}
      onClose={onClose}
    />,
  );
  return { onDone, onClose };
};

const pending = () => {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve: () => resolve() };
};

describe("DeleteConfirmSheet", () => {
  afterEach(cleanup);

  it("グループ: 題・文・ボタンを出し、やめるでは消さない", () => {
    const onConfirm = vi.fn();
    const { onClose } = renderSheet(onConfirm);
    const dialog = screen.getByRole("alertdialog", { name: "このグループを削除しますか？" });
    expect(dialog.textContent).toContain("「宅飲みの夜」が消えます。元に戻せません。");
    expect(screen.getByRole("button", { name: "削除する" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "やめる" })).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "やめる" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("Esc と暗幕でも閉じる", () => {
    const { onClose } = renderSheet(vi.fn());
    const dialog = screen.getByRole("alertdialog");
    fireEvent(dialog, new Event("cancel", { bubbles: false, cancelable: true }));
    fireEvent.click(dialog);
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("開き直した後に届く close の通知では閉じない", () => {
    const { onClose } = renderSheet(vi.fn());
    const dialog = screen.getByRole("alertdialog");
    fireEvent(dialog, new Event("close"));
    expect(onClose).not.toHaveBeenCalled();
    dialog.removeAttribute("open");
    fireEvent(dialog, new Event("close"));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("消している間: 両方押せず、二重に消さず、Esc と暗幕でも閉じない", async () => {
    const gate = pending();
    const onConfirm = vi.fn(() => gate.promise);
    const { onClose, onDone } = renderSheet(onConfirm);
    const confirm = screen.getByRole("button", { name: "削除する" });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(screen.getByRole("button", { name: "削除しています" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "やめる" })).toBeDisabled();
    const dialog = screen.getByRole("alertdialog");
    const cancel = new Event("cancel", { bubbles: false, cancelable: true });
    fireEvent(dialog, cancel);
    fireEvent.click(dialog);
    expect(cancel.defaultPrevented).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
    expect(onConfirm).toHaveBeenCalledTimes(1);
    await act(async () => gate.resolve());
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it("消せなかった時: 2 行の失敗を出し、もう一度でやり直せる", async () => {
    const onConfirm = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error("server text"))
      .mockResolvedValueOnce(undefined);
    const { onDone } = renderSheet(onConfirm);
    fireEvent.click(screen.getByRole("button", { name: "削除する" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("グループを削除できませんでした。");
    expect(alert.textContent).toContain("グループは残っています。");
    expect(screen.queryByText("server text")).toBeNull();
    expect(screen.getByRole("button", { name: "やめる" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "もう一度" }));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
  });

  it("まとめて消して、一部が残った時: 文を残った件数に差し替える", async () => {
    renderSheet(async () => ({
      body: ["残っている会話 1 件が消えます。", "元に戻せません。"],
      message: "会話 1 件を削除できませんでした。",
      note: "その会話は残っています。",
    }));
    fireEvent.click(screen.getByRole("button", { name: "削除する" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("会話 1 件を削除できませんでした。");
    expect(screen.getByRole("alertdialog").textContent).toContain(
      "残っている会話 1 件が消えます。",
    );
    expect(screen.queryByText("「宅飲みの夜」が消えます。")).toBeNull();
    expect(screen.getByRole("button", { name: "もう一度" })).toBeInTheDocument();
  });
});

describe("UnsavedConfirmSheet", () => {
  afterEach(cleanup);

  it("保存せずに閉じますか: 編集に戻る と 保存せずに閉じる を分ける", () => {
    const onKeep = vi.fn();
    const onDiscard = vi.fn();
    render(<UnsavedConfirmSheet onKeep={onKeep} onDiscard={onDiscard} />);
    const dialog = screen.getByRole("alertdialog", { name: "保存せずに閉じますか？" });
    expect(dialog.textContent).toContain("保存していない変更が消えます。");
    fireEvent.click(screen.getByRole("button", { name: "編集に戻る" }));
    fireEvent.click(screen.getByRole("button", { name: "保存せずに閉じる" }));
    expect(onKeep).toHaveBeenCalledTimes(1);
    expect(onDiscard).toHaveBeenCalledTimes(1);
  });
});
