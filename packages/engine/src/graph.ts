// 1ターン分の LangGraph StateGraph。
// intake → ledger_update → retrieve → compose → generate(stream) → chunk → judge_chunk
//   →(ng かつ この chunk 自身が未再生成 かつ ターンの再生成予算あり) regenerate_chunk → judge_chunk
//   →(ok または この chunk の再生成予算を使い切った または ターンの再生成予算を使い切った)
//     emit →(次chunkあり) judge_chunk /（なし）persist → END
// 再生成の可否は chunk ごとの attempts で判定する（ターングローバルな真偽値やと、
// ターン内で最初に落ちた chunk 以外は再生成されんまま通ってまう）。
import { AIMessage, HumanMessage, SystemMessage, type BaseMessage } from "@langchain/core/messages";
import {
  END,
  MemorySaver,
  START,
  StateGraph,
  type BaseCheckpointSaver,
} from "@langchain/langgraph";
import { extractVoice, judgeChunk, splitChunks, type AiRun } from "@v2/judge";
import type { JudgeResult, Voice } from "@v2/judge";
import {
  BURST_MAX_BUBBLES,
  collectUsedPhrases,
  composeSystemPrompt,
  exemplarForPhase,
  targetCharsForPhase,
} from "@v2/prompt";

import {
  buildConversationContext,
  resolveContextBudget,
  type ContextBudget,
} from "./context-budget";
import { buildForeshadowBlock, parseUnlockIds, stripUnlockTags } from "./foreshadow";
import {
  measureContextUsage,
  packSummaries,
  PERSONA_BLOCK_HEADER,
  SUMMARY_BLOCK_HEADER,
} from "./prompt-layer-budget";
import {
  packMemoryContext,
  MEMORY_CONTEXT_HEADER,
  packDocumentContext,
  DOCUMENT_CONTEXT_HEADER,
  type MemoryContextEntry,
  type MemoryRetrievalResult,
} from "./memory-context";
import { hardRefusalDetect } from "./refusal-detect";
import { TurnState, type JudgedChunk, type TurnStateValue } from "./state";

import type {
  CharacterSheet,
  ComposedPrompt,
  ContextUsage,
  ForeshadowPromptContext,
  GenerationRecord,
  HistoryMessage,
  ModelAttempt,
  TurnEvent,
  TurnStore,
} from "./types";
import type {
  BaseChatModel,
  BaseChatModelCallOptions,
} from "@langchain/core/language_models/chat_models";
import type { AIMessageChunk } from "@langchain/core/messages";
import { chunkGapMs, chunkSendOffsets } from "@v2/db/chunk-schedule";
import type { StoredSummary, SummaryStore } from "@v2/db";
import type { NarrationPov, ScenePhase } from "@v2/prompt";

// chunk あたりの最大試行回数（初回1回 + 再生成1回）。
const MAX_ATTEMPTS_PER_CHUNK = 2;
// 1ターンで許す再生成の合計回数。病的な入力（chunk数が多く全部失敗する等）で
// 再生成が無限に積み重ならんための安全弁。
const MAX_REGENERATIONS_PER_TURN = 3;

// 書き直し 1 回の締切の上限。ターンの締切の残りとの小さい方を使う（RIT-70 FR-6）。
// 前はターンと同じ 120 秒を許しとって、1 塊の書き直しで画面が長く止まっとった。
const REGENERATE_DEADLINE_CAP_MS = 30_000;
// ターンの締切の残りがこれを割ったら書き直しのモデルを呼ばん。数ミリ秒で打ち切る
// 課金の呼び出しをせず、そのまま落ちた塊にする（未決 3 の既定値）。
const MIN_REGENERATE_REMAINING_MS = 5_000;

// 1 ターンの締切。2026-09-04 v2 arm（CI 89426095）で Sakura t6 が 1 ターン 63 分
// （latencyMs 3,807,055・43,204 字）書き続け、CI の 90 分がそこで尽きた。呼ぶ側は TurnInput.timeoutMs で
// 上書きできる（bench/script-run はキャラ残り予算との小さい方を渡す）。
export const DEFAULT_TURN_TIMEOUT_MS = 120_000;

// max_tokens の下限・上限。段の目安字数 × 2.5 をこの帯に丸める。
const MIN_MAX_TOKENS = 400;
const MAX_MAX_TOKENS = 1400;
// 目安字数 → max_tokens の倍率。日本語はこの系のモデルで 1〜2 字 ≒ 1 トークンと見とる（実測やのうて
// 前提。タグと <inner> の分を含めて目安の 2.5 倍あれば目安どおりの本文が切れずに収まる想定）。
const TOKENS_PER_TARGET_CHAR = 2.5;

export const maxTokensForTarget = (targetChars: number): number =>
  Math.min(
    MAX_MAX_TOKENS,
    Math.max(MIN_MAX_TOKENS, Math.ceil(targetChars * TOKENS_PER_TARGET_CHAR)),
  );

// 受け取った生の字数（タグ込み）の上限。max_tokens をモデル側が無視した時の 2 段目の網。
export const streamedCharCap = (targetChars: number): number => 2 * targetChars + 400;

// 呼び出しごとに maxTokens を渡すため、BaseChatModel の CallOptions を ChatOpenRouter と同じ
// フィールド名で広げとく（model インスタンスはターンをまたいで共有されるので、コンストラクタで
// 固定せず .stream() / .invoke() のオプションで段ごとに変える）。
export type TurnModelCallOptions = BaseChatModelCallOptions & {
  maxTokens?: number;
  stop?: string[];
  temperature?: number;
  topP?: number;
  frequencyPenalty?: number;
  presencePenalty?: number;
};
export type TurnModel = BaseChatModel<TurnModelCallOptions>;

export type SamplingOptions = Pick<
  TurnModelCallOptions,
  "temperature" | "topP" | "frequencyPenalty" | "presencePenalty"
>;

// 段ごとの sampling。2026-09-04 v2 arm（CI 33882378303）は何も渡さず OpenRouter 既定
// （temperature 1.0・penalty 0）で回り、同じ commit の 2 run で 11 字の応答と「彼女の胸は、少し……
// 動いている」を 10 回並べる応答が同居した。旧経路（functions/api/lib/route-context.ts の
// penaltyByPhase）は 0.7 / 0.9 と段ごとの penalty で回っとって、この壊れ方は出とらん。同じ値に揃える。
const PENALTY_BY_PHASE: Record<ScenePhase, { frequency: number; presence: number }> = {
  conversation: { frequency: 0.45, presence: 0.35 },
  intimate: { frequency: 0.35, presence: 0.4 },
  erotic: { frequency: 0.25, presence: 0.58 },
  climax: { frequency: 0.25, presence: 0.62 },
  afterglow: { frequency: 0.25, presence: 0.45 },
};

// 出力契約は <response> 1 個。deepseek-v3.2（CI 33940603591）は閉じた後に 2 個目の <response> を
// 続けて書き、盲検読解で「入れ子の <response> 内にほぼ同文」（表2#4・#2）として全ターン落ちた。
// 閉じタグで生成を止める（stop は request の stop に載る。閉じタグ自体は届かんので splitChunks が
// 剥がす）。
export const RESPONSE_STOP: string[] = ["</response>"];

// 本文（<action> と <dialogue> の中身）がこの割合に届かんターンは、続きを 1 回だけ書かせて足す。
// 2026-09-05 CI 33942086314: 下限を出力契約に書いても deepseek-v3.2 は 87〜370 字で止まる（目安 220〜550）。
// 旧経路の too_short continuation と同じ役。回数は 1 回。足した分も同じ判定器を通る。
// ベンチが summary-*.json に実効値を記録するので export する（記録が無いと
// トランスクリプトがどの閾値で撃たれたか後から辿れん）。
export const EXTEND_BELOW_RATIO = 0.8;
const MAX_EXTENSIONS_PER_TURN = 1;

const VISIBLE_TAG_PATTERN = /<(action|dialogue)>([\S\s]*?)<\/\1>/g;

export const visibleCharsOf = (raw: string): number => {
  let total = 0;
  for (const match of raw.matchAll(VISIBLE_TAG_PATTERN))
    total += match[2].replace(/\s+/g, "").length;
  return total;
};

export const needsExtension = (
  state: {
    raw: string;
    extended: number;
    generation: GenerationRecord | null;
    ledger: { phase: ScenePhase };
  },
  belowRatio: number = EXTEND_BELOW_RATIO,
  mechanicsPhase: ScenePhase = state.ledger.phase,
  // RIT-205: チャットモードの長さ倍率。needsExtension だけは createTurnGraph の外からも
  // 呼べるよう、deps 経由ではなく引数で受ける。
  charScale: number = 1,
): boolean =>
  state.raw.length > 0 &&
  !state.generation?.truncated &&
  state.extended < MAX_EXTENSIONS_PER_TURN &&
  visibleCharsOf(state.raw) < targetCharsForPhase(mechanicsPhase) * charScale * belowRatio;

