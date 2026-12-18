import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { characterDraftKey, readCharacterDraft } from "../lib/character-draft";

import { CreateCharacterInterview } from "./create-character-interview";

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => vi.fn(),
}));

const questionBody = {
  question: "どんな態度で接してくる子ですか？",
  choices: ["甘々", "ツンデレ", "そっけない", "強気", "受け身"],
  index: 2,
  total: 2,
};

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

const storeKey = (owner: string) => `v2-create-interview:${encodeURIComponent(owner)}`;

describe("CreateCharacterInterview（話しながら決める）", () => {
  it("1 つめの質問は「どんな子に会いたいですか？」で案内と数えが出る", () => {
    render(<CreateCharacterInterview ownerUserId="u" />);
    expect(screen.getByText("どんな子に会いたいですか？")).toBeTruthy();
    expect(screen.getByText("雰囲気だけでも大丈夫です。")).toBeTruthy();
    expect(screen.getByText("0 / 500")).toBeTruthy();
    expect(screen.getByText("1 / 2")).toBeTruthy();
    expect(screen.getByText("ここまででつくる")).toBeTruthy();
  });

  it("つぎへで質問を取り、2 つめは例つきで「質問はこれで最後です」と出る", async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json(questionBody));
    vi.stubGlobal("fetch", fetchMock);
    render(<CreateCharacterInterview ownerUserId="u" />);
    fireEvent.click(screen.getByRole("button", { name: /つぎへ/ }));
    await waitFor(() => {
      expect(screen.getByText("質問はこれで最後です")).toBeTruthy();
    });
    expect(screen.getByText("2 / 2")).toBeTruthy();
    expect(screen.getByText("どんな態度で接してくる子ですか？")).toBeTruthy();
    for (const chip of ["甘々", "ツンデレ", "そっけない", "強気", "受け身"]) {
      expect(screen.getByRole("button", { name: chip })).toBeTruthy();
    }
  });

  it("質問の取得に失敗したら案内ともう一度が出て、答えは残る", async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ message: "x" }, { status: 502 }));
    vi.stubGlobal("fetch", fetchMock);
    render(<CreateCharacterInterview ownerUserId="u" />);
    fireEvent.change(screen.getByLabelText("どんな子に会いたいですか？"), {
      target: { value: "明るい子" },
    });
    fireEvent.click(screen.getByRole("button", { name: /つぎへ/ }));
    await waitFor(() => {
      expect(
        screen.getByText("次の質問を用意できませんでした。入れた内容は残っています。"),
      ).toBeTruthy();
    });
    // 答えは吹き出しに残る。もう一度で質問の取り直しへ進む。
    expect(screen.getByText("明るい子")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "もう一度" }));
    await waitFor(() => {
      expect(screen.getByText("質問を用意しています")).toBeTruthy();
    });
  });

  it("答えると下書きを作り、答えは生成の要求へ乗る", async () => {
    const fetchMock = vi.fn().mockImplementation((url: string) => {
      if (url.includes("interview")) return Promise.resolve(Response.json(questionBody));
      return Promise.resolve(Response.json({ draft: generated }));
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<CreateCharacterInterview ownerUserId="u" />);
    fireEvent.click(screen.getByRole("button", { name: /つぎへ/ }));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "ツンデレ" })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("button", { name: "ツンデレ" }));
    await waitFor(() => {
      expect(readCharacterDraft(characterDraftKey("u"))?.content.name).toBe("ミナト");
    });
    const draftCall = fetchMock.mock.calls.find((call) => String(call[0]).includes("draft"));
    const payload = JSON.parse(String(draftCall?.[1]?.body));
    expect(payload.interview).toEqual([
      { question: "どんな態度で接してくる子ですか？", answer: "ツンデレ" },
    ]);
  });

  it("途中の答えは端末に残り、開き直すと続きから出る", async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json(questionBody));
    vi.stubGlobal("fetch", fetchMock);
    const { unmount } = render(<CreateCharacterInterview ownerUserId="u" />);
    fireEvent.change(screen.getByLabelText("どんな子に会いたいですか？"), {
      target: { value: "明るい子" },
    });
    fireEvent.click(screen.getByRole("button", { name: /つぎへ/ }));
    await waitFor(() => {
      expect(screen.getByText("質問はこれで最後です")).toBeTruthy();
    });
    unmount();
    expect(localStorage.getItem(storeKey("u"))).toBeTruthy();
    render(<CreateCharacterInterview ownerUserId="u" />);
    expect(screen.getByText("質問はこれで最後です")).toBeTruthy();
  });

  it("「ここまででつくる」は 1 つめの答えだけで下書きを作る", async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ draft: generated }));
    vi.stubGlobal("fetch", fetchMock);
    render(<CreateCharacterInterview ownerUserId="u" />);
    fireEvent.change(screen.getByLabelText("どんな子に会いたいですか？"), {
      target: { value: "明るい子" },
    });
    fireEvent.click(screen.getByRole("button", { name: "ここまででつくる" }));
    await waitFor(() => {
      expect(readCharacterDraft(characterDraftKey("u"))?.content.name).toBe("ミナト");
    });
    const payload = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(payload.interview).toEqual([
      { question: "どんな子に会いたいですか？", answer: "明るい子" },
    ]);
  });
});
