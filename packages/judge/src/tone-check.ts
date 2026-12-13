import type { Voice } from "./voice-check";

// #459: 規則（ngram・voice・format・empty）を通った塊だけ、Workers AI の clef-2 に
// 「シートの口調にどれだけ合うか」を score 型で聞く。clef-2 は入力だけ課金で出力は無料、
// 応答は実測 200〜400ms 台（#459 のローカル比較・2026-12-12）で、高い生成モデルを
// 判定に呼ぶより桁違いに安く速い。
//
// 規約の確認（2026-12-12、PBI #459 の完了条件）:
// - Cloudflare Self-Serve Subscription Agreement 2.7 (Acceptable Use) が禁じるのは
//   違法コンテンツ・CSAM・マルウェア・フィッシング等で、適法な成人向けフィクションを
//   禁じる条項は無い（https://www.cloudflare.com/terms/ 本文を取得して確認）。
// - clef-2 は Cloudflare 自前のモデルでライセンスは Apache License 2.0
//   （https://huggingface.co/Cloudflare/clef-2/blob/main/LICENSE）。コンテンツ制限なし。
// - Service-Specific Terms (Developer Platform) の Workers AI 条項は第三者モデルの
//   利用条件遵守を求めるが、clef-2 は第三者モデルではなく Apache 2.0 が全て。
// - Workers AI は zero data retention（入力は判定だけに使われ残らない）。
// 以上から、この会話の本文を clef-2 の判定にかけてよいと判断した。

// judge パッケージは workers-types に依存せんので、Ai["run"] と同じ形だけをここで宣言する。
// 本番は束ね（env.AI）、ローカルの比較は cache に保存した応答を返す包み（bench の cacheAi）がこの形を満たす。
export type AiRun = (model: string, inputs: Record<string, unknown>) => Promise<unknown>;

export type ToneResult = {
  ok: boolean;
  // 確率加重のレベル index（0..2）。1.0 は「一部合っている」の位置。
  score: number;
  confidence: number;
  // 入力トークン数。出力は無料（0固定）なので費用の見積もりはこれだけで足りる。
  inputTokens: number;
  reason?: string;
};

// clef-2 の score 応答の形（実機応答 2026-12-12 に合わせる）。束ね経由・REST 経由とも
// 内側は { model, answers: { <名>: { type, score, legend, probabilities, confidence } }, usage }。
// probabilities はレベル index の文字列を鍵に持つオブジェクト。
type ClefScoreAnswer = {
  type?: string;
  score?: number;
  confidence?: number;
};

type ClefRunResult = {
  answers?: Record<string, ClefScoreAnswer>;
  usage?: { input_tokens?: number };
};

// 型アサーションは規約で禁じられとるので、受けた unknown は型述語で絞る
//（server の image-runware 等と同じ型）。
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const asClefRunResult = (value: unknown): ClefRunResult => {
  if (!isRecord(value)) return {};
  const answers: Record<string, ClefScoreAnswer> = {};
  if (isRecord(value.answers)) {
    for (const [name, answer] of Object.entries(value.answers)) {
      if (isRecord(answer)) {
        answers[name] = {
          ...(typeof answer.type === "string" ? { type: answer.type } : {}),
          ...(typeof answer.score === "number" ? { score: answer.score } : {}),
          ...(typeof answer.confidence === "number" ? { confidence: answer.confidence } : {}),
        };
      }
    }
  }
  return {
    answers,
    ...(isRecord(value.usage) && typeof value.usage.input_tokens === "number"
      ? { usage: { input_tokens: value.usage.input_tokens } }
      : {}),
  };
};

// 口調の判定に落ちる境。3 段（0: 合っとらん・1: 一部・2: 合っとる）の加重 index で、
// 1.0 未満は「一部」にも届かん＝半分以上ずれとると読む。厳しすぎると再生成の予算（1ターン3回）を
// 食い潰すので、緩すぎて意味をなさん値（0.5 付近）と厳しすぎる値（1.5 超）の間の初期値。
// 実測の分布は PBI #459 の比較表で確かめる。
export const DEFAULT_TONE_THRESHOLD = 1.0;

