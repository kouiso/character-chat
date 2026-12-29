// 本番用チャットモデルの生成。テストは FakeListChatModel 等を deps.model に直接注入する
// （このファイルを経由しない）。
import { ChatOpenRouter } from "@langchain/openrouter";

import type { ModelCandidate } from "./graph";
import type { TurnModel } from "./graph";

export type ModelEnv = {
  OPENROUTER_API_KEY?: string;
  V2_MODEL?: string;
  // Cloudflare AI Gateway 経由にする時の baseURL（例: https://gateway.ai.cloudflare.com/v1/<acct>/<gw>/openrouter）。
  // 未設定は OpenRouter 直。実行先をコードの外で切り替えられるよう env で受ける（RIT-100）。
  V2_OPENROUTER_BASE_URL?: string;
  // RIT-102/104: 逃げ道チェーンを JSON で上書きする。
  // [{"model":"...","providerOnly":["Venice"]}] の形。未指定なら既定の 3 本。
  V2_MODEL_CHAIN?: string;
  // RIT-199: セーフモード時のチェーンを JSON で上書きする。形は V2_MODEL_CHAIN と同じ。
  // セーフは「モデル自身がアダルト応答を拒否する側」なので、検閲耐性の低い主流モデルを置く。
  V2_SAFE_MODEL_CHAIN?: string;
  // RIT-205: チャットモード別チェーンを JSON で上書きする。形は V2_MODEL_CHAIN と同じ。
  V2_QUALITY_MODEL_CHAIN?: string;
  V2_LIGHT_MODEL_CHAIN?: string;
};

// DeepSeek 本家は規約で成人向けを禁じとるので実行先から外す（局長裁定: OpenRouter 経由のみ・
// 本家を使わん）。data_collection は deny でプロバイダ側の学習利用も断る。
// このポリシーを消すと DeepSeek 本家へ流れ得るので、__tests__/model.test.ts が除去を検知する。
export const OPENROUTER_PROVIDER_POLICY: {
  ignore: string[];
  data_collection: "deny";
} = {
  ignore: ["DeepSeek"],
  data_collection: "deny",
};

// 2026-09-05 CI v2-arm: euryale は 6 回直しても視点が本人から外れて 60〜130 字のまま
// （doc/v2/arm-status.md run 4〜6）。同じコードで deepseek-v3.2 は 4 会話とも 10 ターン完走・
// 本人の一人称視点・ループ無し・1 ターン 3〜34 秒・単価は euryale の約半分。
// 1017 が既定の根拠は RIT-96 のモデル比較表（doc/v2/model-compare.md に回すたび足される）。
// euryale で回す時は V2_MODEL=sao10k/l3.3-euryale-70b（CI は件名の [v2model:...]）。
const DEFAULT_MODEL = "deepseek/deepseek-v4.1-flash-1017";

// RIT-104: 既定が使えん時に順に落ちる逃げ道。Venice との直契約・直の鍵は作らん（局長裁定）。
// RIT-200 実測（2026-11-10）で deepseek-v4.1-flash は Venice 経由でも性的応答を拒否するため、
// 耐性確認済みの dolphin を先に置く（先の候補が拒否で返るとユーザーへ拒否文が届く）。
const ESCAPE_MODELS: { model: string; providerOnly?: string[] }[] = [
  { model: "cognitivecomputations/dolphin-mistral-24b-venice-edition" },
  { model: "deepseek/deepseek-v4.1-flash", providerOnly: ["Venice"] },
];

// RIT-199: セーフモードの既定チェーン。アダルト応答をモデル自身が拒否する側へ倒す
// （プロンプトへ安全枠を注入せんのは no-injected-ai-filter の約束事）。
const SAFE_DEFAULT_MODELS: ChainSpec[] = [
  { model: "openai/gpt-6-luna" },
  { model: "google/gemini-3.5-flash-lite" },
];

// RIT-205 チャットモード。quality は評価で文体が勝った euryale 系を筆頭にしていたが、
// sao10k/l3.3-euryale-70b は OpenRouter から配信停止済み（RIT-200 実測 2026-11-10 で 404。
// 後継の l3.1-euryale-70b は出力が劣化し実用に耐えんかった）。NSFW 耐性を実測済みの
// deepseek-v4.1-flash-1017 を筆頭にして、あとは耐性確認済み順の逃げ道を引く。
// light は安くて規制の緩い Venice 版 dolphin だけに絞る（逃げ道は付けん）。
const QUALITY_DEFAULT_MODELS: ChainSpec[] = [
  { model: "deepseek/deepseek-v4.1-flash-1017" },
  ...ESCAPE_MODELS,
];
const LIGHT_DEFAULT_MODELS: ChainSpec[] = [
  { model: "cognitivecomputations/dolphin-mistral-24b-venice-edition" },
];

