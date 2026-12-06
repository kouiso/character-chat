import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { characterDraftKey, readCharacterDraft } from "../lib/character-draft";

import { CharacterQuickDraft } from "./character-quick-draft";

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
});

const type = (value: string) =>
  fireEvent.change(screen.getByLabelText("どんな子？"), { target: { value } });

describe("CharacterQuickDraft", () => {
  it("キーワードが空の間は押せない", () => {
    render(<CharacterQuickDraft ownerUserId="u" hasDraft={false} onGenerated={vi.fn()} />);
    expect(screen.getByRole("button", { name: /おまかせでつくる/ })).toBeDisabled();
    type("   ");
    expect(screen.getByRole("button", { name: /おまかせでつくる/ })).toBeDisabled();
  });

  it("成功したら下書きとして端末へ書き、確認画面へ進む", async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ draft: generated }));
    vi.stubGlobal("fetch", fetchMock);
    const onGenerated = vi.fn();
    render(<CharacterQuickDraft ownerUserId="u" hasDraft={false} onGenerated={onGenerated} />);
    type(" 幼なじみ ");
    fireEvent.click(screen.getByRole("button", { name: /おまかせでつくる/ }));
    await waitFor(() => expect(onGenerated).toHaveBeenCalledTimes(1));
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ keywords: "幼なじみ" });
    const saved = readCharacterDraft(characterDraftKey("u"));
    expect(saved?.content).toMatchObject({ ...generated, visibility: "private", tags: [] });
    expect(saved?.expectedRevision).toBe(0);
  });

  it("失敗しても入力は残り、下書きは書かず、やり直せる", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ message: "x" }, { status: 502 }))
      .mockResolvedValueOnce(Response.json({ draft: generated }));
    vi.stubGlobal("fetch", fetchMock);
    const onGenerated = vi.fn();
    render(<CharacterQuickDraft ownerUserId="u" hasDraft={false} onGenerated={onGenerated} />);
    type("猫好き");
    fireEvent.click(screen.getByRole("button", { name: /おまかせでつくる/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent("もう一度");
    expect(screen.getByLabelText("どんな子？")).toHaveValue("猫好き");
    expect(localStorage.getItem(characterDraftKey("u"))).toBeNull();
    expect(onGenerated).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /おまかせでつくる/ }));
    await waitFor(() => expect(onGenerated).toHaveBeenCalledTimes(1));
  });

  it("通信が落ちても入力は残る", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("offline")));
    render(<CharacterQuickDraft ownerUserId="u" hasDraft={false} onGenerated={vi.fn()} />);
    type("猫好き");
    fireEvent.click(screen.getByRole("button", { name: /おまかせでつくる/ }));
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(screen.getByLabelText("どんな子？")).toHaveValue("猫好き");
  });

  it("つくりかけがある時は置き換わると伝える", () => {
    render(<CharacterQuickDraft ownerUserId="u" hasDraft onGenerated={vi.fn()} />);
    expect(screen.getByText(/置き換わります/)).toBeInTheDocument();
  });

  it("生成中に画面を離れたら、遅れて返った結果で下書きを上書きしない", async () => {
    let resolve: (response: Response) => void = () => {};
    vi.stubGlobal(
      "fetch",
      vi.fn().mockReturnValue(new Promise<Response>((done) => (resolve = done))),
    );
    const onGenerated = vi.fn();
    const view = render(
      <CharacterQuickDraft ownerUserId="u" hasDraft={false} onGenerated={onGenerated} />,
    );
    type("猫好き");
    fireEvent.click(screen.getByRole("button", { name: /おまかせでつくる/ }));
    localStorage.setItem(characterDraftKey("u"), "手入力");
    view.unmount();
    resolve(Response.json({ draft: generated }));
    await new Promise((done) => setTimeout(done, 20));
    expect(localStorage.getItem(characterDraftKey("u"))).toBe("手入力");
    expect(onGenerated).not.toHaveBeenCalled();
  });
});
