import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { characterContentSchema } from "@v2/db/character-version";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  characterDraftKey,
  readCharacterDraft,
  writeGeneratedCharacterDraft,
} from "../lib/character-draft";
import { renderAt } from "../test/render-at";

import { CharacterForm } from "./character-form";
import { CharacterRequestError } from "../lib/character-editor";

const content = characterContentSchema.parse({
  name: "案内役",
  personality: "旅の案内人",
  speechStyle: "丁寧に話す",
  greeting: "こんにちは。",
});
const submitName = "保存";
type CharacterFormProps = React.ComponentProps<typeof CharacterForm>;

const openAll = () => {
  for (const toggle of document.querySelectorAll<HTMLElement>(
    '.v2-edit-toggle[aria-expanded="false"], .v2-memory-section-toggle[aria-expanded="false"]',
  ))
    fireEvent.click(toggle);
};
const show = (ui: React.ReactElement) => {
  const view = render(ui);
  openAll();
  return view;
};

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
      personality: "性格",
      speechStyle: "口調",
      greeting: "ひとこと",
    });
    show(<CharacterForm onReload={vi.fn()} revision={0} draftKey={key} onSubmit={vi.fn()} />);
    expect(screen.getByLabelText("名前")).toHaveValue("ミナト");
    expect(screen.getByLabelText("はじまりのひとこと")).toHaveValue("ひとこと");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("未完成の下書きと元のrevisionを復元し、別所有者には混ぜない", async () => {
    const key = characterDraftKey("owner", "character");
    const first = show(
      <CharacterForm
        onReload={vi.fn()}
        initial={content}
        revision={2}
        draftKey={key}
        onSubmit={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByLabelText("名前"), { target: { value: "編集中" } });
    await waitFor(() => expect(localStorage.getItem(key)).toContain("編集中"));
    first.unmount();
    const second = show(
      <CharacterForm
        onReload={vi.fn()}
        initial={content}
        revision={3}
        draftKey={key}
        onSubmit={vi.fn()}
      />,
    );
    expect(screen.getByLabelText("名前")).toHaveValue("編集中");
    expect(screen.getByRole("alert")).toHaveTextContent("ほかの画面で変えた内容があります。");
    expect(screen.getByRole("button", { name: "読み直す" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: submitName })).toBeNull();
    second.unmount();
    show(
      <CharacterForm
        onReload={vi.fn()}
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
        }),
      );
      show(
        <CharacterForm
          onReload={vi.fn()}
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
    const first = show(
      <CharacterForm
        onReload={vi.fn()}
        initialName="ななし"
        revision={0}
        draftKey={key}
        onSubmit={vi.fn()}
      />,
    );
    expect(screen.getByLabelText("名前")).toHaveValue("ななし");
    first.unmount();

    localStorage.setItem(
      key,
      JSON.stringify({
        schemaVersion: 1,
        expectedRevision: 0,
        content: { ...content, name: "下書きの名前" },
      }),
    );
    show(
      <CharacterForm
        onReload={vi.fn()}
        initialName="ななし"
        revision={0}
        draftKey={key}
        onSubmit={vi.fn()}
      />,
    );
    expect(screen.getByLabelText("名前")).toHaveValue("下書きの名前");
  });

  it.each([
    ["直した", "旅行、地図", ["旅行", "地図"]],
    ["全部消した", "", []],
  ])("タグを 1 本の文字列で持つ前の下書きは、%sタグを戻す", async (_, tagsText, expected) => {
    const save = vi.fn().mockResolvedValue(1);
    const key = characterDraftKey("owner", "character");
    const tagged = { ...content, tags: ["案内"] };
    localStorage.setItem(
      key,
      JSON.stringify({ schemaVersion: 1, expectedRevision: 0, content: tagged, tagsText }),
    );
    show(
      <CharacterForm
        onReload={vi.fn()}
        initial={tagged}
        revision={0}
        draftKey={key}
        onSubmit={save}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: submitName }));
    await waitFor(() => expect(save).toHaveBeenCalled());
    expect(save).toHaveBeenLastCalledWith(
      expect.objectContaining({ tags: expected }),
      0,
      expect.any(String),
    );
  });

  it("札にした後の下書きは、足したタグを開き直しても戻す", async () => {
    const save = vi.fn().mockResolvedValue(1);
    const key = characterDraftKey("owner", "character");
    const form = (
      <CharacterForm
        onReload={vi.fn()}
        initial={content}
        revision={0}
        draftKey={key}
        onSubmit={save}
      />
    );
    const first = show(form);
    fireEvent.change(screen.getByLabelText("足すタグ"), { target: { value: "案内" } });
    fireEvent.click(screen.getByRole("button", { name: "タグを足す" }));
    await waitFor(() => expect(localStorage.getItem(key)).toContain("案内"));
    first.unmount();
    show(form);
    fireEvent.click(screen.getByRole("button", { name: submitName }));
    await waitFor(() => expect(save).toHaveBeenCalled());
    expect(save).toHaveBeenLastCalledWith(
      expect.objectContaining({ tags: ["案内"] }),
      0,
      expect.any(String),
    );
  });

  it("保存失敗で入力を保持し、成功した時だけ下書きを消す", async () => {
    const save = vi
      .fn()
      .mockRejectedValueOnce(new CharacterRequestError(500))
      .mockResolvedValueOnce(1);
    const key = characterDraftKey("owner", "character");
    show(
      <CharacterForm
        onReload={vi.fn()}
        initial={content}
        revision={0}
        draftKey={key}
        onSubmit={save}
      />,
    );
    for (const tag of ["案内", "旅行"]) {
      fireEvent.change(screen.getByLabelText("足すタグ"), { target: { value: tag } });
      fireEvent.click(screen.getByRole("button", { name: "タグを足す" }));
    }
    fireEvent.click(screen.getByRole("button", { name: submitName }));
    expect(await screen.findByText("キャラを保存できませんでした。")).toBeInTheDocument();
    expect(localStorage.getItem(key)).toContain("旅行");
    fireEvent.click(screen.getByRole("button", { name: "もう一度" }));
    await waitFor(() => expect(localStorage.getItem(key)).toBeNull());
    expect(save).toHaveBeenLastCalledWith(
      expect.objectContaining({ tags: ["案内", "旅行"] }),
      0,
      expect.any(String),
    );
  });

  it("18歳未満の確認などで断られた時は理由を出し、入力を残す", async () => {
    const save = vi.fn().mockRejectedValue(new CharacterRequestError(422, "保存できない理由です"));
    show(
      <CharacterForm
        onReload={vi.fn()}
        initial={content}
        revision={0}
        draftKey="rejected"
        onSubmit={save}
      />,
    );
    fireEvent.change(screen.getByLabelText("名前"), { target: { value: "改名" } });
    fireEvent.click(screen.getByRole("button", { name: submitName }));
    expect(await screen.findByText("保存できない理由です")).toBeInTheDocument();
    expect(screen.getByLabelText("名前")).toHaveValue("改名");
  });

  it("上限を超えた入力は送れず、入力内容を残す", () => {
    const save = vi.fn();
    show(
      <CharacterForm
        onReload={vi.fn()}
        initial={content}
        revision={0}
        draftKey="draft"
        onSubmit={save}
      />,
    );
    fireEvent.change(screen.getByLabelText("名前"), { target: { value: "あ".repeat(41) } });
    expect(screen.getByRole("button", { name: submitName })).toBeDisabled();
    expect(screen.getByText("まだ保存できません。")).toBeInTheDocument();
    expect(save).not.toHaveBeenCalled();
    expect(screen.getByLabelText("名前")).toHaveValue("あ".repeat(41));
  });

  it("「何を覚えるか」が長すぎる子は、記憶の節を開いて理由を出す", () => {
    render(
      <CharacterForm
        onReload={vi.fn()}
        initial={{ ...content, memoryInstruction: "あ".repeat(1001) }}
        revision={1}
        draftKey="long-memory"
        onSubmit={vi.fn()}
      />,
    );
    expect(screen.getByLabelText("何を覚えるか")).toBeInTheDocument();
    expect(screen.getByText(/何を覚えるかは 1,000 文字までです。/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: submitName })).toBeDisabled();
  });

  it.each([
    ["あ".repeat(51), "50 文字を超えるタグがあります。札を押して外してください。"],
    ["", "空のタグがあります。札を押して外してください。"],
  ])("そのままでは保存できないタグは文で出す（%#）", (tag, reason) => {
    render(
      <CharacterForm
        onReload={vi.fn()}
        initial={{ ...content, tags: [tag] }}
        revision={1}
        draftKey="bad-tag"
        onSubmit={vi.fn()}
      />,
    );
    expect(screen.getByText(reason)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: submitName })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: `タグ「${tag}」を外す` }));
    expect(screen.queryByText(reason)).toBeNull();
    expect(screen.getByRole("button", { name: submitName })).toBeEnabled();
  });

  it("タグが 21 個以上の子は文で出し、20 個にすると保存できる", () => {
    const tags = Array.from({ length: 21 }, (_, index) => `札${index + 1}`);
    render(
      <CharacterForm
        onReload={vi.fn()}
        initial={{ ...content, tags }}
        revision={1}
        draftKey="many-tags"
        onSubmit={vi.fn()}
      />,
    );
    const reason = "タグは 20 個までです。札を押して外してください。";
    expect(screen.getByText(reason)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: submitName })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "タグ「札21」を外す" }));
    expect(screen.queryByText(reason)).toBeNull();
    expect(screen.getByRole("button", { name: submitName })).toBeEnabled();
  });

  it("必須が空のまま保存すると、送らずに欄を示す", () => {
    const save = vi.fn();
    render(<CharacterForm onReload={vi.fn()} revision={0} draftKey="empty" onSubmit={save} />);
    fireEvent.click(screen.getByRole("button", { name: submitName }));
    expect(screen.getByText("名前を入れてください。")).toBeInTheDocument();
    expect(screen.getByLabelText("性格")).toBeInTheDocument();
    expect(save).not.toHaveBeenCalled();
  });

  it("音声の参照IDの入力欄を出さず、保存済みの値は編集保存でも引き継ぐ", async () => {
    const saved = characterContentSchema.parse({ ...content, voiceRef: "voice-ref-123" });
    const save = vi.fn().mockResolvedValue(1);
    show(
      <CharacterForm
        onReload={vi.fn()}
        initial={saved}
        revision={1}
        draftKey="draft"
        onSubmit={save}
      />,
    );
    expect(screen.queryByLabelText("音声の参照ID")).toBeNull();
    expect(screen.queryByText(/音声の参照ID/)).toBeNull();
    fireEvent.change(screen.getByLabelText("名前"), { target: { value: "改名" } });
    fireEvent.click(screen.getByRole("button", { name: submitName }));
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({ name: "改名", voiceRef: "voice-ref-123" }),
        1,
        expect.any(String),
      ),
    );
  });

  it("呼び方を入れて保存すると userCallName として送る", async () => {
    const save = vi.fn().mockResolvedValue(1);
    show(
      <CharacterForm
        onReload={vi.fn()}
        initial={content}
        revision={1}
        draftKey="call-name"
        onSubmit={save}
      />,
    );
    const input = screen.getByLabelText("あなたの呼び方（このキャラがあなたを呼ぶ名前）");
    expect(input).toHaveValue("");
    fireEvent.change(input, { target: { value: "先輩" } });
    fireEvent.click(screen.getByRole("button", { name: submitName }));
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({ userCallName: "先輩" }),
        1,
        expect.any(String),
      ),
    );
  });

  it("関係性を入れて保存すると userRelationship として送る", async () => {
    const save = vi.fn().mockResolvedValue(1);
    show(
      <CharacterForm
        onReload={vi.fn()}
        initial={content}
        revision={1}
        draftKey="relationship"
        onSubmit={save}
      />,
    );
    const input = screen.getByLabelText("あなたとの関係性（幼なじみ・上司と部下など）");
    expect(input).toHaveValue("");
    fireEvent.change(input, { target: { value: "幼なじみで同じ大学の先輩後輩" } });
    fireEvent.click(screen.getByRole("button", { name: submitName }));
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({ userRelationship: "幼なじみで同じ大学の先輩後輩" }),
        1,
        expect.any(String),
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
    const save = vi.fn().mockResolvedValue(1);
    const { container } = show(
      <CharacterForm
        onReload={vi.fn()}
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

    expect(await screen.findByText("顔を送っています")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: submitName })).toBeDisabled();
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
        expect.any(String),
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
          new Response(JSON.stringify({ message: "画像を読めませんでした。" }), { status: 415 }),
        ),
    );
    vi.stubGlobal(
      "URL",
      Object.assign(URL, { createObjectURL: () => "blob:x", revokeObjectURL: vi.fn() }),
    );
    const save = vi.fn().mockResolvedValue(1);
    show(
      <CharacterForm
        onReload={vi.fn()}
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
    const save = vi.fn().mockResolvedValue(1);
    show(
      <CharacterForm
        onReload={vi.fn()}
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
        expect.any(String),
      ),
    );
    vi.unstubAllGlobals();
  });
});

