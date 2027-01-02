import { describe, expect, it } from "vitest";

import { messageLayers } from "./message-layers";

describe("messageLayers の声の調子のしるし（RIT-212）", () => {
  it("<tone> の中身は層にならず、直後の台詞の層に tone として付く", () => {
    expect(messageLayers("<tone>sorrow</tone><dialogue>行っちゃうの？</dialogue>", false)).toEqual([
      { kind: "dialogue", text: "行っちゃうの？", tone: "sorrow" },
    ]);
  });

  it("返事の全体を包んでも、画面に出るのは台詞だけ", () => {
    const layers = messageLayers(
      "<response><action>鈴は身を寄せた。</action><tone>whisper</tone><dialogue>ここだけの話ね。</dialogue></response>",
      false,
    );
    expect(layers).toEqual([
      { kind: "action", text: "鈴は身を寄せた。" },
      { kind: "dialogue", text: "ここだけの話ね。", tone: "whisper" },
    ]);
  });

  it("6 語に無いしるしは画面に出ず、台詞の tone は normal", () => {
    const layers = messageLayers("<tone>甘え</tone><dialogue>ねえ</dialogue>", false);
    expect(layers).toEqual([{ kind: "dialogue", text: "ねえ", tone: "normal" }]);
  });

  it("札の無い地の台詞にもしるしが付く", () => {
    expect(messageLayers("<tone>joy</tone>やった！", false)).toEqual([
      { kind: "dialogue", text: "やった！", tone: "joy" },
    ]);
  });

  it("しるしの無い台詞には tone が付かん", () => {
    expect(messageLayers("<dialogue>おはよう</dialogue>", false)).toEqual([
      { kind: "dialogue", text: "おはよう" },
    ]);
  });

  it("しるしは直後の 1 つの台詞にだけ効く", () => {
    const layers = messageLayers(
      "<tone>anger</tone><dialogue>もう！</dialogue><dialogue>知らない</dialogue>",
      false,
    );
    expect(layers).toEqual([
      { kind: "dialogue", text: "もう！", tone: "anger" },
      { kind: "dialogue", text: "知らない" },
    ]);
  });

  it("しるしと台詞の間に描写が挟まったら、しるしは描写にも次の台詞にも付かん", () => {
    const layers = messageLayers(
      "<tone>fun</tone><action>跳ねる。</action><dialogue>ほら</dialogue>",
      false,
    );
    expect(layers).toEqual([
      { kind: "action", text: "跳ねる。" },
      { kind: "dialogue", text: "ほら" },
    ]);
  });

  it("流れている途中で <tone>whi まで来ても文に出ない", () => {
    expect(messageLayers("<action>近づく。</action><tone>whi", true)).toEqual([
      { kind: "action", text: "近づく。" },
    ]);
  });

  it("流れている途中で札の書きかけ（<to）も文に出ない", () => {
    expect(messageLayers("<action>近づく。</action><to", true)).toEqual([
      { kind: "action", text: "近づく。" },
    ]);
  });

  it("しるしを 10 個並べても画面の文に札の中身が 1 つも出ない", () => {
    const text = Array.from(
      { length: 10 },
      (_, index) => `<tone>whisper</tone><dialogue>台詞${index}</dialogue>`,
    ).join("");
    const layers = messageLayers(`<response>${text}</response>`, false);
    expect(layers).toHaveLength(10);
    for (const layer of layers) {
      expect(layer.text).not.toContain("whisper");
      expect(layer.tone).toBe("whisper");
    }
  });

  it("閉じていない <tone> の後に台詞が来ても、しるしの中身は画面に出ない", () => {
    expect(messageLayers("<tone>joy<dialogue>ね</dialogue>", false)).toEqual([
      { kind: "dialogue", text: "ね" },
    ]);
  });

  it("心の声の中に置かれたしるしは捨て、心の声を台詞にしない", () => {
    expect(messageLayers("<inner>C<tone>whisper</tone>D</inner>", false)).toEqual([
      { kind: "inner", text: "C" },
      { kind: "inner", text: "D" },
    ]);
  });

  it("心の声の終わりに置かれたしるしは、次の台詞へ持ち越さない", () => {
    expect(
      messageLayers("<inner>C<tone>whisper</tone></inner><dialogue>D</dialogue>", false),
    ).toEqual([
      { kind: "inner", text: "C" },
      { kind: "dialogue", text: "D" },
    ]);
  });
});

describe("messageLayers の台詞の頭の改行", () => {
  it("札の間の改行は次の台詞の頭に付けない（吹き出しの上に空行を出さない）", () => {
    expect(
      messageLayers(
        "<response><action>鈴は顔を上げた。</action>\n<dialogue>\n「ん。\nおかえり」</dialogue></response>",
        false,
      ),
    ).toEqual([
      { kind: "action", text: "鈴は顔を上げた。" },
      { kind: "dialogue", text: "「ん。\nおかえり」" },
    ]);
  });

  it("札の無い地の台詞は、行頭の字下げを残して空行だけ落とす", () => {
    expect(messageLayers("<action>頷く。</action>\n \n　うん。", false)[1]).toEqual({
      kind: "dialogue",
      text: "　うん。",
    });
  });
});
