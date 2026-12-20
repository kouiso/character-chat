import { describe, expect, it } from "vitest";

import { splitVoiceSegments } from "./voice-segments";

// しるしの無い台詞の一節は文だけを持つ。
const plain = (...texts: string[]) => texts.map((text) => ({ text }));

describe("splitVoiceSegments", () => {
  it("台詞を句点・三点・改行で一節に切る", () => {
    expect(splitVoiceSegments("ん。…座れば。コーヒー、ぬるいけど")).toEqual(
      plain("ん。", "…座れば。", "コーヒー、ぬるいけど"),
    );
    expect(splitVoiceSegments("来たの？\nうれしい！")).toEqual(plain("来たの？", "うれしい！"));
  });

  it("描写と心の声は鳴らさない", () => {
    expect(
      splitVoiceSegments(
        "<response><action>鈴はペンを置いた。</action><dialogue>座れば。</dialogue><inner>来てくれた</inner></response>",
      ),
    ).toEqual(plain("座れば。"));
  });

  it("120 字を超える台詞は 120 字ごとに切る", () => {
    const long = "あ".repeat(130);
    expect(splitVoiceSegments(long)).toEqual(plain("あ".repeat(120), "あ".repeat(10)));
  });

  it("台詞が無い返事は空", () => {
    expect(splitVoiceSegments("<action>静かに頷いた。</action>")).toEqual([]);
    expect(splitVoiceSegments("")).toEqual([]);
  });
});

describe("splitVoiceSegments の声の調子（RIT-212）", () => {
  it("台詞の層の tone を、その台詞から切った一節すべてに写す", () => {
    expect(
      splitVoiceSegments(
        "<response><action>鈴は身を寄せた。</action><tone>whisper</tone><dialogue>ここだけの話ね。誰にも言わないで</dialogue></response>",
      ),
    ).toEqual([
      { text: "ここだけの話ね。", tone: "whisper" },
      { text: "誰にも言わないで", tone: "whisper" },
    ]);
  });

  it("しるしは直後の台詞だけに効き、次の台詞は tone 無し", () => {
    expect(
      splitVoiceSegments(
        "<tone>joy</tone><dialogue>やった！</dialogue><dialogue>でもね</dialogue>",
      ),
    ).toEqual([{ text: "やった！", tone: "joy" }, { text: "でもね" }]);
  });

  it("normal と 6 語に無いしるしは normal を付ける（toneSpeakers.normal の話者を選べるように）", () => {
    expect(splitVoiceSegments("<tone>normal</tone><dialogue>おはよう</dialogue>")).toEqual([
      { text: "おはよう", tone: "normal" },
    ]);
    expect(splitVoiceSegments("<tone>甘え</tone><dialogue>ねえ</dialogue>")).toEqual([
      { text: "ねえ", tone: "normal" },
    ]);
  });

  it("しるしの無い台詞は tone を付けない", () => {
    expect(splitVoiceSegments("<dialogue>おはよう</dialogue>")).toEqual(plain("おはよう"));
  });

  it("しるしの語は読み上げる文に入らない", () => {
    const segments = splitVoiceSegments("<tone>whisper</tone><dialogue>あ</dialogue>");
    expect(segments.map((segment) => segment.text).join("")).not.toContain("whisper");
  });
});
