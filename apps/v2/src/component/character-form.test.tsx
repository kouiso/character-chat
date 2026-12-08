import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { characterContentSchema } from "@v2/db/character-version";
import { afterEach, describe, expect, it, vi } from "vitest";

import { characterDraftKey, writeGeneratedCharacterDraft } from "../lib/character-draft";

import { CharacterForm } from "./character-form";

const content = characterContentSchema.parse({
  name: "案内役",
  personality: "旅の案内人",
  speechStyle: "丁寧に話す",
  greeting: "こんにちは。",
});
const submitName = "保存して新しい会話を始める";

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

describe("CharacterForm", () => {
  it("おまかせの下書きを新しい子の入力欄へ復元する", () => {
    const key = characterDraftKey("owner");
    writeGeneratedCharacterDraft(key, {
      name: "ミナト",
      bio: "紹介",
      personality: "人格",
      speechStyle: "口調",
      greeting: "ひとこと",
    });
    render(<CharacterForm revision={0} draftKey={key} onSubmit={vi.fn()} />);
    expect(screen.getByLabelText("名前")).toHaveValue("ミナト");
    expect(screen.getByLabelText("初回のひとこと")).toHaveValue("ひとこと");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("未完成の下書きと元のrevisionを復元し、別所有者には混ぜない", async () => {
    const key = characterDraftKey("owner", "character");
    const first = render(
      <CharacterForm initial={content} revision={2} draftKey={key} onSubmit={vi.fn()} />,
    );
    fireEvent.change(screen.getByLabelText("名前"), { target: { value: "編集中" } });
    await waitFor(() => expect(localStorage.getItem(key)).toContain("編集中"));
    first.unmount();
    const save = vi.fn().mockResolvedValue(false);
    const second = render(
      <CharacterForm initial={content} revision={3} draftKey={key} onSubmit={save} />,
    );
    expect(screen.getByLabelText("名前")).toHaveValue("編集中");
    expect(screen.getByRole("alert")).toHaveTextContent("古い版");
    fireEvent.click(screen.getByRole("button", { name: submitName }));
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(expect.objectContaining({ name: "編集中" }), 2),
    );
    second.unmount();
    render(
      <CharacterForm
        initial={content}
        revision={3}
        draftKey={characterDraftKey("other", "character")}
        onSubmit={vi.fn()}
      />,
    );
    expect(screen.getByLabelText("名前")).toHaveValue("案内役");
  });

  it.each([
    ["新規作成", undefined, "new"],
    ["編集", "character", "character"],
  ] as const)(
    "下書きに入っている未保存の顔を復元画面に出す（%s）",
    (_label, characterId, pathId) => {
      const key = characterDraftKey("owner", characterId);
      const avatarRef = "local/0f8fad5b-d9cb-469f-a165-70867728950e.png";
      localStorage.setItem(
        key,
        JSON.stringify({
          schemaVersion: 1,
          expectedRevision: 1,
          content: { ...content, avatarRef },
          tagsText: "",
        }),
      );
      render(
        <CharacterForm
          initial={characterId ? content : undefined}
          revision={1}
          characterId={characterId}
          draftKey={key}
          onSubmit={vi.fn()}
        />,
      );
      const face = screen.getByAltText("いまの顔");
      expect(face.getAttribute("src")).toContain(`/api/characters/${pathId}/avatar?`);
      expect(face.getAttribute("src")).toContain(`ref=${encodeURIComponent(avatarRef)}`);
    },
  );

  it("検索語を新規作成の名前へ入れ、既存の下書きを優先する", () => {
    const key = characterDraftKey("owner", "new");
    const first = render(
      <CharacterForm initialName="ななし" revision={0} draftKey={key} onSubmit={vi.fn()} />,
    );
    expect(screen.getByLabelText("名前")).toHaveValue("ななし");
    first.unmount();

    localStorage.setItem(
      key,
      JSON.stringify({
        schemaVersion: 1,
        expectedRevision: 0,
        content: { ...content, name: "下書きの名前" },
        tagsText: "",
      }),
    );
    render(<CharacterForm initialName="ななし" revision={0} draftKey={key} onSubmit={vi.fn()} />);
    expect(screen.getByLabelText("名前")).toHaveValue("下書きの名前");
  });

  it("保存失敗で入力を保持し、成功した時だけ下書きを消す", async () => {
    const save = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const key = characterDraftKey("owner", "character");
    render(<CharacterForm initial={content} revision={0} draftKey={key} onSubmit={save} />);
    fireEvent.change(screen.getByLabelText("タグ"), { target: { value: "案内、旅行" } });
    fireEvent.click(screen.getByRole("button", { name: submitName }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(localStorage.getItem(key)).toContain("旅行");
    fireEvent.click(await screen.findByRole("button", { name: submitName }));
    await waitFor(() => expect(localStorage.getItem(key)).toBeNull());
    expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ tags: ["案内", "旅行"] }), 0);
  });

  it("上限を超えた入力は送らず、入力内容を残す", async () => {
    const save = vi.fn();
    render(<CharacterForm initial={content} revision={0} draftKey="draft" onSubmit={save} />);
    fireEvent.change(screen.getByLabelText("タグ"), { target: { value: "1,2,3,4,5,6" } });
    fireEvent.click(screen.getByRole("button", { name: submitName }));
    expect(await screen.findByRole("alert")).toHaveTextContent("上限");
    expect(save).not.toHaveBeenCalled();
    expect(screen.getByLabelText("タグ")).toHaveValue("1,2,3,4,5,6");
  });

  it("音声の参照IDの入力欄を出さず、保存済みの値は編集保存でも引き継ぐ", async () => {
    const saved = characterContentSchema.parse({ ...content, voiceRef: "voice-ref-123" });
    const save = vi.fn().mockResolvedValue(true);
    render(<CharacterForm initial={saved} revision={1} draftKey="draft" onSubmit={save} />);
    expect(screen.queryByLabelText("音声の参照ID")).toBeNull();
    expect(screen.queryByText(/音声の参照ID/)).toBeNull();
    fireEvent.change(screen.getByLabelText("名前"), { target: { value: "改名" } });
    fireEvent.click(screen.getByRole("button", { name: submitName }));
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({ name: "改名", voiceRef: "voice-ref-123" }),
        1,
      ),
    );
  });

  it("呼び方を入れて保存すると userCallName として送る", async () => {
    const save = vi.fn().mockResolvedValue(true);
    render(<CharacterForm initial={content} revision={1} draftKey="call-name" onSubmit={save} />);
    const input = screen.getByLabelText("あなたの呼び方（このキャラがあなたを呼ぶ名前）");
    expect(input).toHaveValue("");
    fireEvent.change(input, { target: { value: "先輩" } });
    fireEvent.click(screen.getByRole("button", { name: submitName }));
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(expect.objectContaining({ userCallName: "先輩" }), 1),
    );
  });

  it("関係性を入れて保存すると userRelationship として送る", async () => {
    const save = vi.fn().mockResolvedValue(true);
    render(
      <CharacterForm initial={content} revision={1} draftKey="relationship" onSubmit={save} />,
    );
    const input = screen.getByLabelText("あなたとの関係性（幼なじみ・上司と部下など）");
    expect(input).toHaveValue("");
    fireEvent.change(input, { target: { value: "幼なじみで同じ大学の先輩後輩" } });
    fireEvent.click(screen.getByRole("button", { name: submitName }));
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({ userRelationship: "幼なじみで同じ大学の先輩後輩" }),
        1,
      ),
    );
  });

  it("顔の取り込み中は保存を止め、完了後は選んだ顔で保存できる", async () => {
    let finishUpload: ((response: Response) => void) | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(
        () =>
          new Promise<Response>((resolve) => {
            finishUpload = resolve;
          }),
      ),
    );
    vi.stubGlobal(
      "URL",
      Object.assign(URL, { createObjectURL: () => "blob:x", revokeObjectURL: vi.fn() }),
    );
    const save = vi.fn().mockResolvedValue(false);
    const { container } = render(
      <CharacterForm
        initial={content}
        revision={1}
        characterId="character"
        draftKey={characterDraftKey("owner", "avatar-sending")}
        onSubmit={save}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "顔を変える" }));
    const file = new File([new Uint8Array([1, 2])], "a.png", { type: "image/png" });
    fireEvent.change(screen.getByLabelText("顔にする画像のファイル"), {
      target: { files: [file] },
    });

    const sendingButton = await screen.findByRole("button", { name: "顔を送っています" });
    expect(sendingButton).toBeDisabled();
    fireEvent.click(sendingButton);
    const form = container.querySelector("form");
    expect(form).not.toBeNull();
    if (form) fireEvent.submit(form);
    expect(save).not.toHaveBeenCalled();

    finishUpload?.(new Response(JSON.stringify({ avatarRef: "local/face.png" }), { status: 200 }));
    const submitButton = await screen.findByRole("button", { name: submitName });
    await waitFor(() => expect(submitButton).toBeEnabled());
    fireEvent.click(submitButton);
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({ avatarRef: "local/face.png" }),
        1,
      ),
    );
    vi.unstubAllGlobals();
  });

  it("顔の取り込みに失敗した時は理由を出し、保存をまた押せるように戻す", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          new Response(JSON.stringify({ message: "画像を読めませんでした。" }), { status: 500 }),
        ),
    );
    vi.stubGlobal(
      "URL",
      Object.assign(URL, { createObjectURL: () => "blob:x", revokeObjectURL: vi.fn() }),
    );
    const save = vi.fn().mockResolvedValue(false);
    render(
      <CharacterForm
        initial={content}
        revision={1}
        characterId="character"
        draftKey={characterDraftKey("owner", "avatar-failure")}
        onSubmit={save}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "顔を変える" }));
    const file = new File([new Uint8Array([1, 2])], "a.png", { type: "image/png" });
    fireEvent.change(screen.getByLabelText("顔にする画像のファイル"), {
      target: { files: [file] },
    });

    expect(await screen.findByText("画像を読めませんでした。")).toBeInTheDocument();
    const submitButton = await screen.findByRole("button", { name: submitName });
    await waitFor(() => expect(submitButton).toBeEnabled());
    fireEvent.click(submitButton);
    await waitFor(() => expect(save).toHaveBeenCalled());
    vi.unstubAllGlobals();
  });

  it("アップロードで選んだ顔の参照が、保存の内容に入る", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          new Response(JSON.stringify({ avatarRef: "local/face.png" }), { status: 200 }),
        ),
    );
    vi.stubGlobal(
      "URL",
      Object.assign(URL, { createObjectURL: () => "blob:x", revokeObjectURL: vi.fn() }),
    );
    const save = vi.fn().mockResolvedValue(false);
    render(
      <CharacterForm
        initial={content}
        revision={1}
        characterId="character"
        draftKey={characterDraftKey("owner", "avatar-case")}
        onSubmit={save}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "顔を変える" }));
    const file = new File([new Uint8Array([1, 2])], "a.png", { type: "image/png" });
    fireEvent.change(screen.getByLabelText("顔にする画像のファイル"), {
      target: { files: [file] },
    });
    await screen.findByAltText("いまの顔");
    fireEvent.click(screen.getByRole("button", { name: submitName }));
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({ avatarRef: "local/face.png" }),
        1,
      ),
    );
    vi.unstubAllGlobals();
  });
});

