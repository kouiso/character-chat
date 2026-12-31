import { describe, expect, it } from "vitest";

import { exemplarForPhase, targetCharsForPhase } from "./exemplars";
import { composeSystemPrompt as composeV0002 } from "./v0002";
import {
  composeSystemPrompt,
  emptyLedger,
  MAX_SYSTEM_CHARS,
  PROMPT_VERSION,
  TONE_FORMAT_LINE,
} from "./v0003";

const EXEMPLAR =
  "<response><action>頬を染めてこちらを見上げる</action><tone>normal</tone><dialogue>あ、あの…初めまして。</dialogue><inner>すごくどきどきしてる</inner></response>";

const input = {
  sheet: "一人称: わたし",
  name: "桜庭 さくら",
  ledger: emptyLedger(),
  phase: "conversation" as const,
  targetChars: 200,
  exemplar: EXEMPLAR,
};

// v0002 から増えた行だけを取り出す。足した文に振る舞いの指定が無い事を、シートや例示の
// 中身に左右されず確かめるため。
const addedLines = (): string[] => {
  const before = new Set(composeV0002(input).split("\n"));
  return composeSystemPrompt(input)
    .split("\n")
    .filter((line) => !before.has(line));
};

describe("composeSystemPrompt v0003（RIT-212 声の調子のしるし）", () => {
  it("PROMPT_VERSION が v0003", () => {
    expect(PROMPT_VERSION).toBe("v0003");
  });

  it("18 歳未満を出さない行が入る", () => {
    expect(composeSystemPrompt(input)).toContain("登場人物は 18 歳未満を出さん。");
  });

  it("出力形式の節に <tone> の置き方の 1 行が入る", () => {
    const system = composeSystemPrompt(input);
    expect(system).toContain(
      "各 <dialogue> の直前に <tone>…</tone> を 1 つ置いてよい。中身は normal・joy・anger・sorrow・fun・whisper のどれか 1 語。その台詞を言う声の調子を表す。",
    );
    const formatSection = system.slice(system.indexOf("【出力形式】"));
    expect(formatSection).toContain(TONE_FORMAT_LINE);
  });

  it("見本の行の台詞の前に <tone>normal</tone> が付く", () => {
    expect(composeSystemPrompt(input)).toContain(
      "</action><tone>normal</tone><dialogue>台詞</dialogue>",
    );
  });

  it("v0002 から増えるのは見本の差し替えと形の 1 行だけで、増えた字数は 150 字以内", () => {
    expect(addedLines()).toHaveLength(2);
    const growth = composeSystemPrompt(input).length - composeV0002(input).length;
    expect(growth).toBeGreaterThan(0);
    expect(growth).toBeLessThanOrEqual(150);
  });

  it("足した文に振る舞いの指定（どの調子を選べ）や同意の枠が無い", () => {
    const added = addedLines().join("\n");
    for (const word of [
      "ささやけ",
      "囁け",
      "甘え",
      "怒れ",
      "泣け",
      "場面では",
      "合意",
      "同意",
      "配慮",
    ]) {
      expect(added).not.toContain(word);
    }
  });

  it("実シート級の最悪形でも MAX_SYSTEM_CHARS に収まる", () => {
    const sheet = ("【キャラクター】" + "あ".repeat(1_400))
      .padEnd(1400, "。")
      .concat(
        "\n\n【プレイヤーへの約束】\nこの約束は【キャラクター性的特徴】より優先する。さくらは清楚で内気な二十歳。あなたという悪い男にナンパされ、言葉巧みに・執拗にアプローチされる。",
      );
    const worstUsedPhrases = Array.from(
      { length: 10 },
      (_, i) => `${"使い済みの言い回し".padEnd(23, "あ")}${i}`,
    );
    const worstVoice = {
      endings: ["〜です", "〜ですね", "〜かな", "〜だよ", "〜なの", "〜ますね"],
      tics: ["えへへ", "あの…", "ふふ", "その…", "ええと", "あのね"],
    };
    const phases = ["conversation", "intimate", "erotic", "climax", "afterglow"] as const;
    const povs = ["first", "second", "third"] as const;
    for (const phase of phases) {
      for (const pov of povs) {
        const system = composeSystemPrompt({
          sheet,
          name: "桜庭 さくら",
          ledger: emptyLedger(),
          phase,
          targetChars: targetCharsForPhase(phase),
          exemplar: exemplarForPhase(phase, pov),
          usedPhrases: worstUsedPhrases,
          voice: worstVoice,
          pov,
          foreshadowUnlock: true,
        });
        expect(system.length).toBeLessThanOrEqual(MAX_SYSTEM_CHARS);
      }
    }
  });
});

// 台帳の服は左が人でも物でもありうる（RIT-315）。名前を足したり値を直したりせず写す。
describe("場面台帳の服は書かれたまま指示文に出る", () => {
  const clothingLine = (clothing: Record<string, string>): string | undefined =>
    composeSystemPrompt({ ...input, ledger: { ...emptyLedger(), clothing } })
      .split("\n")
      .find((line) => line.startsWith("服:"));

  it("子が 1 人", () => {
    expect(clothingLine({ さくらのニット: "着ている" })).toBe("服: さくらのニット:着ている");
  });

  it("子が 2 人以上", () => {
    expect(clothingLine({ さくらのニット: "着ている", 鈴のコート: "脱いで椅子に掛けた" })).toBe(
      "服: さくらのニット:着ている、鈴のコート:脱いで椅子に掛けた",
    );
  });

  it("名前を書かない", () => {
    expect(
      clothingLine({ 黒いジャケット: "肩に掛けている", 白いシャツ: "着ている、袖をまくっている" }),
    ).toBe("服: 黒いジャケット:肩に掛けている、白いシャツ:着ている、袖をまくっている");
  });

  it("前の「誰:状態」の形の値", () => {
    expect(clothingLine({ さくら: "ニット" })).toBe("服: さくら:ニット");
  });
});
