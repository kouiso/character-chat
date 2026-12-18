import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { characterDraftKey, readCharacterDraft } from "../lib/character-draft";

import { composeWizardFields, CreateWizard } from "./create-wizard";

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => vi.fn(),
}));

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const wizardKey = (owner: string) => `v2-create-wizard-draft:${encodeURIComponent(owner)}`;

describe("CreateWizard 1 段め", () => {
  it("態度・仕事・性格・体型の選択肢が板どおり並ぶ", () => {
    render(<CreateWizard ownerUserId="u" />);
    for (const chip of ["甘々", "ツンデレ", "そっけない", "強気", "受け身"]) {
      expect(screen.getByRole("button", { name: chip })).toBeTruthy();
    }
    for (const chip of ["会社員", "お店の人", "医療の仕事", "自由業"]) {
      expect(screen.getByRole("button", { name: chip })).toBeTruthy();
    }
    for (const chip of ["落ち着いた", "明るい", "物静か", "聞き上手", "世話好き", "マイペース"]) {
      expect(screen.getByRole("button", { name: chip })).toBeTruthy();
    }
    for (const chip of ["背が高い", "小柄", "すらりとした", "がっしり"]) {
      expect(screen.getByRole("button", { name: chip })).toBeTruthy();
    }
    expect(screen.getByPlaceholderText("例: 眼鏡、関西弁、ほくろ")).toBeTruthy();
  });

  it("性格はいくつでも選べ、態度は 1 つだけ選べる", () => {
    render(<CreateWizard ownerUserId="u" />);
    fireEvent.click(screen.getByRole("button", { name: "明るい" }));
    fireEvent.click(screen.getByRole("button", { name: "聞き上手" }));
    expect(screen.getByRole("button", { name: "明るい" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(screen.getByRole("button", { name: "聞き上手" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    fireEvent.click(screen.getByRole("button", { name: "甘々" }));
    fireEvent.click(screen.getByRole("button", { name: "強気" }));
    expect(screen.getByRole("button", { name: "甘々" }).getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByRole("button", { name: "強気" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("つぎへで 2 段めへ進み、入力は端末に残る", () => {
    render(<CreateWizard ownerUserId="u" />);
    fireEvent.click(screen.getByRole("button", { name: "ツンデレ" }));
    fireEvent.click(screen.getByRole("button", { name: "つぎへ" }));
    expect(screen.getByRole("heading", { name: "始まり方" })).toBeTruthy();
    expect(screen.getByText("2 / 2")).toBeTruthy();
    const stored = localStorage.getItem(wizardKey("u"));
    expect(stored).toBeTruthy();
    expect(JSON.parse(stored ?? "{}").attitude).toBe("ツンデレ");
  });
});

describe("CreateWizard 2 段め", () => {
  const toStageTwo = () => {
    render(<CreateWizard ownerUserId="u" />);
    fireEvent.click(screen.getByRole("button", { name: "つぎへ" }));
  };

  it("始まり方の選択肢と顔の選び方が板どおり並ぶ", () => {
    toStageTwo();
    for (const chip of ["カフェで隣に座った", "偶然の再会", "深夜のコンビニ"]) {
      expect(screen.getByRole("button", { name: chip })).toBeTruthy();
    }
    expect(screen.getByRole("button", { name: "描いてもらう" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "自分の画像を使う" })).toBeTruthy();
    expect(screen.getByText("書かなくても大丈夫です。")).toBeTruthy();
    expect(
      screen.getByText("できあがりに合わせて顔を描きます。あとから何度でも替えられます。"),
    ).toBeTruthy();
  });

  it("こだわりが 1,000 文字を超えると案内が出てつくるを押せない", () => {
    toStageTwo();
    const detail = screen.getByLabelText("こだわり");
    fireEvent.change(detail, { target: { value: "あ".repeat(1001) } });
    expect(screen.getByText(/こだわりは 1,000 文字までです/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "つくる" })).toBeDisabled();
  });

  it("つくるで選んだ物が確認画面の下書きへ組み立てられる", () => {
    render(<CreateWizard ownerUserId="u" />);
    fireEvent.click(screen.getByRole("button", { name: "ツンデレ" }));
    fireEvent.click(screen.getByRole("button", { name: "お店の人" }));
    fireEvent.click(screen.getByRole("button", { name: "明るい" }));
    fireEvent.click(screen.getByRole("button", { name: "小柄" }));
    fireEvent.click(screen.getByRole("button", { name: "つぎへ" }));
    fireEvent.click(screen.getByRole("button", { name: "カフェで隣に座った" }));
    fireEvent.change(screen.getByLabelText("こだわり"), {
      target: { value: "仕事中はていねい。" },
    });
    fireEvent.click(screen.getByRole("button", { name: "つくる" }));
    const draft = readCharacterDraft(characterDraftKey("u"));
    expect(draft).not.toBeNull();
    expect(draft?.content.personality).toContain("お店の人");
    expect(draft?.content.personality).toContain("明るい");
    expect(draft?.content.personality).toContain("ツンデレ");
    expect(draft?.content.appearance).toContain("小柄");
    expect(draft?.content.speechStyle).toBe("仕事中はていねい。");
    expect(draft?.content.prologue).toContain("カフェで隣に座った");
  });

  it("「自分の画像を使う」を選ぶと画像を選ぶ導線が出る", () => {
    toStageTwo();
    expect(screen.queryByRole("button", { name: "画像を選ぶ" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "自分の画像を使う" }));
    expect(screen.getByRole("button", { name: "画像を選ぶ" })).toBeTruthy();
    expect(screen.getByText("顔がはっきり写った画像が向いています。")).toBeTruthy();
  });
});

describe("CreateWizard つくりかけの削除", () => {
  it("「…」でメニューが開き、削除の確かめへ進む", () => {
    render(<CreateWizard ownerUserId="u" />);
    fireEvent.click(screen.getByRole("button", { name: "もっと（つくりかけを削除）" }));
    expect(screen.getByText("戻るだけなら、つくりかけは残ります。")).toBeTruthy();
    fireEvent.click(screen.getByRole("menuitem", { name: "つくりかけを削除" }));
    expect(screen.getByText("つくりかけを削除しますか？")).toBeTruthy();
    expect(screen.getByText("ここまでに入れた内容が消えます。元に戻せません。")).toBeTruthy();
  });

  it("削除するで入力と端末の下書きが消え 1 段めへ戻る", () => {
    render(<CreateWizard ownerUserId="u" />);
    fireEvent.click(screen.getByRole("button", { name: "ツンデレ" }));
    fireEvent.click(screen.getByRole("button", { name: "つぎへ" }));
    fireEvent.click(screen.getByRole("button", { name: "もっと（つくりかけを削除）" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "つくりかけを削除" }));
    fireEvent.click(screen.getByRole("button", { name: "削除する" }));
    expect(JSON.parse(localStorage.getItem(wizardKey("u")) ?? "{}").attitude ?? null).toBeNull();
    expect(screen.getByText("1 / 2")).toBeTruthy();
  });

  it("やめるで入力が残る", () => {
    render(<CreateWizard ownerUserId="u" />);
    fireEvent.click(screen.getByRole("button", { name: "ツンデレ" }));
    fireEvent.click(screen.getByRole("button", { name: "もっと（つくりかけを削除）" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "つくりかけを削除" }));
    fireEvent.click(screen.getByRole("button", { name: "やめる" }));
    expect(screen.getByRole("button", { name: "ツンデレ" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
  });
});

describe("composeWizardFields", () => {
  it("自由に書く始まり方は選択より優先する", () => {
    const fields = composeWizardFields({
      attitude: "甘々",
      job: "会社員",
      personalities: ["明るい"],
      bodyType: null,
      extra: "",
      beginning: "偶然の再会",
      beginningFree: "雨の駅で傘を貸した",
      detail: "",
      faceChoice: "generate",
    });
    expect(fields.prologue).toContain("雨の駅で傘を貸した");
    expect(fields.prologue).not.toContain("偶然の再会");
  });

  it("未選択なら対応する欄は空のまま", () => {
    const fields = composeWizardFields({
      attitude: null,
      job: null,
      personalities: [],
      bodyType: null,
      extra: "",
      beginning: null,
      beginningFree: "",
      detail: "",
      faceChoice: "generate",
    });
    expect(fields.personality).toBe("");
    expect(fields.appearance).toBe("");
    expect(fields.prologue).toBe("");
    expect(fields.speechStyle).toBe("");
  });
});