// 入力欄の棚卸し（#344、docs/investigation/2026-11-30-character-fields-inventory.md）。
// 欄が増減したら、棚卸しの表も直す合図にする。
describe("CharacterForm の入力欄の一覧", () => {
  it("名前などの入力欄（記憶の欄を除く）は棚卸しの表と同じ", () => {
    show(<CharacterForm onReload={vi.fn()} revision={0} draftKey="inventory" onSubmit={vi.fn()} />);
    expect(screen.getByRole("button", { name: "顔を変える" })).toBeInTheDocument();
    const labels = [...document.querySelectorAll("input, textarea, select")]
      .map((element) => element.getAttribute("aria-label"))
      .filter((label): label is string => label !== null);
    expect(labels).toEqual([
      "顔にする画像のファイル",
      "名前",
      "ひとこと",
      "紹介",
      "足すタグ",
      "性格",
      "話し方",
      "はじまりのひとこと",
      "プロローグ",
      "外見",
      "髪",
      "目",
      "体型",
      "いつもの服",
      "背景",
      "世界設定",
      "内容",
      "あなたの呼び方（このキャラがあなたを呼ぶ名前）",
      "あなたとの関係性（幼なじみ・上司と部下など）",
      "公開設定",
    ]);
  });

  it("「顔を変える」を開くと板の 3 つの手が出る", () => {
    render(
      <CharacterForm
        onReload={vi.fn()}
        revision={0}
        draftKey="inventory-avatar"
        onSubmit={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "顔を変える" }));
    for (const name of ["自分の画像を使う", "描き直す", "アルバムから選ぶ"]) {
      expect(screen.getByRole("button", { name })).toBeInTheDocument();
    }
  });
});

