import { describe, expect, it } from "vitest";

import { judgeChunk } from "./judge-chunk";
import { extractVoice } from "./voice-check";

describe("judgeChunk", () => {
  const voice = extractVoice("一人称: わたし");

  it("フレッシュな段落は ok（過去チャンクが空でも通る）", async () => {
    const result = await judgeChunk("<dialogue>今日はいい天気ね</dialogue>", {
      previousChunks: [],
      voice,
    });
    expect(result.ok).toBe(true);
    expect(result.reasons).toEqual([]);
  });

  it("直近20chunkと無関係な新規段落は、過去chunkがある状態でも ok", async () => {
    const previousChunks = [
      "<action>彼女が窓の外を見つめている。</action>",
      "<dialogue>おはよう</dialogue>",
    ];
    const result = await judgeChunk("<inner>（今日はどこに行こうかしら……）</inner>", {
      previousChunks,
      voice,
    });
    expect(result.ok).toBe(true);
    expect(result.reasons).toEqual([]);
  });

  it("反復・声・フォーマット・空文字が複合していると全部の理由を返す", async () => {
    const previousChunks = ["彼女はゆっくりと息を吐きながら目を閉じた。それから静かに囁いた。"];
    const text = "<narration>彼女はゆっくりと息を吐きながら目を閉じた。それから静かに囁いた。";
    const result = await judgeChunk(text, { previousChunks, voice });
    expect(result.ok).toBe(false);
    expect(result.reasons).toContain("repetition");
    expect(result.reasons).toContain("format");
  });

  it("シートに無い一人称を使うと voice 理由で ng", async () => {
    const result = await judgeChunk("<inner>私はどうすればいいの</inner>", {
      previousChunks: [],
      voice,
    });
    expect(result.ok).toBe(false);
    expect(result.reasons).toEqual(["voice"]);
  });

  it("タグを剥がして空なら empty 理由で ng", async () => {
    const result = await judgeChunk("<action>   </action>", {
      previousChunks: [],
      voice,
    });
    expect(result.ok).toBe(false);
    expect(result.reasons).toEqual(["empty"]);
  });

  it("シートに無い二人称を dialogue で使うと voice 理由で ng", async () => {
    const voiceWithAddress = extractVoice("一人称: わたし\n二人称: あんた、きみ");
    const result = await judgeChunk("<dialogue>貴方が好き</dialogue>", {
      previousChunks: [],
      voice: voiceWithAddress,
    });
    expect(result.ok).toBe(false);
    expect(result.reasons).toEqual(["voice"]);
  });

  it("語尾の齟齬は warnings に載るだけで ok は落とさん", async () => {
    const voiceWithEndings = extractVoice("一人称: わたし\n語尾: 〜だわ、〜のよ");
    const result = await judgeChunk("<dialogue>そうですね</dialogue>", {
      previousChunks: [],
      voice: voiceWithEndings,
    });
    expect(result.ok).toBe(true);
    expect(result.warnings.length).toBeGreaterThan(0);
  });
});

// 2026-09-04 v2 arm の Sakura t6（CI 89426095）: わたし のシートで「僕」視点の <action> が
// judge を ok で通った。voice が reasons に入ることまで通す。
describe("judgeChunk: 一人称の反転（僕）を voice で落とす", () => {
  it("わたし のシートで <action> 内の 僕 は ng=voice", async () => {
    const voice = extractVoice("first_person: わたし\\naddress: あなた\\nforbidden_words: 僕、俺");
    const result = await judgeChunk("<action>彼女の体の熱が僕の体に伝わってくる</action>", {
      previousChunks: [],
      voice,
    });
    expect(result.ok).toBe(false);
    expect(result.reasons).toContain("voice");
  });
});

describe("judgeChunk: 相手の発言の書き写し", () => {
  const voice = { firstPerson: [], secondPerson: [], endings: [], tics: [] };
  const userText = "きみの手、冷たい。もっとこっち来て。首のとこ、ピアスが光ってる。";

  it("相手の発言を「…」と囁かれ、で丸ごと引いた塊は反復として落ちる", async () => {
    const text = `<action>「${userText}」と囁かれ、首に耳を押し当てる。</action>`;
    const result = await judgeChunk(text, { previousChunks: [], voice, userText });
    expect(result.ok).toBe(false);
    expect(result.reasons).toContain("repetition");
  });

  it("相手の発言に触れるだけの塊は通る", async () => {
    const text =
      "<action>冷たいと言われた手を、少し迷ってから相手の頬に当てる。ピアスが揺れて、耳の後ろがくすぐったい。</action>";
    expect((await judgeChunk(text, { previousChunks: [], voice, userText })).ok).toBe(true);
  });
});

