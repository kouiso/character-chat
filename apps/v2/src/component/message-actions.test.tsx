// RIT-212: 返事の外へ出す文（コピー・ほかのアプリに送る）に声の調子のしるしを残さない。
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MessageActions } from "./message-actions";

const TEXT = "<tone>whisper</tone><dialogue>あ</dialogue>";

const renderActions = () =>
  render(
    <MessageActions messageId="m1" role="assistant" text={TEXT} marks={[]} onToggle={() => {}} />,
  );

describe("MessageActions の外へ出す文（RIT-212）", () => {
  const writeText = vi.fn<(text: string) => Promise<void>>(async () => {});
  const share = vi.fn<(data: ShareData) => Promise<void>>(async () => {});

  beforeEach(() => {
    writeText.mockClear();
    share.mockClear();
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  });

  afterEach(() => {
    cleanup();
    Reflect.deleteProperty(navigator, "share");
  });

  it("コピーする文に tone・whisper の文字が無い", async () => {
    renderActions();
    fireEvent.click(screen.getByLabelText(/の操作/));
    fireEvent.click(screen.getByRole("button", { name: "コピー" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const copied = writeText.mock.calls[0]?.[0] ?? "";
    expect(copied).toContain("あ");
    expect(copied).not.toContain("tone");
    expect(copied).not.toContain("whisper");
  });

  it("ほかのアプリに送る文に tone・whisper の文字が無い", async () => {
    Object.defineProperty(navigator, "share", { value: share, configurable: true });
    renderActions();
    fireEvent.click(screen.getByLabelText(/の操作/));
    fireEvent.click(screen.getByRole("button", { name: "ほかのアプリに送る" }));
    await waitFor(() => expect(share).toHaveBeenCalledTimes(1));
    const shared = share.mock.calls[0]?.[0]?.text ?? "";
    expect(shared).toContain("あ");
    expect(shared).not.toContain("tone");
    expect(shared).not.toContain("whisper");
  });

  it("共有が使えない端末で写した文にも残らん", async () => {
    renderActions();
    fireEvent.click(screen.getByLabelText(/の操作/));
    fireEvent.click(screen.getByRole("button", { name: "ほかのアプリに送る" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(writeText.mock.calls[0]?.[0]).not.toContain("whisper");
  });
});