export const samplingForPhase = (phase: ScenePhase): SamplingOptions => ({
  temperature: 0.7,
  topP: 0.9,
  frequencyPenalty: PENALTY_BY_PHASE[phase].frequency,
  presencePenalty: PENALTY_BY_PHASE[phase].presence,
});

// 直前 6 ターン分の自分の本文を反復判定の比較対象に入れる。2026-09-04 v2 arm run 2 の Downer t9 は
// t5 の <action> を一字一句写して配られた。判定器はターン内の塊しか見とらんかった（chunk ノードが
// chunks を毎ターン空に戻す）。
export const HISTORY_TURNS_FOR_REPETITION = 6;

// 返答の組み立ては model へ渡す履歴以外にも、反復判定（直前 6 ターンの assistant）と
// 資料検索（直近 4 行）へ同じ履歴を使う。保存は user/assistant を 1 batch で書くので、
// 生きた履歴 12 行あれば件数窓を小さく設定しても unlimited と同じ部品へ渡せる。
export const MIN_HISTORY_MESSAGES_FOR_CONTEXT_ASSEMBLY = HISTORY_TURNS_FOR_REPETITION * 2;

const previousTurnChunks = (history: HistoryMessage[]): string[] =>
  history
    .filter((message) => message.role === "assistant")
    .slice(-HISTORY_TURNS_FOR_REPETITION)
    .flatMap((message) => splitChunks(message.content));

type TruncatedBy = NonNullable<GenerationRecord["truncated"]>;

// 出力契約と同じ形（<response> で包む）でキャラの声を 1 例示す。action/inner は形を示すだけの
// 定型に留め、気分や態度を書かん（.claude/rules/no-injected-ai-filter.md: 消したら
// 振る舞いが変わる一文は入れん）。
const toLangchainMessages = (prompt: ComposedPrompt): BaseMessage[] => [
  new SystemMessage(prompt.system),
  ...prompt.messages.map((message) =>
    message.role === "user" ? new HumanMessage(message.content) : new AIMessage(message.content),
  ),
];

// OpenAI 系のモデルは content を文字列やのうて {type:"text", text} のブロック配列で返すことがある
// （2026-09-05 CI v2-arm gpt-5-mini: 20 ターン全部 visible=0 で、error も無し）。文字列のブロックだけ拾う。
const contentToText = (content: BaseMessage["content"]): string => {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((block) => {
      if (typeof block === "string") return block;
      if (block.type === "text" && "text" in block && typeof block.text === "string")
        return block.text;
      return "";
    })
    .join("");
};

// v2_generation.model に入れる名前。ChatOpenRouter は `model` フィールドにモデル ID を持つが
// BaseChatModel の型には無いので Reflect で読む。無いモデル（FakeListChatModel 等）は _llmType()。
const modelNameOf = (model: TurnModel): string => {
  const name = Reflect.get(model, "model");
  return typeof name === "string" && name.length > 0 ? name : model._llmType();
};

// RIT-102: 逃げ道チェーンの 1 候補。name は記録用（deps.models 未指定の単モデル経路は
// modelNameOf で埋める）。
export type ModelCandidate = { name: string; model: TurnModel };

// 拒否・AI 宣言などの断り文は冒頭に出るので、この字数まで溜めてから配信を始める。
// 先に流すと逃げ道へ切り替えた時に拒否文が本文へ残る。
const REFUSAL_SAFE_CHARS = 300;

// buffered writer が拒否を見つけた時に stream を中断して次候補へ進ませるための内部シグナル。
class RefusalSignal extends Error {
  constructor() {
    super("生成文の冒頭が拒否パターンに一致した");
    this.name = "RefusalSignal";
  }
}

// 締切で配信を始める前（溜め込みのまま）なら次の候補へ。配信済みの分は取り消せんので
// 従来どおり部分生成として採用する。
const classifyAttempt = (
  result: CappedStreamResult,
  caught: unknown,
  emitted: boolean,
): { kind: ModelAttempt["outcome"]; detail?: string } => {
  // 配信を始めた後は何が起きても取り消せんので、その試行を部分生成として採用する。
  // 逃げ道へ切り替えると配信済みの断片の後に別モデルの全文が続いて本文が壊れる。
  if (emitted)
    return {
      kind: "ok",
      detail: caught
        ? "配信後に例外が起きた"
        : result.truncated === "deadline"
          ? "配信後に締切を迎えた"
          : undefined,
    };
  if (caught instanceof RefusalSignal)
    return { kind: "refused", detail: "冒頭が拒否パターンに一致" };
  if (caught)
    return { kind: "error", detail: caught instanceof Error ? caught.message : String(caught) };
  if (result.truncated === "deadline")
    return { kind: "timeout", detail: "締切までに本文が揃わんかった" };
  if (result.error) return { kind: "error", detail: result.error };
  if (hardRefusalDetect(result.raw)) return { kind: "refused", detail: result.raw.slice(0, 80) };
  return { kind: "ok" };
};

// 逃げ道チェーンで採用されたモデル。ターン内の続き・書き直しはこれへ投げる。
const modelForTurn = (
  deps: Pick<TurnGraphDeps, "model" | "models">,
  state: { activeModelIndex: number },
): TurnModel => deps.models?.[state.activeModelIndex]?.model ?? deps.model;

// usage は最後の chunk にだけ載ることが多いので、出てきた最後の値を採る。
const usageOf = (piece: AIMessageChunk): GenerationRecord["usage"] => {
  const usage = piece.usage_metadata;
  if (!usage) return null;
  return {
    inputTokens: usage.input_tokens,
    outputTokens: usage.output_tokens,
    totalTokens: usage.total_tokens,
  };
};

// RIT-84 FR-2: 記憶検索の問いは「今回の発言」と「1 つ前の利用者の発言」を改行で
// つなぐ。合わせて 500 字を超える時は前の発言の先頭を削る（今回の発言は削らん）。
export const MEMORY_QUERY_MAX_CHARS = 500;
export const buildMemoryQuery = (userText: string, history: HistoryMessage[]): string => {
  const previous = history.filter((message) => message.role === "user").at(-1)?.content ?? "";
  if (previous === "") return userText;
  const room = MEMORY_QUERY_MAX_CHARS - userText.length - 1;
  if (room <= 0) return userText;
  return `${userText}\n${previous.slice(-room)}`;
};

export const buildLoreQuery = (userText: string, history: HistoryMessage[]): string =>
  [userText, ...history.slice(-4).map((message) => message.content)].join("\n");

export type TurnGraphDeps = {
  contextBudget?: Partial<ContextBudget>;
  // 記憶の取り出し（RIT-84）。束ねが無くても注入する（固定だけでも入るので）。
  retrieveMemories?: (conversationId: string, query: string) => Promise<MemoryRetrievalResult>;
  // 初手（履歴が空）の時だけ呼ばれる。同じキャラとの前の会話のおわりを返す。
  // 無ければ null。板 TalkFirst「前に話した子と、新しく話し始めた時」の文脈。
  retrieveContinuation?: (conversationId: string) => Promise<HistoryMessage[] | null>;
  // RIT-115: キャラの設定資料の検索。記憶とは別口（キャラごと・会話を跨ぐ）。
  retrieveDocuments?: (query: string) => Promise<MemoryContextEntry[]>;
  // #380: 登録語に当たったロアブック。文脈検索とは別口で、語が出た時だけ入る。
  retrieveLoreEntries?: (query: string) => Promise<MemoryContextEntry[]>;
  // #373: 会話へ結んだストーリーの伏線。beforeTurn はこれから生成するターンで、
  // 取り出し側はそのターンより前に解放された分だけを返す。未連携・0件でも空の context を返してよい。
  retrieveForeshadows?: (
    conversationId: string,
    beforeTurn: number,
  ) => Promise<ForeshadowPromptContext | null>;
  model: TurnModel;
  // RIT-102: 拒否・時間切れ・5xx で順に試す逃げ道チェーン。未指定時は model 1 本だけ。
  models?: ModelCandidate[];
  store: TurnStore;
  // 本文がこの割合に届かんターンだけ続きを書かせる。0 で無効（短い fixture で判定器だけを試すテスト用）。
  extendBelowRatio?: number;
  // 段分離アーム（2026-09-05 敵対レビュー R2-1）用。指定すると目安字数・penalty・extend の発火・max_tokens
  // だけをこの段の値にして、お手本と段名（内容側）は台帳の段のまま残す。本番では未指定。
  mechanicsPhase?: ScenePhase;
  // A3 再仕様腕用。プロンプトの字数下限（N字以上）だけを外す。本番では未指定。
  dropMinChars?: boolean;
  // 相手の動作を書かない反応専用契約（bench 検証用）
  soloReaction?: boolean;
  // RIT-205: チャットモードの長さ倍率。目安字数・extend 発火・max_tokens・受信キャップに
  // 同じ倍率を掛ける。1 が既定（quality=1.5 / light=0.6 など）。
  charScale?: number;
  // RIT-203: 文体スタイル（balanced は未指定）。出力形式の地の文/台詞の配分だけ変える。
  style?: "prose" | "dialogue";
  // #347: 語りの視点（first は未指定）。<action> の書き方だけ変える。
  pov?: NarrationPov;
  // #436: 返答スタイル「連続」（短い吹き出しを複数返す）。総字数の帯・続き生成の閾値は変えん。
  burst?: boolean;
  // RIT-30 ギャップ: キャラから見たユーザーの人物像。設定時だけコンテキスト 1 塊として
  // 履歴の直前へ差す（キャラの systemPrompt には混ぜん。保存プロンプト版も据え置き）。
  userPersona?: string;
  // 巻き取り要約（RIT-72）。compose は有効な要約だけを読んであらすじ塊へ入れる。
  // 要約の生成はグラフの外（ChatRoom の要約の係）が担うので、ここでは読むだけ。
  summaryStore?: SummaryStore;
  // 返事を実際に返した実行先（OpenRouter の provider）を生成 id から引く。
  // 実行先の記録は完了条件（RIT-100）なので本番では必ず注入する。失敗してもターンは潰さん
  // （その場合 provider は NULL で残り、照合クエリが未記録として拾える）。
  providerLookup?: (upstreamId: string) => Promise<string | null>;
  // /generation の索引は ~10s 遅れるので即時 lookup が外れた時に呼ぶ。呼び出し側は
  // waitUntil 等で数秒後に引き直し、行を UPDATE する。注入が無ければ未解決のまま残る。
  onProviderUnresolved?: (generationId: string, upstreamId: string) => void;
  checkpointer?: BaseCheckpointSaver;
  now?: () => number;
  id?: () => string;
  // RIT-83 「止める」の合図。立ったら呼び出し中のモデル要求を中断する（各所の締切器と連結）。
  signal?: AbortSignal;
  // 本文の token を受け取って逐次に見せる呼び出しか。省略は true（計測など従来どおり）。
  // false の呼び出し（アプリ）は塊の確定イベントだけを使い token を捨てるので、配信済みを
  // 理由に逃げ道へ切り替えんのは不要で、途中で切れた試行でも次の候補を試せる。
  streamsToCaller?: boolean;
  // #459: 規則を通った塊の口調を clef-2 に聞く束ね。無ければ規則だけの判定（今までどおり）。
  ai?: AiRun;
};