export type ChatMode = "quality" | "standard" | "light";

// 呼び出し側（apps/v2 の API ルート）が 503 へ写すため、汎用 Error と区別できる型にしとく。
export class OpenRouterKeyMissingError extends Error {
  constructor() {
    super(
      "OPENROUTER_API_KEY が未設定。apps/v2/.dev.vars に OPENROUTER_API_KEY=... を置く（CF_REMOTE=1 でも同じ）",
    );
    this.name = "OpenRouterKeyMissingError";
  }
}

// 推論系のモデル。reasoning が max_tokens を食って本文が途中切れになるのを防ぐため、
// 推論する可能性のある系は effort を一番弱い段に倒す（非対応モデルでは OpenRouter が無視する）。
// deepseek-v4.1-flash も推論モデルで、本文 396 字欠落の実害が出た（2026-11-16 本番実測）。
const reasoningEffort = (model: string): "none" | "minimal" | "low" | undefined => {
  // gpt-6 系は minimal を受けず、指定が無いと medium で推論する。none を受けると公式の文で
  // 確かめたのは gpt-6 の luna と sol だけなので、ほかは確実に受ける low にする。
  // 後ろに付いてよいのは日付の版と :batch などの印だけ（-pro や -decisions は別のモデル）。
  if (/^openai\/gpt-6-(luna|sol)(-\d[\d-]*)?(:[\w-]+)?$/.test(model)) return "none";
  if (model.startsWith("openai/gpt-6")) return "low";
  if (/(^openai\/(gpt-5|o[1-9])|deepseek\/|google\/gemini-(2\.5|3))/.test(model)) return "minimal";
  return undefined;
};

type ChainSpec = { model: string; providerOnly?: string[] };

const defaultChain = (): ChainSpec[] => [{ model: DEFAULT_MODEL }, ...ESCAPE_MODELS];

// V2_MODEL_CHAIN/V2_SAFE_MODEL_CHAIN の JSON を候補へ直す。壊れとる時は空にせず
// 既定へ倒す（黙って止まるより既定で動く方が被害が小さい）。
const parseChain = (json: string | undefined): ChainSpec[] | null => {
  if (!json) return null;
  try {
    const parsed: unknown = JSON.parse(json);
    if (!Array.isArray(parsed)) return null;
    const specs = parsed.filter(
      (item): item is ChainSpec =>
        typeof item === "object" &&
        item !== null &&
        typeof (item as { model?: unknown }).model === "string",
    );
    return specs.length > 0 ? specs : null;
  } catch {
    return null;
  }
};

const chainSpecFromEnv = (env: ModelEnv, safeMode: boolean, chatMode: ChatMode): ChainSpec[] => {
  // セーフ時も V2_MODEL の単モデル指定は尊重する（運用者がピン留めした経路を
  // 切替が黙って上書きせん）。セーフ側チェーンだけ外せるのは V2_SAFE_MODEL_CHAIN。
  if (env.V2_MODEL) return [{ model: env.V2_MODEL }];
  // セーフは品質設定より先に効く（アダルト遮断がモードで緩まんよう）。
  if (safeMode) return parseChain(env.V2_SAFE_MODEL_CHAIN) ?? SAFE_DEFAULT_MODELS;
  if (chatMode === "quality")
    return parseChain(env.V2_QUALITY_MODEL_CHAIN) ?? QUALITY_DEFAULT_MODELS;
  if (chatMode === "light") return parseChain(env.V2_LIGHT_MODEL_CHAIN) ?? LIGHT_DEFAULT_MODELS;
  return parseChain(env.V2_MODEL_CHAIN) ?? defaultChain();
};

// RIT-66 FR-9: 接続先が Cloudflare AI Gateway の時だけ、要求に本文を記録せんよう
// 印すヘッダを返す。ホストの照合だけ見る（パスに書かれたアカウント・ゲート名は不問）。
export const aiGatewayHeaders = (baseUrl: string | undefined): Record<string, string> => {
  if (!baseUrl) return {};
  try {
    return new URL(baseUrl).hostname === "gateway.ai.cloudflare.com"
      ? { "cf-aig-collect-log-payload": "false" }
      : {};
  } catch {
    return {};
  }
};

