import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ConfirmSheet } from "./confirm-sheet";

describe("ConfirmSheet の close", () => {
  afterEach(cleanup);

  it("開き直された後に届く close では閉じない", () => {
    const onDismiss = vi.fn();
    render(
      <ConfirmSheet title="確かめ" actions={null} onDismiss={onDismiss}>
        本文
      </ConfirmSheet>,
    );
    fireEvent(screen.getByRole("alertdialog"), new Event("close"));
    expect(onDismiss).not.toHaveBeenCalled();
  });
});
