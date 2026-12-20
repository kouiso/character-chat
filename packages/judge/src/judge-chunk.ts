import { emptyCheck, type EmptyResult } from "./empty-check";
import { formatCheck, type FormatResult } from "./format-check";
import { nearDuplicateCheck, type NearDuplicateResult } from "./near-duplicate-check";
import { ngramCheck, type NgramResult } from "./ngram-check";
import { stripToneTags } from "./tone";
import { toneCheck, type AiRun, type ToneResult } from "./tone-check";
import { voiceCheck, type Voice, type VoicePov, type VoiceResult } from "./voice-check";

export type JudgeReason = "repetition" | "voice" | "format" | "empty" | "tone";

export type JudgeResult = {
  ok: boolean;
  reasons: JudgeReason[];
  warnings: string[];
  checks: {
    ngram: NgramResult;
    nearDuplicate: NearDuplicateResult;
    voice: VoiceResult;
    format: FormatResult;
    empty: EmptyResult;
    // #459: 規則を通った塊だけ clef-2 に聞く口調の点。ai の注入が無い・規則で落ちた時は無い。
    tone?: ToneResult;
  };
};

export type JudgeContext = {
  previousChunks: string[];
  voice: Voice;
  // キャラ本人の名前。ナレーションで三人称の主語になっとったら voice で落とす。
  selfName?: string;
  // #347: 語りの視点。first 以外では名前を主語にした語りを voice で落とさん。
  pov?: VoicePov;
  // このターンの相手の発言。書き写し（「…」と囁かれ、で始める等）は反復として落とす。
  userText?: string;
  // このターンで既に受理した <inner> 塊の数。契約は 1 応答に 1 回なので、
  // 2 個目は format で落とす（プロンプト指示だけでは実測で複数個出る: RIT-19 findings）。
  priorInnerCount?: number;
  // #459: 口調の判定に使うキャラシート本文。voice の抽出だけでは崩れ方が読めん時の根拠。
  sheet?: string;
};

// #459: ai が無ければ規則だけの今までどおりの判定。比較（rule-only vs +clef-2）は
// ai の有無で並べられるよう、判定そのものは同じ入口に置く。
export type JudgeDeps = {
  ai?: AiRun;
  toneThreshold?: number;
};

// 出力契約「<inner> は 1 応答に 1 回だけ、120 字以内」。chunk はタグの塊単位なので
// 「ターン内 2 個目」は呼び手が priorInnerCount で渡す。ターン単位の判定は judge-turn が
// 読み取り専用なので、再生成で実際に止める機械的な場所はこの入口しか無い。
const MAX_INNER_CHARS = 120;
const INNER_BLOCK = /<inner>([\s\S]*?)<\/inner>/g;

const innerContractCheck = (text: string, priorInnerCount: number): FormatResult => {
  const innerBlocks = [...text.matchAll(INNER_BLOCK)];
  if (innerBlocks.length === 0) return { ok: true };
  if (innerBlocks.length + priorInnerCount > 1)
    return { ok: false, reason: "inner が 1 応答に 1 回の契約を超過" };
  const innerChars = innerBlocks.reduce((total, match) => total + match[1].length, 0);
  if (innerChars > MAX_INNER_CHARS)
    return { ok: false, reason: `inner が ${innerChars} 字（上限 ${MAX_INNER_CHARS}）` };
  return { ok: true };
};

// #459: 規則を通った塊だけ。落ちた塊を clef-2 に聞いても無駄なので、reasons が空の時だけ。
const judgeTone = async (
  text: string,
  ctx: JudgeContext,
  deps: JudgeDeps,
): Promise<{ tone?: ToneResult; error?: string }> => {
  if (!deps.ai) return {};
  try {
    return {
      tone: await toneCheck(
        text,
        ctx.sheet ?? "",
        ctx.voice,
        ctx.selfName,
        deps.ai,
        deps.toneThreshold,
      ),
    };
  } catch (error) {
    // 口調の判定は補助の網なので、clef-2 側の障害やモデル未対応でターンそのものを
    // 止めたら本末転倒。規則だけの判定へ落ちる。ただし無言で死ぬと、モデル名の誤りや
    // 束ねの欠落で機能が丸ごと止まっとっても誰も気づかん。warning へ残して見えるようにする。
    return { error: error instanceof Error ? error.message : String(error) };
  }
};

// 判定の結果を checks・reasons・warnings へ写す。分岐を1か所へ集めて judgeChunk 本体の
// complexity を上限内に保つ（v2 lint の上限は 10）。
const applyToneJudgment = (
  judged: { tone?: ToneResult; error?: string },
  checks: JudgeResult["checks"],
  reasons: JudgeReason[],
  warnings: string[],
): void => {
  if (judged.tone) {
    checks.tone = judged.tone;
    if (!judged.tone.ok) reasons.push("tone");
  }
  // 障害の文言は長くなり得るので畳む。中身は API の応答文で、利用者の本文は含まれん。
  if (judged.error) warnings.push(`tone: clef-2 の判定を飛ばした（${judged.error.slice(0, 120)}）`);
};

export const judgeChunk = async (
  text: string,
  ctx: JudgeContext,
  deps: JudgeDeps = {},
): Promise<JudgeResult> => {
  // 声の調子のしるし（RIT-212）は本文やない。毎ターン同じしるしが出ても繰り返しに数えんよう、
  // 形の検査のほかは剥がした文で見る。形の検査だけは札の開閉を見るので元の文を渡す。
  const body = stripToneTags(text);
  const previousChunks = ctx.previousChunks.map(stripToneTags);
  const corpus = ctx.userText ? [...previousChunks, ctx.userText] : previousChunks;
  const format = formatCheck(text);
  const checks: JudgeResult["checks"] = {
    ngram: ngramCheck(body, corpus),
    nearDuplicate: nearDuplicateCheck(body, corpus),
    voice: voiceCheck(body, ctx.voice, ctx.selfName, ctx.pov),
    format: format.ok ? innerContractCheck(body, ctx.priorInnerCount ?? 0) : format,
    empty: emptyCheck(body),
  };
  // 規則の理由は表で引く。分岐で書くと理由が増えるたびに complexity の上限へ頭をぶつける。
  const ruleReasons: [JudgeReason, boolean][] = [
    ["repetition", !checks.ngram.ok || !checks.nearDuplicate.ok],
    ["voice", !checks.voice.ok],
    ["format", !checks.format.ok],
    ["empty", !checks.empty.ok],
  ];
  const reasons = ruleReasons.filter(([, failed]) => failed).map(([reason]) => reason);
  const warnings: string[] = [];
  if (reasons.length === 0) {
    applyToneJudgment(await judgeTone(body, ctx, deps), checks, reasons, warnings);
  }
  // 語尾の齟齬は reasons に入れず再生成を強制せん（既存仕様どおり warning のまま）。
  if (checks.voice.endingsMismatch) warnings.push("voice: シートの語尾と合っとらん");
  return { ok: reasons.length === 0, reasons, warnings, checks };
};
