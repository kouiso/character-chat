import { describe, expect, it } from "vitest";

import { characterInitial, shortCharacterName } from "./character-name";

describe("shortCharacterName", () => {
  it("空白が在れば最後の語", () => {
    expect(shortCharacterName("霜月 鈴")).toBe("鈴");
    expect(shortCharacterName("霜月\u3000鈴")).toBe("鈴");
  });

  it("空白が無く「・」が在れば最初の語", () => {
    expect(shortCharacterName("クラウディア・フォン・ローゼンベルク")).toBe("クラウディア");
  });

  it("どちらも無ければ名前そのまま", () => {
    expect(shortCharacterName("ミナ")).toBe("ミナ");
    expect(shortCharacterName("  ミナ ")).toBe("ミナ");
  });
});

describe("characterInitial", () => {
  it("呼び名の 1 文字目", () => {
    expect(characterInitial("氷室 玲")).toBe("玲");
    expect(characterInitial("クラウディア・フォン・ローゼンベルク")).toBe("ク");
    expect(characterInitial("ミナ")).toBe("ミ");
  });

  it("サロゲートペアの字は割らない", () => {
    expect(characterInitial("𠮷田")).toBe("𠮷");
    expect(characterInitial("")).toBe("");
  });
});
