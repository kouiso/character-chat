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

// Node 版と jsdom の組合せで、実体へ効くのが instance 側か prototype 側か変わる。
// 片方だけ刺すと CI と手元で結果が分かれるので、壊す試験では両方へ同じ失敗を入れる。
const denyStorageMethod = (method: "setItem" | "getItem", error: Error): void => {
  for (const target of [localStorage, Storage.prototype]) {
    vi.spyOn(target, method).mockImplementation(() => {
      throw error;
    });
  }
};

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
    // 本文を読んだ後の続きはマイクロタスクだけで進むので、次のマクロタスクまで待てば必ず走り切っている。
    await new Promise<void>((done) => setTimeout(done, 0));
    expect(localStorage.getItem(characterDraftKey("u"))).toBe("手入力");
    expect(onGenerated).not.toHaveBeenCalled();
  });

  it("端末へ書けない時は理由を見せ、入力を残して移動しない", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ draft: generated })));
    denyStorageMethod("setItem", new DOMException("quota", "QuotaExceededError"));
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
    const form = screen.getByLabelText("どんな子？").closest("form");
    expect(form).toBeInstanceOf(HTMLFormElement);
    if (!(form instanceof HTMLFormElement)) return;
    fireEvent.submit(form);
    fireEvent.submit(form);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("入力は200字までで、前後の空白は送らない", () => {
    render(<CharacterQuickDraft ownerUserId="u" hasDraft={false} onGenerated={vi.fn()} />);
    expect(screen.getByLabelText("どんな子？")).toHaveAttribute("maxlength", "200");
  });

  it("空白だけでは送れず、前後の空白は取って送る", () => {
    const fetchMock = vi.fn().mockReturnValue(new Promise<Response>(() => {}));
    vi.stubGlobal("fetch", fetchMock);
    render(<CharacterQuickDraft ownerUserId="u" hasDraft={false} onGenerated={vi.fn()} />);
    const form = screen.getByLabelText("どんな子？").closest("form");
    if (!(form instanceof HTMLFormElement)) throw new Error("form が無い");
    type("   ");
    fireEvent.submit(form);
    expect(fetchMock).not.toHaveBeenCalled();
    type("  猫  ");
    fireEvent.submit(form);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ keywords: "猫" });
  });

  it("確認画面へ移る処理が失敗しても、ボタンを押せる状態へ戻す", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ draft: generated })));
    render(
      <CharacterQuickDraft
        ownerUserId="u"
        hasDraft={false}
        onGenerated={vi.fn().mockRejectedValue(new Error("navigate"))}
      />,
    );
    type("猫");
    fireEvent.click(screen.getByRole("button", { name: /おまかせでつくる/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent("移れませんでした");
    expect(screen.getByRole("button", { name: /おまかせでつくる/ })).toBeEnabled();
  });

  it("別タブで手入力の下書きができていたら、警告してから置き換える", async () => {
    // 2回呼ばれるので、本文を読み終えた Response を使い回さない
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async () => Response.json({ draft: generated })),
    );
    const onGenerated = vi.fn();
    render(<CharacterQuickDraft ownerUserId="u" hasDraft={false} onGenerated={onGenerated} />);
    type("猫");
    // 画面を開いた後に、別タブがこの所有者の下書きを保存した状況
    localStorage.setItem(characterDraftKey("u"), "別タブの手入力");
    fireEvent.click(screen.getByRole("button", { name: /おまかせでつくる/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent("置き換えます");
    expect(localStorage.getItem(characterDraftKey("u"))).toBe("別タブの手入力");
    expect(onGenerated).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /おまかせでつくる/ }));
    await waitFor(() => expect(onGenerated).toHaveBeenCalledTimes(1));
    expect(localStorage.getItem(characterDraftKey("u"))).toContain("ミナト");
  });

  it("生成中に下書きができた場合も、書く前に止めて警告する", async () => {
    let resolve: (response: Response) => void = () => {};
    vi.stubGlobal(
      "fetch",
      vi.fn().mockReturnValue(new Promise<Response>((done) => (resolve = done))),
    );
    const onGenerated = vi.fn();
    render(<CharacterQuickDraft ownerUserId="u" hasDraft={false} onGenerated={onGenerated} />);
    type("猫");
    fireEvent.click(screen.getByRole("button", { name: /おまかせでつくる/ }));
    localStorage.setItem(characterDraftKey("u"), "生成中の手入力");
    resolve(Response.json({ draft: generated }));
    expect(await screen.findByRole("alert")).toHaveTextContent("置き換えます");
    expect(localStorage.getItem(characterDraftKey("u"))).toBe("生成中の手入力");
    expect(onGenerated).not.toHaveBeenCalled();
  });

  it("移る処理が失敗した後の再試行では、自分の下書きを別タブのものと誤警告しない", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async () => Response.json({ draft: generated })),
    );
    const onGenerated = vi
      .fn()
      .mockRejectedValueOnce(new Error("navigate"))
      .mockResolvedValueOnce(undefined);
    render(<CharacterQuickDraft ownerUserId="u" hasDraft={false} onGenerated={onGenerated} />);
    type("猫");
    fireEvent.click(screen.getByRole("button", { name: /おまかせでつくる/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent("移れませんでした");
    fireEvent.click(screen.getByRole("button", { name: /おまかせでつくる/ }));
    await waitFor(() => expect(onGenerated).toHaveBeenCalledTimes(2));
    expect(screen.queryByText(/置き換えます/)).toBeNull();
  });

  it("端末の読み出しが禁止されていても壊れず、下書きなしとして生成できる", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async () => Response.json({ draft: generated })),
    );
    denyStorageMethod("getItem", new DOMException("denied", "SecurityError"));
    const onGenerated = vi.fn();
    render(<CharacterQuickDraft ownerUserId="u" hasDraft={false} onGenerated={onGenerated} />);
    type("猫");
    fireEvent.click(screen.getByRole("button", { name: /おまかせでつくる/ }));
    await waitFor(() => expect(onGenerated).toHaveBeenCalledTimes(1));
  });

  it("つくりかけを案内済みの画面では、1回押すだけで置き換える", async () => {
    localStorage.setItem(characterDraftKey("u"), "つくりかけ");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async () => Response.json({ draft: generated })),
    );
    const onGenerated = vi.fn();
    render(<CharacterQuickDraft ownerUserId="u" hasDraft onGenerated={onGenerated} />);
    type("猫");
    fireEvent.click(screen.getByRole("button", { name: /おまかせでつくる/ }));
    await waitFor(() => expect(onGenerated).toHaveBeenCalledTimes(1));
    expect(localStorage.getItem(characterDraftKey("u"))).toContain("ミナト");
  });

  it("型を選んで送ると、型の ID が本文に入る。もう一度押すと外れる", async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ draft: generated }));
    vi.stubGlobal("fetch", fetchMock);
    render(<CharacterQuickDraft ownerUserId="u" hasDraft={false} onGenerated={vi.fn()} />);
    type("先輩");
    const work = screen.getByRole("button", { name: "職場相談" });
    expect(work).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(work);
    expect(work).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText(/仕事の悩みを落ち着いて聞く先輩/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /おまかせでつくる/ }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      keywords: "先輩",
      template: "work",
    });
  });

  it("型を外すと本文に template を入れない", async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ draft: generated }));
    vi.stubGlobal("fetch", fetchMock);
    render(<CharacterQuickDraft ownerUserId="u" hasDraft={false} onGenerated={vi.fn()} />);
    type("先輩");
    const romance = screen.getByRole("button", { name: "恋愛" });
    fireEvent.click(romance);
    fireEvent.click(romance);
    expect(romance).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(screen.getByRole("button", { name: /おまかせでつくる/ }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ keywords: "先輩" });
  });

  it("別の型を選ぶと選択が移り、4つの型が並ぶ", () => {
    render(<CharacterQuickDraft ownerUserId="u" hasDraft={false} onGenerated={vi.fn()} />);
    const labels = ["恋愛", "友情", "学習", "職場相談"];
    for (const label of labels) expect(screen.getByRole("button", { name: label })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "恋愛" }));
    fireEvent.click(screen.getByRole("button", { name: "学習" }));
    expect(screen.getByRole("button", { name: "恋愛" })).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("button", { name: "学習" })).toHaveAttribute("aria-pressed", "true");
  });
});
