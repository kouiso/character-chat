import { describe, expect, it } from "vitest";

import { initialNameFromSearch, newCharacterSearchSchema } from "../routes/characters/new";

describe("/characters/new validateSearch", () => {
  it("80字の名前はそのまま検索パラメータへ残す", () => {
    const name = "あ".repeat(80);
    expect(newCharacterSearchSchema.parse({ name })).toEqual({ name });
    expect(initialNameFromSearch(name)).toBe(name);
  });

  it("81字以上でも画面が開く形へ落とし、initialName は先頭80字にする", () => {
    const name = `${"あ".repeat(80)}い`;
    expect(newCharacterSearchSchema.parse({ name })).toEqual({ name });
    expect(initialNameFromSearch(name)).toBe("あ".repeat(80));
  });

  it("80字の境界が絵文字の途中でも名前を文字化けさせない", () => {
    const name = `${"あ".repeat(79)}😀`;
    expect(initialNameFromSearch(name)).toBe(name);
  });
});
