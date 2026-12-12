import { describe, expect, it } from "vitest";

import { judgeChunk } from "./judge-chunk";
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
});

describe("judgeChunk: clef-2 による口調の判定 (#459)", () => {
  const passingText = "<dialogue>わたし、嬉しいなの。</dialogue>";

  it("規則を通った塊は ai があれば clef-2 に聞く。点が高ければ通る", async () => {
    const result = await judgeChunk(
      passingText,
      { previousChunks: [], voice, sheet },
      { ai: fakeAi(1.9) },
    );
    expect(result.ok).toBe(true);
    expect(result.checks.tone?.score).toBeCloseTo(1.9);
  });

  it("点が境未満なら tone で落ちる", async () => {
    const result = await judgeChunk(
      passingText,
      { previousChunks: [], voice, sheet },
      { ai: fakeAi(0.1) },
    );
    expect(result.ok).toBe(false);
    expect(result.reasons).toContain("tone");
  });

  it("規則で落ちる塊は clef-2 に聞かない", async () => {
    let called = 0;
    const countingAi: AiRun = async (model, inputs) => {
      called += 1;
      return fakeAi(2)(model, inputs);
    };
    // 反復で落ちる塊を使う（無タグ本文は format の契約違反にならんので）。
    const repeated = "<dialogue>わたし、嬉しいなの。</dialogue>";
    const result = await judgeChunk(
      repeated,
      { previousChunks: [repeated], voice, sheet },
      { ai: countingAi },
    );
    expect(result.ok).toBe(false);
    expect(result.reasons).not.toContain("tone");
    expect(called).toBe(0);
    expect(result.checks.tone).toBeUndefined();
  });

  it("ai が無ければ規則だけの今までどおりの判定", async () => {
    const result = await judgeChunk(passingText, { previousChunks: [], voice, sheet });
    expect(result.ok).toBe(true);
    expect(result.checks.tone).toBeUndefined();
  });
});