describe("judgeChunk: inner の出力契約（1応答に1回・120字以内）", () => {
  const voice = { firstPerson: [], secondPerson: [], endings: [], tics: [] };
  const inner = (body: string) => `<inner>${body}</inner>`;

  it("このターン最初の inner で 120 字以内なら通る", async () => {
    const result = await judgeChunk(inner("わたし、もうだめ……"), {
      previousChunks: [],
      voice,
      priorInnerCount: 0,
    });
    expect(result.ok).toBe(true);
  });

  it("ターン内 2 個目の inner は format で ng（priorInnerCount=1）", async () => {
    const result = await judgeChunk(inner("（また頭の中が真っ白になる……）"), {
      previousChunks: [],
      voice,
      priorInnerCount: 1,
    });
    expect(result.ok).toBe(false);
    expect(result.reasons).toEqual(["format"]);
    expect(result.checks.format.reason).toContain("1 応答に 1 回");
  });

  it("120 字を超える inner は format で ng", async () => {
    const result = await judgeChunk(inner("あ".repeat(121)), {
      previousChunks: [],
      voice,
    });
    expect(result.ok).toBe(false);
    expect(result.reasons).toEqual(["format"]);
    expect(result.checks.format.reason).toContain("上限");
  });

  it("inner を含まん塊は priorInnerCount に関係なく通る", async () => {
    const result = await judgeChunk("<action>彼女が小さく頷いた。</action>", {
      previousChunks: [],
      voice,
      priorInnerCount: 1,
    });
    expect(result.ok).toBe(true);
  });
});

// #459: clef-2 の口調ゲートの配線。判定そのものは tone-check.test.ts で見るので、
// ここでは「規則を通った時だけ聞く・低得点で落ちる・落ちてもターンを止めん」だけを押さえる。
describe("judgeChunk: 口調ゲート（clef-2）の配線", () => {
  const voice = extractVoice("一人称: わたし");
  const passingText = "<dialogue>今日はいい天気ですね</dialogue>";

  const fakeAi =
    (
      score: number,
      calls: string[],
    ): ((model: string, inputs: Record<string, unknown>) => Promise<unknown>) =>
    (model) => {
      calls.push(model);
      return Promise.resolve({
        answers: { toneFit: { type: "score", score, confidence: 0.9 } },
        usage: { input_tokens: 100, output_tokens: 0 },
      });
    };

  it("規則を通って点が低いと tone 理由で落ちる", async () => {
    const calls: string[] = [];
    const result = await judgeChunk(
      passingText,
      { previousChunks: [], voice },
      { ai: fakeAi(0.2, calls) },
    );
    expect(calls).toHaveLength(1);
    expect(result.ok).toBe(false);
    expect(result.reasons).toEqual(["tone"]);
    expect(result.checks.tone?.score).toBeCloseTo(0.2);
  });

  it("規則を通って点が高ければ通る", async () => {
    const result = await judgeChunk(
      passingText,
      { previousChunks: [], voice },
      { ai: fakeAi(1.9, []) },
    );
    expect(result.ok).toBe(true);
    expect(result.reasons).toEqual([]);
  });

  it("規則で落ちる塊は clef-2 に聞かん（入力課金を無駄にせん）", async () => {
    const calls: string[] = [];
    const result = await judgeChunk(
      "<action>   </action>",
      { previousChunks: [], voice },
      { ai: fakeAi(0.1, calls) },
    );
    expect(result.reasons).toEqual(["empty"]);
    expect(calls).toHaveLength(0);
    expect(result.checks.tone).toBeUndefined();
  });

  it("clef-2 が投げてもターンを止めん（規則だけの判定へ落ち、warning に残る）", async () => {
    const throwing = (): Promise<unknown> => Promise.reject(new Error("model unavailable"));
    const result = await judgeChunk(passingText, { previousChunks: [], voice }, { ai: throwing });
    expect(result.ok).toBe(true);
    expect(result.checks.tone).toBeUndefined();
    // 無言で死ぬと機能が止まっとっても気づかんので、飛ばした事実は warning に残す決まり。
    expect(
      result.warnings.some((w) => w.includes("clef-2") && w.includes("model unavailable")),
    ).toBe(true);
  });

  it("ai の注入が無ければ従来どおり規則だけで tone は無い", async () => {
    const result = await judgeChunk(passingText, { previousChunks: [], voice });
    expect(result.ok).toBe(true);
    expect(result.checks.tone).toBeUndefined();
  });

  it("clef-2 が answers を返さん（拒否・形の変化）時も tone で落ちず規則だけの判定になり warning が1件残る", async () => {
    // 成人向け本文を clef-2 が拒否した時や応答の形が変わった時に、score=0 で tone 落ちすると
    // 再生成の予算を使い切って本文の塊が消える。例外と同じく規則だけの判定へ落ちる固定。
    const noAnswers = (): Promise<unknown> => Promise.resolve({ usage: { input_tokens: 100 } });
    const result = await judgeChunk(passingText, { previousChunks: [], voice }, { ai: noAnswers });
    expect(result.ok).toBe(true);
    expect(result.reasons).not.toContain("tone");
    expect(result.checks.tone).toBeUndefined();
    const toneWarnings = result.warnings.filter((w) => w.includes("clef-2"));
    expect(toneWarnings).toHaveLength(1);
    expect(toneWarnings[0]).toContain("score が無い");
  });
});