// 入力欄の棚卸し（#344、docs/investigation/2026-11-30-character-fields-inventory.md）。
// 欄が増減したら、棚卸しの表も直す合図にする。
describe("CharacterForm の入力欄の一覧", () => {
  it("名前などの入力欄（記憶の欄を除く）は棚卸しの表と同じ", () => {
    render(<CharacterForm revision={0} draftKey="inventory" onSubmit={vi.fn()} />);
    expect(screen.getByRole("button", { name: "顔を変える" })).toBeInTheDocument();
    const labels = [...document.querySelectorAll("input, textarea, select")]
      .map((element) => element.getAttribute("aria-label"))
      .filter((label): label is string => label !== null);
    expect(labels).toEqual([
      "名前",
      "紹介",
      "人格",
      "口調・話し方",
      "初回のひとこと",
      "外見",
      "背景",
      "世界設定",
      "プロローグ",
      "隠し設定（モデルには送信・共有画面には非表示）",
      "あなたの呼び方（このキャラがあなたを呼ぶ名前）",
      "あなたとの関係性（幼なじみ・上司と部下など）",
      "タグ",
      "公開設定",
    ]);
  });

  // 顔の入力は #294 で文字列の欄から選ぶ形に変わった。畳まれているので開いた時だけ欄が出る。
  it("顔は「顔を変える」を開くと画像ファイルの入力欄が出る", () => {
    render(<CharacterForm revision={0} draftKey="inventory-avatar" onSubmit={vi.fn()} />);
    expect(screen.queryByLabelText("顔にする画像のファイル")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "顔を変える" }));
    expect(screen.getByLabelText("顔にする画像のファイル")).toBeInTheDocument();
  });
});