// 止めの合図を各呼び出しの締切 controller へ連結する。合図は 1 方向なので片側だけ。
const linkAbort = (controller: AbortController, signal?: AbortSignal): void => {
  if (!signal) return;
  if (signal.aborted) {
    controller.abort(signal.reason);
    return;
  }
  signal.addEventListener("abort", () => controller.abort(signal.reason), { once: true });
};

type CappedStreamResult = {
  raw: string;
  usage: GenerationRecord["usage"];
  truncated?: TruncatedBy;
  error?: string;
  // OpenRouter 側の生成 id（gen-…）。実行先の照合に使う（RIT-100）。
  upstreamId?: string;
};

const upstreamIdOf = (piece: { id?: unknown }): string | undefined =>
  typeof piece.id === "string" && piece.id.startsWith("gen-") ? piece.id : undefined;

// 締切と字数上限は同じ controller で request を止める（実モデルでは fetch が閉じる）。
// どちらで止めたかは abort の前に truncated へ書いてから abort する。generate ノードから
// 切り出したのは、ノード本体の分岐を減らして読めるようにするため。
const collectCappedStream = async (
  model: TurnModel,
  lcMessages: BaseMessage[],
  opts: {
    maxTokens: number;
    charCap: number;
    timeoutMs: number;
    sampling: SamplingOptions;
    writer: (event: TurnEvent) => void;
    signal?: AbortSignal;
  },
): Promise<CappedStreamResult> => {
  let raw = "";
  let usage: GenerationRecord["usage"] = null;
  let truncated: TruncatedBy | undefined;
  let error: string | undefined;
  let upstreamId: string | undefined;
  const controller = new AbortController();
  linkAbort(controller, opts.signal);
  const deadline = setTimeout(() => {
    truncated = "deadline";
    controller.abort(new Error(`1 ターンの締切 ${opts.timeoutMs}ms を超えた`));
  }, opts.timeoutMs);
  try {
    const stream = await model.stream(lcMessages, {
      ...opts.sampling,
      maxTokens: opts.maxTokens,
      stop: RESPONSE_STOP,
      signal: controller.signal,
    });
    for await (const piece of stream) {
      usage = usageOf(piece) ?? usage;
      // OpenRouter の chunk.id は生成 id（gen-…）。後で実行先を引く鍵になる。
      upstreamId = upstreamIdOf(piece) ?? upstreamId;
      const text = contentToText(piece.content);
      if (text.length === 0) continue;
      raw += text;
      opts.writer({ type: "token", text });
      if (raw.length > opts.charCap) {
        truncated = "chars";
        controller.abort(new Error(`受け取った字数が上限 ${opts.charCap} を超えた`));
        break;
      }
    }
  } catch (caught) {
    // 自分で abort した以外の例外はそのまま上へ（ネットワーク・鍵の失敗など）。
    if (!controller.signal.aborted) throw caught;
    if (raw.length === 0) {
      error = caught instanceof Error ? caught.message : String(caught);
      opts.writer({ type: "error", message: error });
    }
  } finally {
    clearTimeout(deadline);
  }
  return { raw, usage, truncated, error, upstreamId };
};

// token だけを溜めて、拒否パターンなら RefusalSignal、安全域を越えたら配信を始める writer。
// flush は採用が決まった試行の残りを流す。
// holdAll は逐次配信を受け取らん呼び出し用で、安全域を越えても配信せず採用まで溜め続ける
// （切り替えた時に捨てた試行の token が漏れんようにする）。
const refusalGuardedWriter = (
  writer: (event: TurnEvent) => void,
  holdAll: boolean,
): {
  writer: (event: TurnEvent) => void;
  emitted: () => boolean;
  flush: () => void;
} => {
  let held = "";
  let emitted = false;
  let passedSafe = false;
  return {
    emitted: () => passedSafe,
    flush: () => {
      if (held.length > 0) writer({ type: "token", text: held });
      held = "";
    },
    writer: (event) => {
      if (event.type !== "token") return;
      if (emitted) {
        writer(event);
        return;
      }
      held += event.text;
      if (passedSafe) return;
      // 20 字未満は文が揃う前の部分文字列なのでパターンを当てん
      // （短すぎる失速の判定は試行の最終結果にだけ効かせる）。
      if (held.length >= 20 && hardRefusalDetect(held)) throw new RefusalSignal();
      if (held.length >= REFUSAL_SAFE_CHARS) {
        passedSafe = true;
        if (holdAll) return;
        writer({ type: "token", text: held });
        held = "";
        emitted = true;
      }
    },
  };
};

// 途中で切れた試行を捨てて次の候補へ回してよい回数。候補ごとに締切が新しく始まるので、
// 回数に上限が無いと候補数 × 締切だけ待たされ、クライアントの諦め（300 秒）を越えうる。
// 1 回なら最悪でも締切 2 本分で収まる。
const MAX_CUT_OFF_FALLTHROUGHS = 1;

const isCutOff = (result: CappedStreamResult, caught: unknown): boolean =>
  caught !== undefined || result.truncated === "deadline";

const isCommitted = (
  passedSafe: boolean,
  streamsToCaller: boolean,
  attempt: { isLast: boolean; cutOff: boolean; priorCutOffs: number },
): boolean =>
  passedSafe &&
  (streamsToCaller ||
    attempt.isLast ||
    !attempt.cutOff ||
    attempt.priorCutOffs >= MAX_CUT_OFF_FALLTHROUGHS);

type CandidateOutcome = {
  raw: string;
  usage: GenerationRecord["usage"];
  truncated?: TruncatedBy;
  error?: string;
  winnerIndex: number;
  winnerUpstreamId?: string;
  attempts: ModelAttempt[];
};