// RIT-70 NFR-2: 判定そのもの（judgeChunk）は 1 塊 50 ミリ秒以内。比較相手は FR-5 の上限どおり
// 48 個（お手本 4 + 前 6 ターン 24 + このターン 20）。CI は 4 コアを共用して時間が揺れるので
// 落とす閾値は 150 ミリ秒（50 の 3 倍）に置き、実測平均は出力に残す。
describe("judgeChunk の計測（NFR-2）", () => {
  it("48 個 × 400 字の比較相手に対して、1000 塊の判定の平均が 150ms を超えん", async () => {
    // 種を 1 に固定した乱数（内容が揺れて計測がぶれんよう）。
    let seed = 1;
    const rand = (): number => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 0x1_0000_0000;
    };
    const POOL =
      "あいうえおかきくけこさしすせそたちつてとなにぬねのはひふへほまみむめもやゆよらりるれろわをんアイウエオカキクケコサシスセソ山川田人口手足目心男女時事";
    // 句点で 40 字ごとに区切った文（40 字の節を並べる）。
    const body = (chars: number): string => {
      let out = "";
      while (out.length < chars) {
        let clause = "";
        for (let i = 0; i < 39; i += 1) clause += POOL[Math.floor(rand() * POOL.length)];
        out += `${clause}。`;
      }
      return out.slice(0, chars);
    };
    const previousChunks = Array.from({ length: 48 }, () => body(400));
    const userText = body(200);
    const voice = extractVoice("一人称: わたし");
    const judged = Array.from({ length: 1000 }, () => body(400));

    const started = performance.now();
    for (const text of judged) {
      await judgeChunk(text, { previousChunks, voice, userText });
    }
    const averageMs = (performance.now() - started) / judged.length;
    // no-console 回避で stdout 直書き（計測結果を CI ログへ残す）。
    process.stdout.write(
      `judgeChunk 1 塊あたり平均: ${averageMs.toFixed(3)}ms（n=${judged.length}, 閾値 150ms, 目標 50ms）\n`,
    );
    expect(averageMs).toBeLessThan(150);
  }, 300_000);
});

describe("judgeChunk: 声の調子のしるし（RIT-212）", () => {
  const voice = extractVoice("一人称: わたし");

  it("しるしが 3 ターン続けて同じでも repetition にならん", async () => {
    const previousChunks = [
      "<tone>whisper</tone><dialogue>ねえ、聞こえる？</dialogue>",
      "<tone>whisper</tone><dialogue>窓の外、雨が降ってきたね</dialogue>",
    ];
    const result = await judgeChunk(
      "<tone>whisper</tone><dialogue>明日は晴れるといいな</dialogue>",
      {
        previousChunks,
        voice,
      },
    );
    expect(result.reasons).not.toContain("repetition");
    expect(result.ok).toBe(true);
  });

  it("しるしを剥がした台詞が同じなら今までどおり repetition", async () => {
    const line = "今日はずっと一緒にいようね、約束だよ、絶対に離れないからね";
    const result = await judgeChunk(`<tone>joy</tone><dialogue>${line}</dialogue>`, {
      previousChunks: [`<tone>sorrow</tone><dialogue>${line}</dialogue>`],
      voice,
    });
    expect(result.reasons).toContain("repetition");
  });

  it("しるし付きの台詞は形の検査を通る", async () => {
    const result = await judgeChunk("<tone>甘え</tone><dialogue>ねえ</dialogue>", {
      previousChunks: [],
      voice,
    });
    expect(result.reasons).not.toContain("format");
  });
});
