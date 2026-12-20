import { describe, expect, it } from "vitest";

import { stripToneTags, TONES, toTone } from "./tone";

describe("toTone", () => {
  it("6 語はそのまま返す", () => {
    for (const tone of TONES) expect(toTone(tone)).toBe(tone);
  });

  it("whisper は whisper", () => {
    expect(toTone("whisper")).toBe("whisper");
  });

  it("6 語に無いしるしは normal に倒す", () => {
    expect(toTone("甘え")).toBe("normal");
    expect(toTone("")).toBe("normal");
    expect(toTone("sad")).toBe("normal");
  });

  it("前後の空白と大文字は読み流す", () => {
    expect(toTone(" Joy ")).toBe("joy");
  });
});

describe("stripToneTags", () => {
  it("札だけを消して台詞は残す", () => {
    expect(stripToneTags("<tone>whisper</tone><dialogue>あ</dialogue>")).toBe(
      "<dialogue>あ</dialogue>",
    );
  });

  it("出てくる文に tone・whisper の文字が無い", () => {
    const stripped = stripToneTags("<tone>whisper</tone><dialogue>あ</dialogue>");
    expect(stripped).not.toContain("tone");
    expect(stripped).not.toContain("whisper");
  });

  it("6 語に無いしるしも札ごと消す", () => {
    expect(stripToneTags("<tone>甘え</tone><dialogue>ね</dialogue>")).toBe(
      "<dialogue>ね</dialogue>",
    );
  });

  it("札が複数あっても全部消す", () => {
    const text =
      "<tone>joy</tone><dialogue>やった</dialogue><tone>sorrow</tone><dialogue>でも</dialogue>";
    expect(stripToneTags(text)).toBe("<dialogue>やった</dialogue><dialogue>でも</dialogue>");
  });

  it("札の無い文はそのまま", () => {
    expect(stripToneTags("<action>笑う。</action>")).toBe("<action>笑う。</action>");
  });

  it("閉じていない札も中身ごと剥がす", () => {
    expect(stripToneTags("<tone>whisper<dialogue>あ</dialogue>")).toBe("<dialogue>あ</dialogue>");
    expect(stripToneTags("あ<tone>whi")).toBe("あ");
  });

  it("文末で名前の途中まで書かれた札も剥がし、前の本文は残す", () => {
    expect(stripToneTags("こんにちは<tone")).toBe("こんにちは");
    expect(stripToneTags("こんにちは<to")).toBe("こんにちは");
  });
});