// 拒否・時間切れ・障害で順に試す。採用できた時点で打ち切り、切り替え理由は attempts へ残る。
const runModelCandidates = async (
  candidates: ModelCandidate[],
  lcMessages: BaseMessage[],
  opts: {
    maxTokens: number;
    charCap: number;
    timeoutMs: number;
    sampling: SamplingOptions;
    writer: (event: TurnEvent) => void;
    signal?: AbortSignal;
    streamsToCaller: boolean;
  },
): Promise<CandidateOutcome> => {
  const attempts: ModelAttempt[] = [];
  const failed: CandidateOutcome = {
    raw: "",
    usage: null,
    winnerIndex: -1,
    attempts,
  };
  let cutOffFallthroughs = 0;
  for (const [index, candidate] of candidates.entries()) {
    const guard = refusalGuardedWriter(opts.writer, !opts.streamsToCaller);
    let result: CappedStreamResult;
    let caught: unknown;
    try {
      result = await collectCappedStream(candidate.model, lcMessages, {
        maxTokens: opts.maxTokens,
        charCap: opts.charCap,
        timeoutMs: opts.timeoutMs,
        sampling: opts.sampling,
        writer: guard.writer,
        signal: opts.signal,
      });
    } catch (thrown) {
      caught = thrown;
      result = { raw: "", usage: null };
    }
    // 配信を受け取る呼び出しでは配信済み = 取り消せん。受け取らん呼び出しでは、最後の候補
    // 以外で切れた（締切・例外）試行だけ取り消せる扱いにして次の候補へ進める。
    const cutOff = isCutOff(result, caught);
    const committed = isCommitted(guard.emitted(), opts.streamsToCaller, {
      isLast: index === candidates.length - 1,
      cutOff,
      priorCutOffs: cutOffFallthroughs,
    });
    const outcome = classifyAttempt(result, caught, committed);
    if (guard.emitted() && !committed) cutOffFallthroughs += 1;
    attempts.push({
      model: candidate.name,
      outcome: outcome.kind,
      ...(outcome.detail ? { detail: outcome.detail } : {}),
    });
    // 時間切れが最後の候補で起きた時は、従来どおり部分生成をそのまま採用する
    // （拒否・例外は最後でも本文へ載せんので全滅扱い）。
    if (outcome.kind !== "ok" && !(outcome.kind === "timeout" && index === candidates.length - 1))
      continue;
    // 採用。溜まっとる分があれば流してから本文を確定する。
    guard.flush();
    // collectCappedStream の error イベントは guard に吸われとるので、
    // 採用した試行の分だけここで流し直す（締切0出力など失敗の案内が欠けんよう）。
    if (result.error) opts.writer({ type: "error", message: result.error });
    return {
      raw: result.raw,
      usage: result.usage,
      truncated: result.truncated,
      error: result.error,
      winnerIndex: index,
      winnerUpstreamId: result.upstreamId,
      attempts,
    };
  }
  return failed;
};

// 実行先の引き取りに失敗しても返事は残す。"unknown" で残った行は照合クエリで洗える。
// 未解決の時だけ onProviderUnresolved へ渡して遅延の引き直しに繋ぐ（RIT-100 の振る舞いを
// 複数候補の採用試行へも引き継ぐ）。
const resolveWinnerProvider = async (
  deps: Pick<TurnGraphDeps, "providerLookup" | "onProviderUnresolved">,
  generationId: string,
  upstreamId: string,
): Promise<string> => {
  const resolved = (await deps.providerLookup?.(upstreamId).catch(() => null)) ?? null;
  if (!resolved) deps.onProviderUnresolved?.(generationId, upstreamId);
  return resolved ?? "unknown";
};

// 試行の結果から保存用の生成レコードを組み立てる。全滅時は error イベントをここで流す。
const settleGeneration = async (
  deps: Pick<TurnGraphDeps, "providerLookup" | "onProviderUnresolved">,
  args: {
    generationId: string;
    prompt: ComposedPrompt;
    contextUsage: ContextUsage | null;
    candidates: ModelCandidate[];
    outcome: CandidateOutcome;
    timeoutMs: number;
    latencyMs: number;
    // RIT-84: 記憶の塊に実際に入った記憶と検索の終わり方の印（retrieve ノードの結果）。
    usedMemories?: GenerationRecord["usedMemories"];
    memoryRetrieval?: GenerationRecord["memoryRetrieval"] | null;
    emitError: (message: string) => void;
  },
): Promise<GenerationRecord> => {
  const { outcome } = args;
  const error = resolveOutcomeError(outcome, args.emitError);
  const provider = outcome.winnerUpstreamId
    ? await resolveWinnerProvider(deps, args.generationId, outcome.winnerUpstreamId)
    : null;
  return {
    generationId: args.generationId,
    model: args.candidates[Math.max(0, outcome.winnerIndex)].name,
    provider,
    upstreamId: outcome.winnerUpstreamId ?? null,
    promptVersion: args.prompt.version,
    systemPrompt: args.prompt.system,
    request: args.prompt.messages,
    rawOutput: outcome.raw,
    usage: outcome.usage,
    latencyMs: args.latencyMs,
    status: outcome.winnerIndex < 0 ? "error" : outcome.truncated ? "aborted" : "ok",
    ...(error ? { error } : {}),
    ...(outcome.truncated ? { truncated: outcome.truncated } : {}),
    attempts: outcome.attempts,
    timeoutMs: args.timeoutMs,
    // 層ごとの使用字数（RIT-71）。persist が context_usage_json へ書く。
    ...(args.contextUsage ? { contextUsage: args.contextUsage } : {}),
    // 記憶の使用記録と検索の印（RIT-84）。persist が v2_generation_memory・
    // v2_generation.memory_retrieval へ書く。取り出し未注入の時は undefined。
    ...(args.usedMemories !== undefined ? { usedMemories: args.usedMemories } : {}),
    ...(args.memoryRetrieval ? { memoryRetrieval: args.memoryRetrieval } : {}),
  };
};

// RIT-84 FR-9: 記憶 OFF・取り出し自体の未注入・束ね無しで固定も 0 件の時は隠す。
const hideMemoryBlock = (state: { memoryRetrieval: string | null; retrieved: readonly string[] }) =>
  state.memoryRetrieval === null ||
  state.memoryRetrieval === "off" ||
  (state.memoryRetrieval === "disabled" && state.retrieved.length === 0);

// unlock を受け付けるのは、そのターンの指示文へ渡した未解放の候補だけ。
// 未知・解放済みの識別子は生成の記録には残るが、状態の解放へは使わん。
const validForeshadowUnlockIds = (
  raw: string,
  context: ForeshadowPromptContext | null,
): string[] => {
  const candidateIds = new Set((context?.candidates ?? []).map((entry) => entry.id));
  return parseUnlockIds(raw).filter((unlockId) => candidateIds.has(unlockId));
};

// compose ノードの層ブロック組み立て。要約・記憶・資料・伏線・人物像の5層を決めて返す。
const buildContextBlocks = async (
  state: {
    conversationId: string;
    turn: number;
    memoryRetrieval: string | null;
    retrieved: readonly string[];
    retrievedDocuments: readonly string[];
    foreshadowContext: ForeshadowPromptContext | null;
  },
  deps: TurnGraphDeps,
  budget: { summaryCharacters: number },
) => {
  // 窓の外に出た分は要約が代わりに乗る（RIT-72）。あらすじ層の上限は
  // V2_SUMMARY_CHARACTERS（既定 2,500 字・RIT-71）。溢れる時は古い level 1 から外す。
  // 再生成では対象ターン以降を覆う要約は入れん。置き換えられる未来の出来事を
  // 書き直しの材料にすると、消えるはずの枝の内容が新しい本文へ漏れる。
  // ターン番号での絞り込みは visibleSummaries より先に掛ける。先に最新
  // level 2 を選ぶと、未来の要約が有効な過去の要約を隠して全部落ちることがある。
  const summaries = deps.summaryStore
    ? visibleSummaries(
        (await deps.summaryStore.listActive(state.conversationId)).filter(
          (entry) => entry.toTurn < state.turn,
        ),
      )
    : [];
  const packedSummaries = packSummaries(summaries, budget.summaryCharacters);
  const summaryBlock =
    packedSummaries.length > 0 ? SUMMARY_BLOCK_HEADER + packedSummaries.join("\n") : null;
  // RIT-84 FR-9: 記憶 OFF・取り出し自体の未注入・束ね無しで固定も 0 件の時は
  // 記憶の塊を出さん。それ以外は 0 件でも「該当する記憶はありません。」を出す。
  const memoryBlock = hideMemoryBlock(state)
    ? null
    : MEMORY_CONTEXT_HEADER + (state.retrieved.join("\n") || "該当する記憶はありません。");
  // 設定資料は記憶の後ろ。資料が無い時はメッセージ自体を出さん（空約束を書かん）。
  const documentsBlock =
    (deps.retrieveDocuments || deps.retrieveLoreEntries) && state.retrievedDocuments.length > 0
      ? DOCUMENT_CONTEXT_HEADER + state.retrievedDocuments.join("\n")
      : null;
  // ユーザーの人物像は会話履歴の直前。記憶や資料より新しい指示として読ませる。
  const foreshadowBlock = buildForeshadowBlock(state.foreshadowContext);
  const personaBlock = deps.userPersona ? PERSONA_BLOCK_HEADER + deps.userPersona : null;
  return { summaryBlock, memoryBlock, documentsBlock, foreshadowBlock, personaBlock };
};

// 全滅時は error イベントをここで流し、保存用の error 文字列を返す。
const resolveOutcomeError = (outcome: CandidateOutcome, emitError: (message: string) => void) => {
  if (outcome.winnerIndex >= 0) return outcome.error;
  const error = `全モデルで生成に失敗した: ${outcome.attempts.map((a) => `${a.model}=${a.outcome}`).join(" → ")}`;
  emitError(error);
  return error;
};

// 作り話防止が本質の指示（壊しにいく確かめ: 要約に無い作り話が混ざらんか）。
// RIT-99: ベンチの偽チャットが呼び出し種別を識別するため export する。
export const SUMMARIZE_LEVEL1_INSTRUCTION =
  "これはキャラクターチャットの会話の一部。後のターンで参照するため、起きた出来事・約束・感情の変化・大事な設定を失わんよう簡潔に要約せよ。書かれとらん事実や推測は足すな。";