describe("CharacterForm の作成の送り直し", () => {
  const key = characterDraftKey("owner");
  const storedId = () => readCharacterDraft(key)?.createId;
  const showCreating = async (onSubmit: CharacterFormProps["onSubmit"]) => {
    await renderAt(
      <CharacterForm
        onReload={vi.fn()}
        initial={content}
        revision={0}
        draftKey={key}
        onSubmit={onSubmit}
      />,
      "/characters/new",
      ["/characters/$id"],
    );
    openAll();
  };
  const save = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

  it("顔が見つからない 409 は版の食い違いにせず、理由を出す", async () => {
    await showCreating(
      vi.fn().mockRejectedValue(new CharacterRequestError(409, "顔の画像がない", "avatar_missing")),
    );
    save(submitName);
    await screen.findByText("顔の画像がない");
    expect(screen.queryByRole("button", { name: "読み直す" })).toBeNull();
    expect(screen.getByRole("button", { name: submitName })).toBeEnabled();
  });

  it("応答を待つ前に、作成 ID を端末へ残す", async () => {
    const onSubmit = vi.fn(() => new Promise<number>(() => {}));
    await showCreating(onSubmit);
    save(submitName);
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    expect(storedId()).toBeTruthy();
    expect(onSubmit).toHaveBeenCalledWith(expect.anything(), 0, storedId());
  });

  it("すでに作られていた時は、打ち直しても 2 つの操作を出し、新しい ID で送る", async () => {
    const onSubmit = vi
      .fn<CharacterFormProps["onSubmit"]>()
      .mockRejectedValueOnce(new CharacterRequestError(409, "作成済み", "already_created"))
      .mockReturnValue(new Promise(() => {}));
    await showCreating(onSubmit);
    save(submitName);
    await screen.findByText("この子はすでに作られています。");
    const first = storedId();
    fireEvent.change(screen.getByLabelText("名前"), { target: { value: "直した名前" } });
    expect(screen.getByRole("link", { name: "作られた子を開く" })).toHaveAttribute(
      "href",
      `/characters/${first}`,
    );
    expect(screen.queryByRole("button", { name: "読み直す" })).toBeNull();
    save("新しい子として保存");
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(2));
    expect(storedId()).not.toBe(first);
    expect(onSubmit.mock.calls[1]?.[2]).toBe(storedId());
    expect(onSubmit.mock.calls[1]?.[0].name).toBe("直した名前");
    expect(screen.getByLabelText("名前")).toHaveValue("直した名前");
  });
});
