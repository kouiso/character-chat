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
  vi.restoreAllMocks();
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
    const late = Response.json({ draft: generated });
    const bodyRead = new Promise<void>((done) => {
      const original = late.json.bind(late);
      late.json = async () => {
        const value = await original();
        done();
        return value;
      };
    });
    const onGenerated = vi.fn();
    const view = render(
      <CharacterQuickDraft ownerUserId="u" hasDraft={false} onGenerated={onGenerated} />,
    );
    type("猫好き");
    fireEvent.click(screen.getByRole("button", { name: /おまかせでつくる/ }));
    localStorage.setItem(characterDraftKey("u"), "手入力");
    view.unmount();
    resolve(late);
    await bodyRead;
    // 本文を読んだあとの続き（中断の確認）が走り切るまで、マイクロタスクを流す。
    for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
    expect(localStorage.getItem(characterDraftKey("u"))).toBe("手入力");
    expect(onGenerated).not.toHaveBeenCalled();
  });

  it("端末へ書けない時は理由を見せ、入力を残して移動しない", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ draft: generated })));
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("quota", "QuotaExceededError");
    });
    const onGenerated = vi.fn();
    render(<CharacterQuickDraft ownerUserId="u" hasDraft={false} onGenerated={onGenerated} />);
    type("猫好き");
    fireEvent.click(screen.getByRole("button", { name: /おまかせでつくる/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent("端末へ残せません");
    expect(screen.getByLabelText("どんな子？")).toHaveValue("猫好き");
    expect(onGenerated).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /おまかせでつくる/ })).toBeEnabled();
  });

  it("生成中の再送信は fetch を増やさない", async () => {
    const fetchMock = vi.fn().mockReturnValue(new Promise<Response>(() => {}));
    vi.stubGlobal("fetch", fetchMock);
    render(<CharacterQuickDraft ownerUserId="u" hasDraft={false} onGenerated={vi.fn()} />);
    type("猫好き");
    const form = screen.getByLabelText("どんな子？").closest("form") as HTMLFormElement;
    fireEvent.submit(form);
    fireEvent.submit(form);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("入力は200字までで、前後の空白は送らない", () => {
    render(<CharacterQuickDraft ownerUserId="u" hasDraft={false} onGenerated={vi.fn()} />);
    expect(screen.getByLabelText("どんな子？")).toHaveAttribute("maxlength", "200");
  });
});