export const SUMMARIZE_LEVEL2_INSTRUCTION =
  "これは会話の部分要約の集まり。全体の流れが分かる一段上の要約にまとめ直せ。書かれとらん事実や推測は足すな。";

// 画面側へ戻す要約の選び方（RIT-72 FR-3）: 最新の有効な level 2 と、それが届いとらん
// 範囲の level 1 を時系列で。「後」とは level 1 の to_turn が level 2 の to_turn の先へ
// 出るもの。範囲がまたがる level 1 が在っても外さん（外すと先側に隙間が開く・FR-9）。
// 伏せ直し待ち（redact_pending）は出さん — 消した記憶が残っとる可能性がある（RIT-94）。
export const visibleSummaries = (list: StoredSummary[]): StoredSummary[] => {
  const visible = list.filter((entry) => !entry.redactPending);
  const level2Covered = Math.max(0, ...visible.filter((s) => s.level === 2).map((s) => s.toTurn));
  const latest2 = visible.filter((s) => s.level === 2 && s.toTurn === level2Covered).at(-1);
  const tail = visible
    .filter((s) => s.level === 1 && s.toTurn > level2Covered)
    .sort((a, b) => a.fromTurn - b.fromTurn);
  return [...(latest2 ? [latest2] : []), ...tail];
};

const regenerateWithDeadline = async (
  model: TurnModel,
  lcMessages: BaseMessage[],
  opts: {
    maxTokens: number;
    timeoutMs: number;
    sampling: SamplingOptions;
    // 外から来た止める合図（RIT-83 が部屋から TurnInput.signal として通す）。
    signal?: AbortSignal;
  },
): Promise<string> => {
  const controller = new AbortController();
  // 外の合図もモデル呼び出しへ伝えるため、自分の締切の合図へ畳み込む。
  // 名前付きにしとるのは finally で外すため（呼び捨ての listener は外側の合図に残る）。
  const onOuterAbort = () => controller.abort(opts.signal?.reason);
  if (opts.signal?.aborted) onOuterAbort();
  else opts.signal?.addEventListener("abort", onOuterAbort, { once: true });
  const deadline = setTimeout(
    () => controller.abort(new Error(`書き直しの締切 ${opts.timeoutMs}ms を超えた`)),
    opts.timeoutMs,
  );
  try {
    // stop は載せん。書き直しと続きは <response> で包まん塊を返す約束なので要らんし、
    // FakeListChatModel は stop を渡すと stop 文字列そのものを返す（テストが全部それに引っかかる）。
    const result = await model.invoke(lcMessages, {
      ...opts.sampling,
      maxTokens: opts.maxTokens,
      signal: controller.signal,
    });
    return contentToText(result.content);
  } catch (caught) {
    // 外の合図由来の中断は書き直しの失敗扱いにせん（FR-10）。畳み込みで
    // controller も落ちとるので、先に外の合図を見んと締切切れと区別がつかん。
    if (opts.signal?.aborted) throw caught;
    // 自分で切った締切だけ空文に写す。それ以外（鍵・ネットワーク）はそのまま上へ。
    if (controller.signal.aborted) return "";
    throw caught;
  } finally {
    clearTimeout(deadline);
    opts.signal?.removeEventListener("abort", onOuterAbort);
  }
};

// 連続の通数の上限はプロンプトの頼みだけでは破られる。費用に直結するので、超えた吹き出し
// 以降は配らず保存もせん（先頭から数え、地の文の塊は数えん）。
const capBurstBubbles = (chunks: string[], burst?: boolean): string[] => {
  if (!burst) return chunks;
  let bubbles = 0;
  const kept: string[] = [];
  for (const text of chunks) {
    if (isDialogueChunk(text)) {
      bubbles += 1;
      if (bubbles > BURST_MAX_BUBBLES) break;
    }
    kept.push(text);
  }
  return kept;
};

// 書き直しの結果は trim されず先頭に改行が付きうる。初期分割（trim 済み）と同じ分類にそろえる。
const isDialogueChunk = (text: string): boolean => text.trimStart().startsWith("<dialogue>");

// index の塊が台詞で、手前の台詞（判定で落ちた物も含む）が既に上限に達しているか。chunk ノードの
// 数え方と同じにして、判定で落ちた台詞も枠を使う。
const overBurstCap = (chunks: JudgedChunk[], index: number): boolean =>
  isDialogueChunk(chunks[index].text) &&
  chunks.slice(0, index).filter((item) => isDialogueChunk(item.text)).length >= BURST_MAX_BUBBLES;

// 画面に出ることが決まった塊（seq < cursor かつ判定通過）の本文。繰り返し判定の比較相手と
// 書き直しの「ここまでの本文」の両方で使う。判定で落ちた塊は画面に出とらんので入れん
// （FR-5: 出とらん文を繰り返しと数えんし、モデルにも出とらん文の続きを書かせん）。
const acceptedChunkTexts = (state: { cursor: number; chunks: JudgedChunk[] }): string[] =>
  state.chunks
    .filter((chunkItem) => chunkItem.seq < state.cursor && chunkItem.judge.ok)
    .map((chunkItem) => chunkItem.text);

// 書き直しに使えるターン締切の残り（ms）。generate に入った時からの経過を引くので、
// 生成に 100 秒掛かった後なら残りは 20 秒しか無い（FR-6）。turnStartedAt が無い
// （generate 未到達）なら残りいっぱいと見なす。
const turnRemainingMs = (
  state: { timeoutMs: number | null; turnStartedAt: number | null },
  now: () => number,
): number =>
  state.turnStartedAt === null
    ? Number.POSITIVE_INFINITY
    : (state.timeoutMs ?? DEFAULT_TURN_TIMEOUT_MS) - (now() - state.turnStartedAt);

// voice 理由の書き直しの行（FR-4 の表）。キャラ設定に無い枠は足さん（FR-9）。
const regenVoiceLines = (
  voiceCheck: JudgeResult["checks"]["voice"],
  voice: Voice,
  selfName: string,
): string[] => {
  const lines: string[] = [];
  if (voiceCheck.forbiddenPronoun)
    lines.push(
      `一人称は「${voice.firstPerson.join("、")}」だけを使う。「${voiceCheck.forbiddenPronoun}」は使わん。`,
    );
  if (voiceCheck.forbiddenAddress)
    lines.push(
      // キャラ専用の呼び方がある時は、指示文の「ユーザーの呼び方」節と同じ呼び方を指す。
      // 口調欄の二人称だけを挙げると、同じ依頼の中で指示が食い違う。
      voice.userCallName
        ? `相手の呼び方は「${voice.userCallName}」を使う。「${voiceCheck.forbiddenAddress}」は${
            // 禁止語が呼び方の一部（太郎君の「君」）なら、名前の中の出現まで禁じる文にしない。
            voice.userCallName.includes(voiceCheck.forbiddenAddress)
              ? "「" + voice.userCallName + "」の中以外では"
              : ""
          }使わん。`
        : `相手の呼び方は「${voice.secondPerson.join("、")}」だけを使う。「${voiceCheck.forbiddenAddress}」は使わん。`,
    );
  if (voiceCheck.thirdPersonSelf)
    lines.push(`地の文で自分の名前「${selfName}」を主語にせん。自分の目から書く。`);
  return lines;
};

// 落ちた理由ごとの書き直しの行。理由が 2 つ以上なら表の順（repetition → voice → format →
// empty）に全部並べる（FR-4）。repetition 行は落ちた句を名指しして言い換え自体を禁じる
// （2026-09-15 実測: 「別の言い方」頼みは場面を進めず同じ動作の言い換えを産んだ）。
export const regenReasonLines = (judge: JudgeResult, voice: Voice, selfName: string): string[] => {
  const lines: string[] = [];
  if (judge.reasons.includes("repetition")) {
    const matched = [
      ...judge.checks.ngram.matchedPhrases,
      ...judge.checks.nearDuplicate.matches.map((match) => match.sentence),
    ];
    lines.push(
      matched.length > 0
        ? `次の句は前の段落や例示と同じ言い回しになっとる: ${matched.map((phrase) => `「${phrase}」`).join("")}。この句は使わん。前の段落の動作や感覚を言い換えるのも禁止。その場面でまだ書いとらん新しい出来事か動作を一つだけ書け。`
        : "前の段落と同じ動作を言い換えん。その場面でまだ書いとらん新しい出来事か動作を一つだけ書け。",
    );
  }
  if (judge.reasons.includes("voice"))
    lines.push(...regenVoiceLines(judge.checks.voice, voice, selfName));
  if (judge.reasons.includes("format"))
    lines.push(
      "タグは <action>・<dialogue>・<inner> だけを使い、開いたら閉じる。Markdown の記号・コードの囲み・話者の札は書かん。<inner> は 1 返事に 1 回・120 字以内。",
    );
  if (judge.reasons.includes("tone"))
    lines.push(
      // clef-2 が落とすのは態度のずれ（内気なキャラの高飛車な台詞など）が中心なので、
      // 語尾だけでなく性格・態度にも触れる。触れんと書き直しが語尾の修正に止まって外れる。
      "口調がキャラのシートと合っとらん。シートの語尾・一人称・話し方と、キャラの性格・態度（内気・受け身・丁寧など）のまま書け。キャラに無い喋り方や、性格と逆の態度（高飛車・命令調など）を取らせるな。",
    );
  if (judge.reasons.includes("empty")) lines.push("空にせず、この段落を書く。");
  return lines;
};

