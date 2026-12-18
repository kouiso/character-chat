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

  it("空のまま「つくる」を押すと案内が出て、送らない", () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    render(<CreateCharacterStory ownerUserId="u" />);
    fireEvent.click(screen.getByRole("button", { name: /つくる/ }));
    expect(
      screen.getByText("物語が空です。貼り付けてから「つくる」を押してください。"),
    ).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("物語は生成の要求へ story として乗り、下書きが端末に残る", async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ draft: generated }));
    vi.stubGlobal("fetch", fetchMock);
    render(<CreateCharacterStory ownerUserId="u" />);
    fireEvent.change(screen.getByLabelText("物語や設定を貼り付け"), {
      target: { value: "雪の降る町の物語" },
    });
    fireEvent.click(screen.getByRole("button", { name: /つくる/ }));
    await waitFor(() => {
      expect(readCharacterDraft(characterDraftKey("u"))?.content.name).toBe("ミナト");
    });
    const payload = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(payload.story).toBe("雪の降る町の物語");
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
