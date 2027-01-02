import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { characterDraftKey } from "../lib/character-draft";

import { CreateCharacterEntry } from "./create-character-entry";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, ...props }: { children: React.ReactNode }) => <a {...props}>{children}</a>,
}));

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("CreateCharacterEntry（板 CreateCharacter の入口）", () => {
  it("板の文言どおり: 見出し・案内・字数の数え・送信の名札が並ぶ", () => {
    render(<CreateCharacterEntry ownerUserId="u" onGenerate={vi.fn()} />);
    expect(screen.getByLabelText("どんな子に会いたい？")).toBeTruthy();
    expect(screen.getByPlaceholderText("カフェで働いてる、花が好きな子。")).toBeTruthy();
    expect(screen.getByText("空のままなら、ぜんぶおまかせで決めます。")).toBeTruthy();
    expect(screen.getByText("できあがってから、何でも直せます。")).toBeTruthy();
    expect(screen.getByText("0 / 500")).toBeTruthy();
    expect(screen.getByRole("button", { name: /つくる/ })).toBeTruthy();
  });

  it("空のままでも押せる（ぜんぶおまかせ）", () => {
    render(<CreateCharacterEntry ownerUserId="u" onGenerate={vi.fn()} />);
    expect(screen.getByRole("button", { name: /つくる/ })).not.toBeDisabled();
  });

  it("入力すると数えが進む", () => {
    render(<CreateCharacterEntry ownerUserId="u" onGenerate={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("どんな子に会いたい？"), {
      target: { value: "カフェの子" },
    });
    expect(screen.getByText("5 / 500")).toBeTruthy();
  });

  it("ほかのつくり方に「こだわってつくる」が並ぶ", () => {
    render(<CreateCharacterEntry ownerUserId="u" onGenerate={vi.fn()} />);
    expect(screen.getByText("ほかのつくり方")).toBeTruthy();
    expect(screen.getByText("こだわってつくる")).toBeTruthy();
    expect(screen.getByText("態度・性格・体型を選びます。")).toBeTruthy();
  });

  it("つくる所を任された時は、下書きを呼ばずに入力を渡す", () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const onGenerate = vi.fn();
    render(<CreateCharacterEntry ownerUserId="u" onGenerate={onGenerate} />);
    fireEvent.change(screen.getByLabelText("どんな子に会いたい？"), {
      target: { value: " カフェの子 " },
    });
    fireEvent.click(screen.getByRole("button", { name: /つくる/ }));
    expect(onGenerate).toHaveBeenCalledWith("カフェの子", undefined);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("別の所でつくりかけができていたら、1 回目は渡さずに知らせる", () => {
    const onGenerate = vi.fn();
    render(<CreateCharacterEntry ownerUserId="u" onGenerate={onGenerate} />);
    localStorage.setItem(characterDraftKey("u"), "別のタブの下書き");
    fireEvent.click(screen.getByRole("button", { name: /つくる/ }));
    expect(onGenerate).not.toHaveBeenCalled();
    expect(screen.getByText(/別のところでつくりかけができています/)).toBeTruthy();
    expect(localStorage.getItem(characterDraftKey("u"))).toBe("別のタブの下書き");
    fireEvent.click(screen.getByRole("button", { name: /つくる/ }));
    expect(onGenerate).toHaveBeenCalledTimes(1);
  });
});