// 検索の段の本体。ノードの器から切り出して複雑さの上限（oxlint）を守る。
const runRetrieve = async (
  deps: TurnGraphDeps,
  retrieveForeshadows: NonNullable<TurnGraphDeps["retrieveForeshadows"]>,
  state: TurnStateValue,
) => {
  const memory = await deps.retrieveMemories?.(
    state.conversationId,
    buildMemoryQuery(state.userText, state.history),
  );
  const packed = packMemoryContext(memory?.entries ?? []);
  return {
    retrieved: packed.lines,
    // 指示文へ入った分だけ使った記憶として persist へ渡す（枠から溢れた分は「使った」に数えん）。
    retrievedMemories: packed.used,
    // 検索の終わり方の印（RIT-84）。取り出しの注入が無い時は null のまま。
    memoryRetrieval: memory?.status ?? null,
    retrievedDocuments: await retrieveDocContext(deps, state.userText, state.history),
    foreshadowContext: await retrieveForeshadows(state.conversationId, state.turn),
    // 初手だけ。履歴があるターンでは前の会話は混ぜん（会話はもう自分の流れを持っとる）。
    continuationTail: await retrieveContinuationTail(
      deps,
      state.conversationId,
      state.history.length,
    ),
  };
};

// キャラの設定資料とロアブックの検索を1つの文脈へ束ねる。複雑さの上限の切り分け。
const retrieveDocContext = async (
  deps: TurnGraphDeps,
  userText: string,
  history: HistoryMessage[],
) =>
  packDocumentContext([
    ...((await deps.retrieveLoreEntries?.(buildLoreQuery(userText, history))) ?? []),
    ...((await deps.retrieveDocuments?.(userText)) ?? []),
  ]);

// 初手（履歴が空）だけ前の会話のおわりを返す。複雑さの上限の切り分け。
const retrieveContinuationTail = async (
  deps: TurnGraphDeps,
  conversationId: string,
  historyLength: number,
) => (historyLength === 0 ? ((await deps.retrieveContinuation?.(conversationId)) ?? []) : []);

