// #354: アカウント削除の確認の振る舞い。2段階（やめるが主）・失敗時の表示・
// 成功でトップへ戻ることを確かめる。
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AccountDeleteSection } from "./account-delete-section";

const navigateMock = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => navigateMock,
}));

describe("AccountDeleteSection", () => {
  beforeEach(() => {
    navigateMock.mockClear();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ deleted: true })));
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("入口を押すと確認が出て、やめるで閉じる", () => {
    render(<AccountDeleteSection />);
    fireEvent.click(screen.getByRole("button", { name: "アカウントを削除する" }));
    expect(screen.getByText(/キャラ・会話・記憶・設定が全部消えて/)).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "やめる" }));
    expect(screen.getByRole("button", { name: "アカウントを削除する" })).toBeDefined();
    expect(vi.mocked(fetch)).not.toHaveBeenCalled();
  });

  it("全部消すで DELETE を出し、成功するとトップへ戻る", async () => {
    render(<AccountDeleteSection />);
    fireEvent.click(screen.getByRole("button", { name: "アカウントを削除する" }));
    fireEvent.click(screen.getByRole("button", { name: "全部消す" }));
    await waitFor(() => {
      expect(vi.mocked(fetch)).toHaveBeenCalledWith("/api/account", { method: "DELETE" });
    });
    await waitFor(() => {
      expect(navigateMock).toHaveBeenCalledWith({ to: "/" });
    });
  });

  it("失敗した時はエラーを出して行き止まりにしない", async () => {
    vi.mocked(fetch).mockResolvedValue(
      Response.json({ message: "削除できませんでした。" }, { status: 500 }),
    );
    render(<AccountDeleteSection />);
    fireEvent.click(screen.getByRole("button", { name: "アカウントを削除する" }));
    fireEvent.click(screen.getByRole("button", { name: "全部消す" }));
    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("削除できませんでした。");
    });
    // 確認は開いたまま（navigate していない）
    expect(navigateMock).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "全部消す" })).toBeDefined();
  });

  it("Error でない理由で失敗しても空の表示にならない", async () => {
    vi.mocked(fetch).mockRejectedValue("plain string rejection");
    render(<AccountDeleteSection />);
    fireEvent.click(screen.getByRole("button", { name: "アカウントを削除する" }));
    fireEvent.click(screen.getByRole("button", { name: "全部消す" }));
    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toBe("削除できませんでした。");
    });
  });

  it("busy の間は二重に DELETE を出さない", async () => {
    let release: (value: Response) => void = () => undefined;
    vi.mocked(fetch).mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
    );
    render(<AccountDeleteSection />);
    fireEvent.click(screen.getByRole("button", { name: "アカウントを削除する" }));
    fireEvent.click(screen.getByRole("button", { name: "全部消す" }));
    fireEvent.click(screen.getByRole("button", { name: "消しています…" }));
    release(Response.json({ deleted: true }));
    await waitFor(() => {
      expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1);
    });
  });
});