// @langchain/openrouter@0.4.11 は追加ヘッダを受ける口が無い。buildHeaders が
// this 経由で毎要求に呼ばれる設計なので、Gateway 経由の時だけインスタンスの
// メソッドを包んで既定ヘッダに上乗せする。型上は private なので構造の型へ移して触る。
type HeaderBuilder = { buildHeaders(): Record<string, string> };

const attachAiGatewayHeaders = (model: ChatOpenRouter, headers: Record<string, string>): void => {
  const target = model as unknown as HeaderBuilder;
  const original = target.buildHeaders;
  target.buildHeaders = function (this: HeaderBuilder) {
    return { ...original.call(this), ...headers };
  };
};

// 各候補へ共通の ChatOpenRouter 設定。モデル名と provider.only だけ候補ごとに変わる。
const buildModel = (
  env: ModelEnv & { OPENROUTER_API_KEY: string },
  spec: ChainSpec,
): ChatOpenRouter => {
  const effort = reasoningEffort(spec.model);
  const model = new ChatOpenRouter({
    model: spec.model,
    apiKey: env.OPENROUTER_API_KEY,
    baseURL: env.V2_OPENROUTER_BASE_URL || undefined,
    provider: {
      ...OPENROUTER_PROVIDER_POLICY,
      ...(spec.providerOnly ? { only: spec.providerOnly } : {}),
    },
    // 推論モデル（gpt-5 系）は既定の推論で max_tokens を食い尽くして本文が空になる
    // （2026-09-05 CI v2-arm gpt-5-mini）。本文の分だけ残すため推論を最小にする。
    // OpenRouter の reasoning パラメータは対応せんモデルでは無視される。
    modelKwargs: effort ? { reasoning: { effort } } : undefined,
  });
  const gatewayHeaders = aiGatewayHeaders(env.V2_OPENROUTER_BASE_URL);
  if (Object.keys(gatewayHeaders).length > 0) attachAiGatewayHeaders(model, gatewayHeaders);
  return model;
};

const toCandidate =
  (env: ModelEnv & { OPENROUTER_API_KEY: string }) =>
  (spec: ChainSpec): ModelCandidate => ({
    name: spec.model,
    model: buildModel(env, spec) as TurnModel,
  });

// env の鍵を必須に narrow してから呼ぶヘルパー。
const requireKey = (env: ModelEnv): ModelEnv & { OPENROUTER_API_KEY: string } => {
  if (!env.OPENROUTER_API_KEY) throw new OpenRouterKeyMissingError();
  return env as ModelEnv & { OPENROUTER_API_KEY: string };
};

// RIT-102/104: 既定 → 逃げ道 1 → 逃げ道 2 の順に試す候補列を作る。
// deps.models へ渡すと generate が拒否・時間切れ・障害で順に落ちる。
// safeMode=true の時はセーフ側チェーン（RIT-199）を組む。
export const createModelChain = (
  env: ModelEnv,
  options: { safeMode?: boolean; chatMode?: ChatMode } = {},
): ModelCandidate[] => {
  const ready = requireKey(env);
  return chainSpecFromEnv(ready, options.safeMode === true, options.chatMode ?? "standard").map(
    toCandidate(ready),
  );
};

// 単モデル経路（後方互換: deps.model だけ使う呼び出し側向け）。チェーンの先頭と同じモデル。
export const createOpenRouterModel = (
  env: ModelEnv,
  options: { safeMode?: boolean; chatMode?: ChatMode } = {},
): ChatOpenRouter => {
  const ready = requireKey(env);
  // ChatOpenRouter に streaming フラグは無い。.stream() を呼ぶ側が逐次取得を選ぶ
  // （engine/src/graph.ts の generate ノードが .stream() を使う）。
  // maxTokens もここでは固定せん。インスタンスはターンをまたいで共有されるので、段ごとの上限は
  // generate ノードが .stream(messages, { maxTokens, signal }) の呼び出しオプションで渡す
  // （ChatOpenRouterCallOptions.maxTokens → request の max_tokens。signal で締切・字数上限の abort）。
  return buildModel(
    ready,
    chainSpecFromEnv(ready, options.safeMode === true, options.chatMode ?? "standard")[0],
  );
};