export const createTurnGraph = (deps: TurnGraphDeps) => {
  const id = deps.id ?? (() => crypto.randomUUID());
  const now = deps.now ?? (() => Date.now());
  const modelName = modelNameOf(deps.model);
  // 伏線の取り出しが無い bench の素の fixture では、伏線なしとして進める。
  const retrieveForeshadows = deps.retrieveForeshadows ?? (async () => null);
  // RIT-205: 目安字数へモード倍率を掛ける。下限 200 字（それ未満はXML枠の下書きにすら足りん）。
  const scaledTargetChars = (phase: ScenePhase): number =>
    Math.max(200, Math.round(targetCharsForPhase(phase) * (deps.charScale ?? 1)));
  const mechanics = (state: { ledger: { phase: ScenePhase } }): ScenePhase =>
    deps.mechanicsPhase ?? state.ledger.phase;

  return (
    new StateGraph(TurnState)
      .addNode("intake", async (state) => {
        const loaded = await deps.store.load(state.conversationId);
        return { history: loaded.history, ledger: loaded.ledger, turn: loaded.turn };
      })
      .addNode("ledger_update", (state) => {
        const label = state.userText.slice(0, 60);
        const lastEvents = [...state.ledger.lastEvents, label].slice(-5);
        const phase = state.phase ?? state.ledger.phase;
        return { ledger: { ...state.ledger, lastEvents, phase } };
      })
      .addNode("retrieve", (state) => runRetrieve(deps, retrieveForeshadows, state))
      .addNode("compose", async (state) => {
        const voice = extractVoice(state.character.systemPrompt);
        const system = composeSystemPrompt({
          sheet: state.character.systemPrompt,
          name: state.character.name,
          ledger: state.ledger,
          phase: state.ledger.phase,
          targetChars: scaledTargetChars(mechanics(state)),
          exemplar: exemplarForPhase(state.ledger.phase, deps.pov),
          // 直前 6 ターンで使った言い回しを名指しして、語の使い回しを生成の前に止める。
          usedPhrases: collectUsedPhrases(
            state.history
              .filter((message) => message.role === "assistant")
              .slice(-HISTORY_TURNS_FOR_REPETITION)
              .map((message) => message.content),
          ),
          voice: { endings: voice.endings, tics: voice.tics },
          dropMinChars: deps.dropMinChars,
          style: deps.style,
          pov: deps.pov,
          burst: deps.burst,
          soloReaction: deps.soloReaction,
          foreshadowUnlock: (state.foreshadowContext?.candidates.length ?? 0) > 0,
        });
        // 初手で前の会話がある時は、そのおわりを履歴として文脈へ乗せる。
        // キャラから見て「ゆうべのつづき」は時が経った同じ関係の続きなので、
        // 特別な層を設けず履歴の一部として扱う方が生成の筋に素直。
        const historyForContext =
          state.history.length === 0 && state.continuationTail.length > 0
            ? state.continuationTail
            : state.history;
        const { messages, omittedMessages, oldestIncludedTurn } = buildConversationContext(
          historyForContext,
          state.userText,
          deps.contextBudget,
        );
        const budget = resolveContextBudget(deps.contextBudget);
        const { summaryBlock, memoryBlock, documentsBlock, foreshadowBlock, personaBlock } =
          await buildContextBlocks(state, deps, budget);
        const prompt: ComposedPrompt = {
          version: "v0002",
          system,
          messages: [
            ...[summaryBlock, memoryBlock, documentsBlock, foreshadowBlock, personaBlock]
              .filter((block): block is string => block !== null)
              .map((content) => ({ role: "user" as const, content })),
            ...messages,
          ],
        };
        // 層ごとの使用字数を測る。層の検査が抜けて合計を超えた時はここで決定的に失敗する。
        const contextUsage = measureContextUsage(prompt, {
          layers: {
            summary: summaryBlock,
            memory: memoryBlock,
            documents: documentsBlock,
            foreshadow: foreshadowBlock,
            persona: personaBlock,
          },
          budget,
          omittedHistoryMessages: omittedMessages,
          oldestIncludedTurn,
        });
        return { prompt, omittedHistoryMessages: omittedMessages, contextUsage };
      })
      .addNode("generate", async (state, runtime) => {
        if (!state.prompt) throw new Error("prompt が未生成のまま generate に到達した");
        const generationId = id();
        const lcMessages = toLangchainMessages(state.prompt);
        const targetChars = scaledTargetChars(mechanics(state));
        const maxTokens = maxTokensForTarget(targetChars);
        const charCap = streamedCharCap(targetChars);
        const timeoutMs = state.timeoutMs ?? DEFAULT_TURN_TIMEOUT_MS;
        const sampling = samplingForPhase(mechanics(state));
        // RIT-102: 拒否・時間切れ・障害で順に試す。切り替えた理由は attempts へ残る。
        const candidates: ModelCandidate[] = deps.models ?? [
          { name: modelName, model: deps.model },
        ];
        const startedAt = now();
        const outcome = await runModelCandidates(candidates, lcMessages, {
          maxTokens,
          charCap,
          timeoutMs,
          sampling,
          writer: (event) => runtime.writer(event),
          signal: deps.signal,
          streamsToCaller: deps.streamsToCaller ?? true,
        });
        const generation = await settleGeneration(deps, {
          generationId,
          prompt: state.prompt,
          contextUsage: state.contextUsage,
          candidates,
          outcome,
          timeoutMs,
          latencyMs: now() - startedAt,
          // 記憶の取り出し自体が走らんターン（未注入）は usedMemories ごと
          // 記録に残さん（GenerationRecord 両列とも未設定 = 旧形式のまま）。
          usedMemories: state.memoryRetrieval === null ? undefined : state.retrievedMemories,
          memoryRetrieval: state.memoryRetrieval,
          emitError: (message) => runtime.writer({ type: "error", message }),
        });
        // preExtendVisibleChars / preExtendRawLength は extend が raw を上書きする前の
        // 初回生成の寸法。発火の有無に関わらず毎ターンここで入れる（発火ターンだけ入れると
        // 「非発火」の対照セルが空になる = v15 の空セルバグの一層下）。
        return {
          raw: outcome.raw,
          generationId,
          generation,
          turnStartedAt: startedAt,
          activeModelIndex: Math.max(0, outcome.winnerIndex),
          extended: 0,
          preExtendVisibleChars: visibleCharsOf(outcome.raw),
          preExtendRawLength: outcome.raw.length,
        };
      })
      .addNode("extend", async (state) => {
        if (!state.prompt) throw new Error("prompt が未生成のまま extend に到達した");
        const targetChars = scaledTargetChars(mechanics(state));
        const instruction = [
          "ここまでの本文:",
          state.raw,
          "",
          `本文が ${targetChars} 字に足りん（今 ${visibleCharsOf(state.raw)} 字）。この続きとして、同じ場面を一段先へ進める <action> と <dialogue> を書き足す。ここまでの表現・出来事・台詞を繰り返さん。<response> で包まず、タグの塊だけを書く。`,
        ].join("\n");
        const lcMessages = [...toLangchainMessages(state.prompt), new HumanMessage(instruction)];
        const startedAt = now();
        const extension = await regenerateWithDeadline(modelForTurn(deps, state), lcMessages, {
          maxTokens: maxTokensForTarget(targetChars),
          timeoutMs: state.timeoutMs ?? DEFAULT_TURN_TIMEOUT_MS,
          sampling: samplingForPhase(mechanics(state)),
          signal: deps.signal,
        });
        const raw = extension.trim().length > 0 ? `${state.raw}\n${extension.trim()}` : state.raw;
        // 続きも同じ生成の一部として v2_generation に残す（latency は 2 回分の合計）。
        const generation = state.generation
          ? {
              ...state.generation,
              rawOutput: raw,
              latencyMs: state.generation.latencyMs + (now() - startedAt),
            }
          : state.generation;
        return { raw, generation, extended: state.extended + 1 };
      })
      .addNode("chunk", (state) => {
        // <unlock> は制御印なので画面へ出る塊へは残さん。rawOutput には残して監査できるようにする。
        const visibleRaw = stripUnlockTags(state.raw);
        const pendingChunks = capBurstBubbles(splitChunks(visibleRaw), deps.burst);
        const foreshadowUnlockIds = validForeshadowUnlockIds(state.raw, state.foreshadowContext);
        const preExtendVisibleRawLength = stripUnlockTags(
          state.raw.slice(0, state.preExtendRawLength),
        ).length;
        // extend は raw へ追記するだけなので、extend 前の塊は必ず seq 順の接頭辞になる。
        // 各塊の表示用 raw 内での開始位置を順に辿って、制御印を除いた extend 前の長さと比べる。
        // splitChunks はタグブロックの切り出しと trim をするので、塊本文は raw の
        // 部分文字列として見つかる。見つからんかった場合は境目を取り違えるより
        // extend 側（false）へ倒す。
        let searchFrom = 0;
        const pendingPreExtend = pendingChunks.map((text) => {
          const at = visibleRaw.indexOf(text, searchFrom);
          if (at === -1) return false;
          searchFrom = at + text.length;
          return at < preExtendVisibleRawLength;
        });
        // 穴あき配列を避けるため全 index を 1 で初期化しとく（regenerate_chunk が該当 index だけ 2 に上書き）。
        // chunks / regenerationCount も毎ターン空に戻す。checkpointer 付きで同じ thread_id を使うと
        // 前ターンの channel 値が残るので、リセットせんと前ターンの chunk が混ざり、
        // 再生成予算（1ターン MAX_REGENERATIONS_PER_TURN 回）が 2 ターン目以降ずっと使い切りになる。
        return {
          pendingChunks,
          pendingPreExtend,
          cursor: 0,
          attempts: pendingChunks.map(() => 1),
          dropped: [],
          chunks: [],
          regenerationCount: 0,
          foreshadowUnlockIds,
        };
      })
      .addNode("judge_chunk", async (state) => {
        const text = state.pendingChunks[state.cursor];
        const previousChunks = [
          // お手本はモデルが丸写しする（2026-09-04 v2 arm、絶頂ターンが EXEMPLAR_CLIMAX を逐語再現）。
          // 直前の塊と同じ扱いで比較対象に入れて、写したら反復として落とす。
          ...splitChunks(exemplarForPhase(state.ledger.phase, deps.pov)),
          ...previousTurnChunks(state.history),
          // FR-5: このターンで判定を通った塊の直近 20 個だけ。落ちた塊は画面に出とらんので
          // 比べる相手に入れん（前は chunks 全部を見とって、落ちた別の塊に似とるだけで
          // 次の塊が連鎖して落ちた）。書き直しの後はその塊自身の前の版を末尾に足す。
          ...acceptedChunkTexts(state).slice(-20),
          ...(state.chunks[state.cursor] ? [state.chunks[state.cursor].text] : []),
        ];
        const judge = await judgeChunk(
          text,
          {
            previousChunks,
            voice: extractVoice(state.character.systemPrompt),
            selfName: state.character.name,
            pov: deps.pov,
            userText: state.userText,
            // 受理済みの塊だけ数える。落とされた inner の前科で正規の 1 個目を塞がんよう。
            priorInnerCount: state.chunks.filter(
              (chunkItem) => chunkItem.judge.ok && /<inner>/.test(chunkItem.text),
            ).length,
            sheet: state.character.systemPrompt,
          },
          { ai: deps.ai },
        );
        const attempt = state.attempts[state.cursor] ?? 1;
        const chunks = [...state.chunks];
        const judged: JudgedChunk = {
          seq: state.cursor,
          text,
          judge,
          attempt,
          preExtend: state.pendingPreExtend[state.cursor] ?? false,
        };
        chunks[state.cursor] = judged;
        return { chunks };
      })
      .addNode("regenerate_chunk", async (state, runtime) => {
        if (!state.prompt) throw new Error("prompt が未生成のまま regenerate_chunk に到達した");
        // FR-5:「ここまでの本文」は画面に出ると決まった塊だけ。落ちた塊（どの版も）を
        // 繋ぐと、モデルは画面に出とらん文の続きとして書いてしまう。
        const before = acceptedChunkTexts(state).join("\n\n");
        // FR-4: 落ちた理由ごとに頼み方を変える。format・voice・empty では直し方を
        // 名指しせんと直らん（前はどの理由でも「新しい出来事を一つ書け」だけやった）。
        const judged = state.chunks[state.cursor]?.judge;
        const reasonLines = judged
          ? regenReasonLines(
              judged,
              extractVoice(state.character.systemPrompt),
              state.character.name,
            )
          : [];
        const instruction = [
          "ここまでの本文:",
          before,
          "",
          ...reasonLines,
          "次の段落だけ書き直す。",
        ].join("\n");
        const lcMessages = [...toLangchainMessages(state.prompt), new HumanMessage(instruction)];
        // FR-6: 1 段落の書き直しの締切は min(30秒, ターン締切の残り)。前はターンと同じ
        // 120 秒を許しとって、書き直しが締切の外で待ち続けた（2026-09-04 v2 arm run 2 の
        // Sakura t9 は締切 120 s のターンが 149 s かかった）。invoke は stream と違って
        // 受信字数の網が無いので max_tokens は据え置く。
        const regenOpts = {
          maxTokens: maxTokensForTarget(scaledTargetChars(mechanics(state))),
          timeoutMs: Math.min(REGENERATE_DEADLINE_CAP_MS, turnRemainingMs(state, now)),
          sampling: samplingForPhase(mechanics(state)),
          signal: runtime.signal,
        };
        let text: string;
        try {
          text = await regenerateWithDeadline(modelForTurn(deps, state), lcMessages, regenOpts);
        } catch (caught) {
          // FR-10: 外の止める合図が効いとる最中の例外はそのまま上へ（止めたターンは
          // 判定・配信・保存を続けん）。それ以外（締切・鍵・通信）は空文として判定に回し、
          // その塊だけを落とす。前は例外がターンごと潰してた。
          if (regenOpts.signal?.aborted) throw caught;
          text = "";
        }
        const pendingChunks = [...state.pendingChunks];
        // 書き直しの返事にも制御印が混ざることがある。最初の本文と同じく、
        // 画面へ出す塊へ入る前に剥がす。
        pendingChunks[state.cursor] = stripUnlockTags(text);
        const attempts = [...state.attempts];
        attempts[state.cursor] = (attempts[state.cursor] ?? 1) + 1;
        // 書き直しは最初の生成とは別の本文なので、ここで出た制御印も候補へ照らして残す。
        // 初回分と同じ id が重なっても、保存側へ渡す一覧は 1 件にする。
        const foreshadowUnlockIds = [
          ...new Set([
            ...state.foreshadowUnlockIds,
            ...validForeshadowUnlockIds(text, state.foreshadowContext),
          ]),
        ];
        return {
          pendingChunks,
          attempts,
          regenerationCount: state.regenerationCount + 1,
          foreshadowUnlockIds,
        };
      })
      .addNode("emit", (state, runtime) => {
        const current = state.chunks[state.cursor];
        // 書き直しても落ちた塊は配らん。写しを配るより欠けたほうがマシ（判定器の設計要件 3）。
        if (!current.judge.ok) {
          runtime.writer({
            type: "dropped",
            seq: current.seq,
            reasons: current.judge.reasons,
            attempt: current.attempt,
          } satisfies TurnEvent);
          return { cursor: state.cursor + 1, dropped: [...state.dropped, current] };
        }
        // 書き直しで空の塊が台詞に置き換わると、chunk ノードで数えた後に台詞が上限を超えうる。
        // 配信と保存（ok の塊だけ）から外すため、判定を落とした形で chunks へ戻す。
        if (deps.burst && overBurstCap(state.chunks, state.cursor)) {
          const capped = {
            ...current,
            judge: {
              ...current.judge,
              ok: false,
              warnings: [...current.judge.warnings, "連続の通数の上限を超えた"],
            },
          };
          const chunks = [...state.chunks];
          chunks[state.cursor] = capped;
          return { cursor: state.cursor + 1, chunks, dropped: [...state.dropped, capped] };
        }
        runtime.writer({
          type: "chunk",
          seq: current.seq,
          text: current.text,
          judge: current.judge,
          attempt: current.attempt,
          preExtend: current.preExtend,
          // RIT-67: この塊を出すまでに空ける間。前に配った塊（落ちた塊は飛ばす）の
          // 読む長さで決まる。最初の塊は 0。
          gapMs: chunkGapMs(acceptedChunkTexts(state).at(-1)),
          // 開き直した画面が、とうに過ぎた塊を待たずに出すための、エンジンの時計での
          // 送出時刻（端末の時計とは比べん）。
          emittedAt: now(),
        } satisfies TurnEvent);
        return { cursor: state.cursor + 1 };
      })
      .addNode("persist", async (state, runtime) => {
        // 保存用の events は generation を先頭に置く（v2_message.generation_id が v2_generation を
        // 参照するので、store が先に generation 行を作れる順にしとく）。SSE には generation を流さん。
        const accepted = state.chunks.filter((chunkItem) => chunkItem.judge.ok);
        // 配れる本文が空のターンは、理由を問わず失敗として知らせる。store はこの形の保存を
        // 未保存扱いにして履歴から外すので、成功で終えると送信文が画面から黙って消える。
        // 締切で 1 字も来んかった時は generate が既に error を流しとるので重ねん。
        const blank = accepted.every((chunkItem) => chunkItem.text.trim() === "");
        if (blank && !state.generation?.error) {
          runtime.writer({
            type: "error",
            message:
              state.chunks.length > 0
                ? "全塊が判定で落ちた（配れる本文が無い）"
                : "モデルの返事が空のまま終わった（配れる本文が無い）",
          } satisfies TurnEvent);
        }
        const events: TurnEvent[] = [
          ...(state.generation ? [{ type: "generation" as const, ...state.generation }] : []),
          ...accepted.map((chunkItem): TurnEvent => ({
            type: "chunk",
            seq: chunkItem.seq,
            text: chunkItem.text,
            judge: chunkItem.judge,
            attempt: chunkItem.attempt,
            preExtend: chunkItem.preExtend,
          })),
          // 配らんかった塊も理由つきで D1 に残す（RIT-70）。SSE に出す dropped とは別で、
          // 保存用は本文と判定結果を持つ。
          ...state.dropped.map((chunkItem): TurnEvent => ({
            type: "dropped",
            seq: chunkItem.seq,
            reasons: chunkItem.judge.reasons,
            attempt: chunkItem.attempt,
            text: chunkItem.text,
            judge: chunkItem.judge,
          })),
        ];
        const saved = await deps.store.saveTurn({
          conversationId: state.conversationId,
          turn: state.turn,
          userText: state.userText,
          events,
          ledger: state.ledger,
          ...(state.foreshadowUnlockIds.length > 0
            ? { foreshadowUnlocks: state.foreshadowUnlockIds }
            : {}),
        });
        if (state.generation) {
          runtime.writer({
            type: "turn-meta",
            extended: state.extended,
            truncated: state.generation.truncated ?? null,
            model: state.generation.model,
            latencyMs: state.generation.latencyMs,
            mechanicsPhase: mechanics(state),
            preExtendVisibleChars: state.preExtendVisibleChars,
            omittedHistoryMessages: state.omittedHistoryMessages,
            // RIT-70 FR-3: そのターンで配らんかった塊の数と書き直しを呼んだ回数。
            // 落ちた理由の集計は v2_chunk.judge_json から、数の推移はここから追える。
            droppedChunks: state.dropped.length,
            regeneratedChunks: state.regenerationCount,
          } satisfies TurnEvent);
        }
        runtime.writer({
          type: "done",
          conversationId: state.conversationId,
          turn: state.turn,
          generationId: state.generationId,
          sendAt: chunkSendOffsets(saved.chunkSendAt),
          savedAt: saved.chunkSendAt[0],
        } satisfies TurnEvent);
        return {};
      })
      .addEdge(START, "intake")
      .addEdge("intake", "ledger_update")
      .addEdge("ledger_update", "retrieve")
      .addEdge("retrieve", "compose")
      .addEdge("compose", "generate")
      .addConditionalEdges("generate", (state) =>
        needsExtension(state, deps.extendBelowRatio, mechanics(state), deps.charScale ?? 1)
          ? "extend"
          : "chunk",
      )
      .addEdge("extend", "chunk")
      // 締切までに 1 字も来んかった時は chunk が無い。judge_chunk へ行くと undefined を判定して落ちるので
      // 保存だけして終える（error イベントは generate が流しとる）。
      .addConditionalEdges("chunk", (state) =>
        state.pendingChunks.length > 0 ? "judge_chunk" : "persist",
      )
      .addConditionalEdges("judge_chunk", (state) => {
        const judge = state.chunks[state.cursor]?.judge;
        const attempt = state.attempts[state.cursor] ?? 1;
        // chunk 単位: この chunk 自身が上限まで再生成済みか。
        const chunkBudgetExhausted = attempt >= MAX_ATTEMPTS_PER_CHUNK;
        // ターン単位: 病的な入力で再生成が積み重ならんための安全弁。
        const turnBudgetExhausted = state.regenerationCount >= MAX_REGENERATIONS_PER_TURN;
        // 締切で切ったターンはもうモデルを呼ばん（途中で切れたタグは format で落ちるが、
        // 書き直しに締切の外でさらに待つと締切の意味が無い）。
        const overDeadline = state.generation?.truncated === "deadline";
        // FR-6: ターンの締切の残りが 5 秒未満なら書き直さずに落とす。数ミリ秒で
        // 打ち切る課金の呼び出しをしない。
        const outOfTime = turnRemainingMs(state, now) < MIN_REGENERATE_REMAINING_MS;
        return judge?.ok || chunkBudgetExhausted || turnBudgetExhausted || overDeadline || outOfTime
          ? "emit"
          : "regenerate_chunk";
      })
      .addEdge("regenerate_chunk", "judge_chunk")
      .addConditionalEdges("emit", (state) =>
        state.cursor < state.pendingChunks.length ? "judge_chunk" : "persist",
      )
      // 要約は返事の処理の外（ChatRoom の alarm → summarizeConversation）で作る。
      // ここで終わらせるので、要約の失敗・遅れが保存済みの返事を潰さん（RIT-72 UR-4）。
      .addEdge("persist", END)
      .compile({ checkpointer: deps.checkpointer ?? new MemorySaver() })
  );
};