const MAX_STATE_CHARS = 4000;

const voiceLines = (voice: Voice, selfName?: string): string => {
  const lines: string[] = [];
  if (selfName) lines.push(`キャラ名: ${selfName}`);
  if (voice.firstPerson.length > 0) lines.push(`一人称: ${voice.firstPerson.join("・")}`);
  if (voice.endings.length > 0) lines.push(`語尾: ${voice.endings.join("・")}`);
  return lines.join("\n");
};

// clef-2 の呼び出しの締切。書き直しは min(30秒, 残り) で締切を守っとるのに判定だけ締切が
// 無いと、Workers AI が詰まった時にターンの締切を過ぎても待ち続ける。実測 200〜400ms 台の
// 応答に対して 2 秒は十分な余裕で、超えた時は throw して規則だけの判定へ落ちる。
const TONE_CHECK_DEADLINE_MS = 2000;

const withDeadline = <T>(promise: Promise<T>): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`clef-2 の応答が ${TONE_CHECK_DEADLINE_MS}ms を超えた`));
    }, TONE_CHECK_DEADLINE_MS);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });

export const toneCheck = async (
  text: string,
  sheet: string,
  voice: Voice,
  selfName: string | undefined,
  ai: AiRun,
  threshold: number = DEFAULT_TONE_THRESHOLD,
): Promise<ToneResult> => {
  // state は「キャラの口調の設定」と「判定する本文」の2部。シートは長いと入力費が嵩むので
  // 口調に関わる voice の抽出結果を先に置き、シート本体は上限で切る。
  const state = [
    "【キャラの口調の設定】",
    voiceLines(voice, selfName),
    "",
    "【キャラシート（抜粋）】",
    sheet.slice(0, MAX_STATE_CHARS),
    "",
    "【判定する本文】",
    text,
  ].join("\n");
  const raw = await withDeadline(
    ai("@cf/cloudflare/clef-2", {
      model: "clef-2",
      state,
      questions: {
        toneFit: {
          type: "score",
          instructions:
            // 態度のずれを明示せんと、語尾が丁寧なだけの高飛車な台詞を「合っとる」と返す
            // 取りこぼしが出た（#459 のローカル比較・2026-12-12）。
            "【判定する本文】は、【キャラの口調の設定】と【キャラシート】が示す話し方・語尾・一人称に加えて、キャラの性格・態度（内気・受け身・丁寧など）にどれだけ合っているか。意味の繰り返しや文章の良し悪しではなく口調と態度の合い方だけを見る。語尾が丁寧でも、内容がキャラの性格と逆（高飛車・命令調・相手を突き放す等）なら合っていないとする。",
          // score 型の段は criteria の配列で渡す（clef-2 の入力契約。levels ではない）。
          criteria: ["合っていない", "一部合っている", "合っている"],
        },
      },
    }),
  );
  const result = asClefRunResult(raw);
  const answer = result.answers?.toneFit;
  // 成人向けの本文を clef-2 が拒否して answers を返さん時や、応答の形が変わった時に
  // score=0 で落とすと、再生成の予算（1ターン3回）を使い切って本文の塊が消える。
  // 例外と同じ扱いにして judgeChunk の warning 経路（規則だけの判定）へ落とす。
  if (typeof answer?.score !== "number") {
    throw new Error("clef-2 の応答に toneFit の score が無い（拒否か形の変化）");
  }
  const score = answer.score;
  const confidence = typeof answer.confidence === "number" ? answer.confidence : 0;
  const inputTokens = result.usage?.input_tokens ?? 0;
  const ok = score >= threshold;
  return {
    ok,
    score,
    confidence,
    inputTokens,
    ...(ok ? {} : { reason: `口調の点 ${score.toFixed(2)} が境 ${threshold} に届かん` }),
  };
};
