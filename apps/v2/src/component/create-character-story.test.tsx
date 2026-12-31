import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { characterDraftKey, readCharacterDraft } from "../lib/character-draft";

import { CreateCharacterStory } from "./create-character-story";

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => vi.fn(),
}));

const generated = {
  name: "ミナト",
  bio: "紹介",
  personality: "人格",
  speechStyle: "口調",
  greeting: "ひとこと",
};

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("CreateCharacterStory（物語からつくる）", () => {
  it("貼り付けの欄と数えが出る", () => {
    render(<CreateCharacterStory ownerUserId="u" />);
    expect(screen.getByLabelText("物語や設定を貼り付け")).toBeTruthy();
    expect(screen.getByText("0 / 1,000")).toBeTruthy();
    expect(screen.getByRole("button", { name: /つくる/ })).toBeTruthy();
  });

  it("長すぎる時は上限と今の数の文を 2 行で出し、つくるを押せない", () => {
    render(<CreateCharacterStory ownerUserId="u" />);
    fireEvent.change(screen.getByLabelText("物語や設定を貼り付け"), {
      target: { value: "あ".repeat(1001) },
    });
    const text = screen.getByText(/物語や設定は 1,000 文字までです/);
    expect(text.querySelector("br")).not.toBeNull();
    expect(text.textContent).toBe("物語や設定は 1,000 文字までです。いま 1,001 文字です。");
    expect(screen.getByRole("button", { name: /つくる/ })).toBeDisabled();
    expect(screen.getByRole("img").parentElement).toHaveClass("stacked");
  });

  it("空のまま「つくる」を押すと案内が出て、送らない", () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    render(<CreateCharacterStory ownerUserId="u" />);
    fireEvent.click(screen.getByRole("button", { name: /つくる/ }));
    expect(screen.getByText("物語か設定を貼ってください。")).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("読み取りのあとは登場する子と始まり方の確認が出て、「つくる」で下書きが残る", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        Response.json({ draft: { ...generated, prologue: "閉店まぎわのカフェで" } }),
      );
    vi.stubGlobal("fetch", fetchMock);
    render(<CreateCharacterStory ownerUserId="u" />);
    fireEvent.change(screen.getByLabelText("物語や設定を貼り付け"), {
      target: { value: "雪の降る町の物語" },
    });
    fireEvent.click(screen.getByRole("button", { name: /つくる/ }));
    await waitFor(() => {
      expect(screen.getByText("読み取りました")).toBeTruthy();
    });
    expect(screen.getByText("登場する子")).toBeTruthy();
    expect(screen.getByText("ミナト")).toBeTruthy();
    expect(screen.getByText("始まり方")).toBeTruthy();
    expect(screen.getByText("閉店まぎわのカフェで")).toBeTruthy();
    const payload = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(payload.story).toBe("雪の降る町の物語");
    fireEvent.click(screen.getByRole("button", { name: /つくる/ }));
    await waitFor(() => {
      expect(readCharacterDraft(characterDraftKey("u"))?.content.name).toBe("ミナト");
    });
    expect(readCharacterDraft(characterDraftKey("u"))?.content.prologue).toBe(
      "閉店まぎわのカフェで",
    );
  });

  it("読み取りに失敗したら案内が出て、物語は残る", async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ message: "x" }, { status: 502 }));
    vi.stubGlobal("fetch", fetchMock);
    render(<CreateCharacterStory ownerUserId="u" />);
    fireEvent.change(screen.getByLabelText("物語や設定を貼り付け"), {
      target: { value: "雪の降る町の物語" },
    });
    fireEvent.click(screen.getByRole("button", { name: /つくる/ }));
    await waitFor(() => {
      expect(
        screen.getByText("物語を読み取れませんでした。入れた内容は残っています。"),
      ).toBeTruthy();
    });
    expect((screen.getByLabelText("物語や設定を貼り付け") as HTMLTextAreaElement).value).toBe(
      "雪の降る町の物語",
    );
  });

  it("書きかけの物語は端末に残り、開き直すと戻る", () => {
    const { unmount } = render(<CreateCharacterStory ownerUserId="u" />);
    fireEvent.change(screen.getByLabelText("物語や設定を貼り付け"), {
      target: { value: "書きかけ" },
    });
    unmount();
    render(<CreateCharacterStory ownerUserId="u" />);
    expect((screen.getByLabelText("物語や設定を貼り付け") as HTMLTextAreaElement).value).toBe(
      "書きかけ",
    );
  });
});
