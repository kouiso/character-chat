import { describe, expect, it } from "vitest";

import { chunk } from "./split-chunks";

describe("chunk", () => {
  it("action/dialogue/inner の各段落を1つずつに分ける", () => {
    const raw =
      "<action>彼女がゆっくりと近づいてくる。</action>\n\n" +
      "<dialogue>ねえ、こっち来て</dialogue>\n\n" +
      "<inner>（緊張する……）</inner>";
    expect(chunk(raw)).toEqual([
      "<action>彼女がゆっくりと近づいてくる。</action>",
      "<dialogue>ねえ、こっち来て</dialogue>",
      "<inner>（緊張する……）</inner>",
    ]);
  });

  it("閉じタグの直後に空行が無くても境界で切る", () => {
    const raw = "<action>手を伸ばす。</action><dialogue>おいで</dialogue>";
    expect(chunk(raw)).toEqual(["<action>手を伸ばす。</action>", "<dialogue>おいで</dialogue>"]);
  });

  it("タグの途中では切らん", () => {
    const raw = "<dialogue>これは、\n\n一つの台詞。</dialogue>";
    expect(chunk(raw)).toEqual(["<dialogue>これは、\n\n一つの台詞。</dialogue>"]);
  });

  it("空段落は捨てる", () => {
    const raw = "<action>動く。</action>\n\n\n\n<inner>思う。</inner>";
    expect(chunk(raw)).toEqual(["<action>動く。</action>", "<inner>思う。</inner>"]);
  });
});

describe("chunk（<response> の包み）", () => {
  it("出力契約どおり <response> で包まれた応答は、包みを捨てて中身だけを切る", () => {
    const raw =
      "<response><action>手を伸ばす。</action><dialogue>おいで</dialogue><inner>どきどきする</inner></response>";
    expect(chunk(raw)).toEqual([
      "<action>手を伸ばす。</action>",
      "<dialogue>おいで</dialogue>",
      "<inner>どきどきする</inner>",
    ]);
  });

  it("閉じ </response> が無い途切れた出力でも、包みのタグだけ落として本文を残す", () => {
    const raw = "<response>\n<action>手を伸ばす。</action>\n<dialogue>おいで</dialogue>";
    expect(chunk(raw)).toEqual(["<action>手を伸ばす。</action>", "<dialogue>おいで</dialogue>"]);
  });
});

describe("chunk: 入れ子・閉じ無しの <response>", () => {
  it("入れ子の <response> は本文の塊にならず、中のタグ塊だけが並ぶ", () => {
    const raw =
      "<response><action>ひとつ</action><response><action>ふたつ</action><dialogue>「みっつ」</dialogue></response></response>";
    expect(chunk(raw)).toEqual([
      "<action>ひとつ</action>",
      "<action>ふたつ</action>",
      "<dialogue>「みっつ」</dialogue>",
    ]);
  });

  it("stop で閉じタグが届かんかった出力も、開きタグだけ落として塊に切る", () => {
    expect(chunk("<response><action>ひとつ</action><dialogue>「ふたつ」</dialogue>")).toEqual([
      "<action>ひとつ</action>",
      "<dialogue>「ふたつ」</dialogue>",
    ]);
  });

  it("tone のしるしは直後の台詞と同じ塊に入る（RIT-212）", () => {
    const raw = "<action>鈴は笑った。</action>\n<tone>fun</tone><dialogue>ほんとに？</dialogue>";
    expect(chunk(raw)).toEqual([
      "<action>鈴は笑った。</action>",
      "<tone>fun</tone><dialogue>ほんとに？</dialogue>",
    ]);
  });

  it("閉じていないしるしで終わった返事は、しるしの書きかけを塊にしない", () => {
    expect(chunk("<dialogue>こんばんは</dialogue>\n\n<tone>whi")).toEqual([
      "<dialogue>こんばんは</dialogue>",
    ]);
  });

  it("台詞の前に無い独りのしるしは捨てる", () => {
    const raw =
      "<action>鈴は笑った。</action>\n\n<tone>whisper</tone>\n\n<inner>（どうしよう）</inner>";
    expect(chunk(raw)).toEqual(["<action>鈴は笑った。</action>", "<inner>（どうしよう）</inner>"]);
  });

  it("描写の前のしるしは描写に付けず捨てる", () => {
    const raw = "<tone>joy</tone><action>跳ねる。</action>";
    expect(chunk(raw)).toEqual(["<action>跳ねる。</action>"]);
  });

  it("しるしを 10 個並べても、画面に出る塊にしるしだけの塊が無い", () => {
    const raw = `<response>${Array.from({ length: 10 }, (_, index) => `<tone>joy</tone><dialogue>${index}</dialogue>`).join("\n")}</response>`;
    const chunks = chunk(raw);
    expect(chunks).toHaveLength(10);
    for (const piece of chunks)
      expect(piece).toMatch(/^<tone>joy<\/tone><dialogue>\d<\/dialogue>$/);
  });
});
