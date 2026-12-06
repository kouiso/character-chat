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
});
