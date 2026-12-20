import { describe, expect, it } from "vitest";

import { shortCharacterName } from "./character-name";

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
