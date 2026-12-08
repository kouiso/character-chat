import { useState } from "react";

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { OptionSheet } from "./option-sheet";

afterEach(() => cleanup());

describe("OptionSheet", () => {
  const renderSheet = (onClose = vi.fn()) => {
    const onPick = vi.fn();
    render(
      <OptionSheet
        title="並び順"
        closeLabel="閉じる"
        value="new"
        options={[
          { value: "new", label: "新着順" },
          { value: "popular", label: "人気順" },
        ]}
        onPick={onPick}
        onClose={onClose}
      />,
    );
    return { onClose, onPick };
  };

  it("開いた時は選択中の項へフォーカスし、Escapeで閉じる", () => {
    const { onClose } = renderSheet();
    expect(screen.getByRole("button", { name: "新着順" })).toHaveFocus();
    fireEvent.keyDown(screen.getByRole("dialog", { name: "並び順" }), { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("scrimを押すと閉じ、シート内では閉じない", () => {
    const { onClose } = renderSheet();
    fireEvent.click(screen.getByRole("dialog", { name: "並び順" }));
    expect(onClose).not.toHaveBeenCalled();
    const dialog = screen.getByRole("dialog", { name: "並び順" });
    fireEvent.click(dialog.parentElement ?? dialog);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
  it("閉じた時は開いたボタンへフォーカスを戻す", () => {
    const Harness = () => {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            並び順を開く
          </button>
          {open && (
            <OptionSheet
              title="並び順"
              closeLabel="閉じる"
              value="new"
              options={[{ value: "new", label: "新着順" }]}
              onPick={() => undefined}
              onClose={() => setOpen(false)}
            />
          )}
        </>
      );
    };
    render(<Harness />);
    const opener = screen.getByRole("button", { name: "並び順を開く" });
    opener.focus();
    fireEvent.click(opener);
    expect(screen.getByRole("button", { name: "新着順" })).toHaveFocus();
    fireEvent.keyDown(screen.getByRole("dialog", { name: "並び順" }), { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "並び順" })).not.toBeInTheDocument();
    expect(opener).toHaveFocus();
  });

  it("最後の選択肢でTabを押すと最初の操作へフォーカスを戻す", () => {
    renderSheet();
    const close = screen.getByRole("button", { name: "閉じる" });
    const last = screen.getByRole("button", { name: "人気順" });
    last.focus();
    const event = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
    last.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(close).toHaveFocus();
  });

  it("最初の操作でShift+Tabを押すと最後の選択肢へフォーカスを戻す", () => {
    renderSheet();
    const close = screen.getByRole("button", { name: "閉じる" });
    close.focus();
    const event = new KeyboardEvent("keydown", {
      key: "Tab",
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    close.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(screen.getByRole("button", { name: "人気順" })).toHaveFocus();
  });

  it("中間の選択肢ではTabの標準移動を妨げない", () => {
    renderSheet();
    const middle = screen.getByRole("button", { name: "新着順" });
    middle.focus();
    const event = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
    middle.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  });

  it("dialog自体でShift+Tabを押しても標準移動を妨げない", () => {
    renderSheet();
    const dialog = screen.getByRole("dialog", { name: "並び順" });
    dialog.focus();
    const event = new KeyboardEvent("keydown", {
      key: "Tab",
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    dialog.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  });
});
