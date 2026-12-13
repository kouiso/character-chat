import { describe, expect, it } from "vitest";

import { toneCheck, type AiRun } from "./tone-check";

// clef-2 応答の作り方。score・confidence は実機応答の形に合わせる。
const fakeAi =
  (score: number, confidence = 0.9): AiRun =>
  async (model, inputs) => {
    expect(model).toBe("@cf/cloudflare/clef-2");
    // 型アサーションは禁じられとるので、型述語で段階に絞る。
    const isRecord = (value: unknown): value is Record<string, unknown> =>
      typeof value === "object" && value !== null;
    if (!isRecord(inputs.questions)) throw new Error("questions が無い");
    const toneFit = inputs.questions.toneFit;
    if (!isRecord(toneFit)) throw new Error("toneFit が無い");
    expect(toneFit.type).toBe("score");
    return {
      answers: { toneFit: { type: "score", score, confidence } },
      usage: { input_tokens: 200, output_tokens: 0 },
    };
  };

const voice = { firstPerson: ["わたし"], secondPerson: [], endings: ["なの"], tics: [] };
const sheet = "一人称はわたし。語尾は「なの」。明るく世話焼きな性格。";

// 応答の形が壊れた時の fakeAi。answers を返さん（拒否）パターンと、score が数値でない
// パターンを作る。どちらも toneCheck は throw して規則だけの判定へ落ちる設計。
const brokenAi =
  (result: unknown): AiRun =>
  async () =>
    result;

describe("toneCheck", () => {
  it("点が境以上なら ok", async () => {
    const result = await toneCheck("わたし、嬉しいなの。", sheet, voice, "キャラ子", fakeAi(1.8));
    expect(result.ok).toBe(true);
    expect(result.score).toBeCloseTo(1.8);
  });

  it("点が境未満なら落ちて理由が付く", async () => {
    const result = await toneCheck("俺様、最強だぜ。", sheet, voice, "キャラ子", fakeAi(0.2));
    expect(result.ok).toBe(false);
    expect(result.reason).toContain("0.20");
  });

  it("点が境ちょうどなら ok（score === threshold）", async () => {
    const result = await toneCheck("わたし、嬉しいなの。", sheet, voice, "キャラ子", fakeAi(1.0));
    expect(result.ok).toBe(true);
    expect(result.score).toBeCloseTo(1.0);
  });

  it("境は toneThreshold で上書きできる", async () => {
    const result = await toneCheck(
      "わたし、嬉しいなの。",
      sheet,
      voice,
      "キャラ子",
      fakeAi(1.2),
      1.5,
    );
    expect(result.ok).toBe(false);
    expect(result.reason).toContain("1.5");
  });

  it("answers を返さん応答（拒否）は throw する", async () => {
    await expect(
      toneCheck(
        "わたし、嬉しいなの。",
        sheet,
        voice,
        "キャラ子",
        brokenAi({ usage: { input_tokens: 100 } }),
      ),
    ).rejects.toThrow("toneFit の score が無い");
  });

  it("score が数値でない応答（形の変化）は throw する", async () => {
    await expect(
      toneCheck(
        "わたし、嬉しいなの。",
        sheet,
        voice,
        "キャラ子",
        brokenAi({ answers: { toneFit: { type: "score", score: "1.5" } } }),
      ),
    ).rejects.toThrow("toneFit の score が無い");
  });
});
