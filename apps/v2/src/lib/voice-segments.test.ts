import { describe, expect, it } from "vitest";

import { splitVoiceSegments } from "./voice-segments";

describe("splitVoiceSegments", () => {
  it("台詞を句点・三点・改行で一節に切る", () => {
    expect(splitVoiceSegments("ん。…座れば。コーヒー、ぬるいけど")).toEqual([
      "ん。",
      "…座れば。",
      "コーヒー、ぬるいけど",
    ]);
    expect(splitVoiceSegments("来たの？\nうれしい！")).toEqual(["来たの？", "うれしい！"]);
  });

  it("描写と心の声は鳴らさない", () => {
    expect(
      splitVoiceSegments(
        "<response><action>鈴はペンを置いた。</action><dialogue>座れば。</dialogue><inner>来てくれた</inner></response>",
      ),
    ).toEqual(["座れば。"]);
  });

  it("120 字を超える台詞は 120 字ごとに切る", () => {
    const long = "あ".repeat(130);
    expect(splitVoiceSegments(long)).toEqual(["あ".repeat(120), "あ".repeat(10)]);
  });

  it("台詞が無い返事は空", () => {
    expect(splitVoiceSegments("<action>静かに頷いた。</action>")).toEqual([]);
    expect(splitVoiceSegments("")).toEqual([]);
  });
});