export type TurnGraph = ReturnType<typeof createTurnGraph>;

export type TurnInput = {
  conversationId: string;
  userText: string;
  character: CharacterSheet;
  phase?: ScenePhase;
  // 1 ターンの締切（ms）。省略時は DEFAULT_TURN_TIMEOUT_MS。
  timeoutMs?: number;
  // 外から来た止める合図（RIT-83 が部屋の「止める」操作から通す）。書き直しの最中に
  // 効いたら例外を投げ直して、判定・配信・保存を続けん（RIT-70 FR-10）。
  signal?: AbortSignal;
};

const isTurnEvent = (value: unknown): value is TurnEvent =>
  typeof value === "object" && value !== null && typeof Reflect.get(value, "type") === "string";

// 1 ターンを custom stream として流す。thread_id は conversationId と同じにして
// checkpointer 上で会話ごとに状態を分ける。
export async function* runTurn(
  graph: TurnGraph,
  input: TurnInput,
  threadId: string,
): AsyncGenerator<TurnEvent> {
  // chunk → judge → emit を塊ごとに回すので、1 ターンのステップ数は塊数に比例する。
  // 既定の 25 では 8 塊前後で「Recursion limit reached」になり、長い本文ほど落ちる
  // （2026-09-04 v2 初回実測、鈴 t3）。
  // signal は状態チャンネルやのうてランの合図。input から外して stream の options へ渡す
  // （状態に入れると checkpointer の保存対象に混ざる）。
  const { signal, ...stateInput } = input;
  const stream = await graph.stream(stateInput, {
    streamMode: "custom",
    recursionLimit: 400,
    configurable: { thread_id: threadId },
    // 部屋からの止める合図はランの合図に畳まれ、ノードの runtime.signal から見える。
    signal,
  });
  for await (const event of stream) {
    if (isTurnEvent(event)) yield event;
  }
}
