import { describe, expect, it } from "vitest";

import { formatCheck } from "./format-check";

describe("formatCheck", () => {
  it("正しく閉じたタグは通る", () => {
    expect(formatCheck("<dialogue>おかえり</dialogue>")).toEqual({ ok: true });
  });

  it("閉じられてへんタグは ng", () => {
    const result = formatCheck("<action>彼女が微笑む");
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/閉じられてへん/);
  });

  it("開閉タグ名が食い違うと ng", () => {
    const result = formatCheck("<action>彼女が微笑む</dialogue>");
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/揃わん/);
  });

  it("許可されてへんタグは ng", () => {
    const result = formatCheck("<narration>彼女が微笑む</narration>");
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/未許可タグ/);
  });

  it("コードフェンスを含むと ng", () => {
    expect(formatCheck("```\n<dialogue>test</dialogue>\n```").ok).toBe(false);
  });

  it("Markdown強調を含むと ng", () => {
    expect(formatCheck("<dialogue>**強調**</dialogue>").ok).toBe(false);
  });

  it("話者ラベルを含むと ng", () => {
    expect(formatCheck("User: こんにちは\n<dialogue>やあ</dialogue>").ok).toBe(false);
  });

  it("台詞の前の tone の札は通る（RIT-212）", () => {
    expect(formatCheck("<tone>joy</tone><dialogue>やった</dialogue>")).toEqual({ ok: true });
  });

  it("6 語に無い tone のしるしも形の検査では落とさん", () => {
    expect(formatCheck("<tone>甘え</tone><dialogue>ね</dialogue>")).toEqual({ ok: true });
  });

  it("tone の中に札を入れ子にすると落ちる", () => {
    expect(formatCheck("<tone><dialogue>ね</dialogue></tone>").ok).toBe(false);
  });

  it("tone を閉じない返事は落ちる", () => {
    const result = formatCheck("<response><tone>joy<dialogue>ね</dialogue></response>");
    expect(result.ok).toBe(false);
  });

  it("しるしを 10 個並べても通る", () => {
    const text = Array.from(
      { length: 10 },
      (_, index) => `<tone>fun</tone><dialogue>${index}</dialogue>`,
    ).join("");
    expect(formatCheck(`<response>${text}</response>`)).toEqual({ ok: true });
  });
});
