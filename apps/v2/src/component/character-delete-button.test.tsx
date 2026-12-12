// #354: 解除ボタンの振る舞い。2段階の確認（やめるが主）と、確定で DELETE を出すことを確かめる。
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CharacterDeleteButton } from "./character-delete-button";

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => vi.fn().mockResolvedValue(undefined),
}));

describe("CharacterDeleteButton", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ deleted: true })));
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("最初は入口の1つだけで、押すと確認に変わる", () => {
    render(<CharacterDeleteButton characterId="c1" name="さくら" />);
    const entry = screen.getByRole("button", { name: "このキャラを解除する" });
    fireEvent.click(entry);
    expect(screen.getByText(/会話・記憶・画像が全部消えて/)).toBeDefined();
    expect(screen.getByRole("button", { name: "やめる" })).toBeDefined();
    expect(screen.getByRole("button", { name: "全部消す" })).toBeDefined();
  });

  it("やめるで確認が閉じて消えない", () => {
    render(<CharacterDeleteButton characterId="c1" name="さくら" />);
    fireEvent.click(screen.getByRole("button", { name: "このキャラを解除する" }));
    fireEvent.click(screen.getByRole("button", { name: "やめる" }));
    expect(screen.getByRole("button", { name: "このキャラを解除する" })).toBeDefined();
    expect(vi.mocked(fetch)).not.toHaveBeenCalled();
  });

  it("全部消すで DELETE を出す", async () => {
    render(<CharacterDeleteButton characterId="c1" name="さくら" />);
    fireEvent.click(screen.getByRole("button", { name: "このキャラを解除する" }));
    fireEvent.click(screen.getByRole("button", { name: "全部消す" }));
    await waitFor(() => {
      expect(vi.mocked(fetch)).toHaveBeenCalledWith("/api/characters/c1", { method: "DELETE" });
    });
  });
  it("失敗した時はエラーを出して行き止まりにしない", async () => {
    vi.mocked(fetch).mockResolvedValue(
      Response.json({ message: "消せませんでした。" }, { status: 500 }),
    );
    render(<CharacterDeleteButton characterId="c1" name="さくら" />);
    fireEvent.click(screen.getByRole("button", { name: "このキャラを解除する" }));
    fireEvent.click(screen.getByRole("button", { name: "全部消す" }));
    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("消せませんでした。");
    });
    // 確認は開いたままで、やり直せる
    expect(screen.getByRole("button", { name: "全部消す" })).toBeDefined();
  });

  it("busy の間は二重に DELETE を出さない", async () => {
    let release: (value: Response) => void = () => undefined;
    vi.mocked(fetch).mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
    );
    render(<CharacterDeleteButton characterId="c1" name="さくら" />);
    fireEvent.click(screen.getByRole("button", { name: "このキャラを解除する" }));
    fireEvent.click(screen.getByRole("button", { name: "全部消す" }));
    fireEvent.click(screen.getByRole("button", { name: "消しています…" }));
    release(Response.json({ deleted: true }));
    await waitFor(() => {
      expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1);
    });
  });

  it("Error でない理由で失敗しても空の表示にならない", async () => {
    vi.mocked(fetch).mockRejectedValue("plain string rejection");
    render(<CharacterDeleteButton characterId="c1" name="さくら" />);
    fireEvent.click(screen.getByRole("button", { name: "このキャラを解除する" }));
    fireEvent.click(screen.getByRole("button", { name: "全部消す" }));
    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toBe("削除できませんでした。");
    });
  });
});
