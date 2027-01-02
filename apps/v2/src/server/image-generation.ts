// 会話起点の画像生成（RIT-182）。キャラの外見 anchor と直近シーンからプロンプトを組み、
// Novita txt2img → poll → R2 保存 → v2_message（image_key 付き）+ v2_image_generation 記録
// までを1回の POST で同期的に済ませる。失敗は記録に理由を残して画面へ返す。
import {
  createDb,
  deleteR2ObjectReservation,
  deleteR2ObjectReservationStatement,
  describeError,
  insertR2ObjectReservation,
  loadCharacter,
  loadLatestLedger,
  logEvent,
  readDisplayHistory,
  readSafeMode,
  v2ImageGenerationTable,
  v2MessageTable,
  nextFreeTurn,
} from "@v2/db";
import {
  composeVisualPrompt,
  storedCharacterContentSchema,
  withoutEditedLook,
  type LookFields,
} from "@v2/db/character-version";
import { stripToneTags } from "@v2/judge";
import { PROMPT_VERSION } from "@v2/prompt";

import { IMAGE_PLACEHOLDER } from "../lib/media-row";

import { listOwnerIds, LOCAL_USER_ID } from "./identity";
import {
  createNovitaClient,
  NOVITA_TXT2IMG_MODEL,
  type NovitaClient,
  type NovitaTxt2ImgInput,
} from "./image-novita";
import { createRunwareClient } from "./image-runware";
import {
  buildVisualAnchorPrompt,
  dedupePromptTags,
  detectExplicitContent,
  forbiddenExpressionForPhase,
  hasUsableIdentityAnchor,
  KNOWN_FAILURE_NEGATIVE,
  LORA_PINNED_RECIPE,
  mergeNegativePromptTags,
  NOVITA_HAIR_COLOR_NEGATIVE_TAGS,
  PHASE_GUARDRAILS,
  phaseExpressionForPhase,
  resolveVisualAnchorWeight,
  sanitizeImageTagsForPhase,
  sanitizeImageTagsForPhaseDetailed,
  splitInstructionForPhase,
  stripFloatingCumTagsDetailed,
  stripSafeModeExplicitTagsDetailed,
  subjectTagsForPhase,
  type ImagePhase,
} from "./image-phase";
import { assertAdultOnly, MINOR_NEGATIVE_TAGS } from "./minor-guard";

export const IMAGE_MODEL = NOVITA_TXT2IMG_MODEL;

// v1 のピン留めレシピ（10点実証レシピ）と同じ寸法・steps・guidance・negative 基線。
const IMAGE_WIDTH = 832;
const IMAGE_HEIGHT = 1216;
const IMAGE_STEPS = 30;
const IMAGE_GUIDANCE = 5;
const BASE_NEGATIVE =
  "lowres, bad anatomy, worst quality, extra limbs, extra fingers, deformed, mutated hands, text, watermark";

// RIT-183: ユーザー指定の上書き。未指定分は確定レシピの既定値へ倒す。
// strength は img2img 専用で、txt2img 経路では上流へ送らず記録だけ残す。
export type ImageParamOverrides = {
  cfg?: number;
  seed?: number;
  negativePrompt?: string;
  width?: number;
  height?: number;
  strength?: number;
};

// i2i の元画像保持度。v1 のキャラ一致パスと同じ 0.45（局長採点90点の確定値）。
const I2I_DEFAULT_STRENGTH = 0.45;

// 記録へ残す最終的に使ったパラメータ。指定値と既定値を合成した結果なので
// この行だけで同じ条件の再生成ができる。
type ResolvedImageParams = {
  width: number;
  height: number;
  steps: number;
  guidanceScale: number;
  seed?: number;
  strength: number | null;
};

const resolveImageParams = (overrides?: ImageParamOverrides): ResolvedImageParams => ({
  width: overrides?.width ?? IMAGE_WIDTH,
  height: overrides?.height ?? IMAGE_HEIGHT,
  steps: IMAGE_STEPS,
  guidanceScale: overrides?.cfg ?? IMAGE_GUIDANCE,
  seed: overrides?.seed,
  strength: overrides?.strength ?? null,
});

// poll は合計 ~50s。Novita の txt2img は実測 10-30s なので余裕を持たせつつ、POST を
// 無限に握らん上限にする。
const POLL_INTERVAL_MS = 2_500;
const POLL_DEADLINE_MS = 50_000;

const wait = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

export class ImageGenerationError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "ImageGenerationError";
    this.status = status;
  }
}

export type ImageEnv = {
  DB: D1Database;
  BUCKET: R2Bucket;
  NOVITA_API_KEY?: string;
  RUNWARE_API_KEY?: string;
  RUNWARE_API_BASE?: string;
  MOCK_API_BASE?: string;
};

type CharacterVisual = {
  visualPrompt: string | null;
  imageMeta: {
    appearance: string;
    artStyle: string;
    outfit?: string;
    negativePrompt?: string;
  } | null;
  loraModel: string | null;
  loraWeight: number | null;
  loraTriggerPrompt: string | null;
  // 現在の版の「絵の見た目」。入れた項目は、取り込んだ値（imageMeta）より優先する。
  editedLook?: LookFields;
};

type CharacterVisualRow = {
  visual_prompt: string | null;
  version_content: string | null;
  image_meta: string | null;
  lora_model: string | null;
  lora_weight: number | null;
  lora_trigger_prompt: string | null;
};

const parseImageMeta = (raw: string | null): CharacterVisual["imageMeta"] =>
  raw ? (JSON.parse(raw) as CharacterVisual["imageMeta"]) : null;

const versionLookSchema = storedCharacterContentSchema.pick({
  lookHair: true,
  lookEyes: true,
  lookBody: true,
  lookOutfit: true,
});

// 画面の「絵の見た目」は版の中だけに置く。visual_prompt へ写すと取り込み済みの値が消えて
// 戻せんので、読む時に現在の版を優先し、欄が空の子は visual_prompt をそのまま使う。
const versionLook = (raw: string | null): LookFields | undefined =>
  raw ? versionLookSchema.parse(JSON.parse(raw)) : undefined;

const composeLook = (look: LookFields | undefined, appearance: string | undefined): string =>
  look ? composeVisualPrompt(look, appearance) : "";

const toCharacterVisual = (row: CharacterVisualRow | null): CharacterVisual => {
  const {
    visual_prompt = null,
    version_content = null,
    image_meta = null,
    lora_model = null,
    lora_weight = null,
    lora_trigger_prompt = null,
  } = row ?? {};
  const imageMeta = parseImageMeta(image_meta);
  const editedLook = versionLook(version_content);
  return {
    editedLook,
    visualPrompt: composeLook(editedLook, imageMeta?.appearance) || visual_prompt,
    imageMeta,
    loraModel: lora_model,
    loraWeight: lora_weight,
    loraTriggerPrompt: lora_trigger_prompt,
  };
};

// アプリ側の drizzle と @v2/db 側は別インスタンス解決になるので、この読込は生 SQL で済ませる
// （packages/db 内に寄せると apps 側の型衝突が残る。既知の二重バージョン問題）。
export const readCharacterVisual = async (
  db: D1Database,
  characterId: string,
): Promise<CharacterVisual> => {
  const row = await db
    .prepare(
      "SELECT visual_prompt, image_meta, lora_model, lora_weight, lora_trigger_prompt, " +
        "(SELECT content_json FROM character_version " +
        "WHERE character_version.id = character.current_version_id) AS version_content " +
        "FROM character WHERE id = ?",
    )
    .bind(characterId)
    .first<CharacterVisualRow>();
  return toCharacterVisual(row);
};

// 直近シーンの手がかりはキャラの最後の発言から短く取る。長い地の文を全部積むと
// 1024 runes 上限で anchor が削られるので先頭 160 字に絞る。
const sceneHint = (history: { role: string; content: string }[]): string | null => {
  const last = [...history].reverse().find((row) => row.role === "assistant");
  if (!last) return null;
  // 声の調子のしるし（RIT-212）を画像の指示に積まん。「whisper」等が絵の語として効いてしまう。
  const text = stripToneTags(last.content).replace(/\s+/g, " ").trim().slice(0, 160);
  return text ? text : null;
};

// 品質語尾はフェーズを問わず固定（v1 組み立て末尾の正典）。
const QUALITY_TAIL = "masterpiece, best quality, anatomically_correct_hands, five_fingers";

// negative 語尾も v1 正典。構図崩壊・実写化・人数崩れを常時弾く。
// solo フェーズは男タグを追加で殺し、カップル構図は 3 人以上だけ殺す。
const NEGATIVE_TAIL_BASE =
  "monochrome, grayscale, greyscale, multiple girls, 2girls, group, crowd, realistic, photorealistic, 3d, western, text, watermark, bad anatomy, bad hands, extra hands, three hands, disembodied hand, duplicate arms, extra fingers, fewer fingers, missing fingers, extra_fingers, fused_hands, malformed_hands, mutated hands, poorly drawn hands, malformed_feet, three_legs, missing_limbs, worst quality, low quality, normal quality, cropped";
const NEGATIVE_TAIL_SOLO = ", male, man, boy, 2boys, multiple boys";
const NEGATIVE_TAIL_COUPLE = ", 3boys, 3girls";

// LoRA ゲート: lora_model 登録済みかつ weight > 0 で発火（weight 0 以下は無効扱い。
// 発火すると anchor も参照も外れたまま身元の担い手が消える）。身元は trigger prompt が
// anchor ブロックを丸ごと置換し、negative・パラメータはピン留めレシピで全置換する。
const resolveLoraGate = (
  visual: CharacterVisual,
): { model: string; weight: number; triggerPrompt: string } | null => {
  if (!visual.loraModel) return null;
  const weight = visual.loraWeight ?? 0.85;
  if (weight <= 0) return null;
  if (!visual.loraTriggerPrompt) {
    // trigger 無しでも LoRA は効くが身元タグが薄くなる。運用ミス検知用に一次証拠を残す。
    logEvent({ event: "image_lora_trigger_missing", level: "warn" });
  }
  return {
    model: visual.loraModel,
    weight,
    triggerPrompt: visual.loraTriggerPrompt ?? "",
  };
};

const importedAppearance = ({ imageMeta, editedLook }: CharacterVisual): string | undefined =>
  imageMeta?.appearance && editedLook
    ? withoutEditedLook(imageMeta.appearance, editedLook)
    : imageMeta?.appearance;

// LoRA の指示は見た目の欄を使わんので、取り込んだ服もそのまま。
const importedOutfit = (visual: CharacterVisual, lora: boolean): string | undefined =>
  !lora && visual.editedLook?.lookOutfit ? undefined : visual.imageMeta?.outfit;

// 身元ブロック（anchor or LoRA trigger）の解決。身元タグが 1 つも無いまま生成すると
// 「プロフと別人の匿名女性」が返るので、出所が全経路空なら null を返して呼び出し側の
// 422 ゲートへ乗せる（LoRA trigger も出所の 1 つ）。
const resolvePromptAnchor = (
  visual: CharacterVisual,
  phase: ImagePhase,
): { anchor: string; lora: ReturnType<typeof resolveLoraGate> } | null => {
  const lora = resolveLoraGate(visual);
  const anchorSource = [importedAppearance(visual), visual.visualPrompt]
    .filter((part): part is string => typeof part === "string" && part.trim().length > 0)
    .join(", ");
  if (!lora && !hasUsableIdentityAnchor(anchorSource)) return null;
  return {
    lora,
    anchor: lora
      ? lora.triggerPrompt
      : buildVisualAnchorPrompt(anchorSource, resolveVisualAnchorWeight(phase)),
  };
};

// negative 側の組み立て。LoRA 経路はピン留め短文 negative で全置換（長 negative は
// 身元固定と喧嘩する）。
const buildNegativePrompt = (
  visual: CharacterVisual,
  phase: ImagePhase,
  lora: ReturnType<typeof resolveLoraGate>,
  extraNegative?: string,
  safeMode = false,
): string => {
  if (lora) {
    return dedupePromptTags(
      [
        LORA_PINNED_RECIPE.negativePrompt,
        safeMode ? PHASE_GUARDRAILS.conversation.negativeExtra : "",
      ]
        .filter(Boolean)
        .join(", "),
    );
  }
  const meta = visual.imageMeta;
  const guardrail = PHASE_GUARDRAILS[phase];
  return dedupePromptTags(
    [
      extraNegative,
      meta?.negativePrompt,
      BASE_NEGATIVE,
      guardrail.negativeExtra,
      forbiddenExpressionForPhase(phase),
      NOVITA_HAIR_COLOR_NEGATIVE_TAGS,
      KNOWN_FAILURE_NEGATIVE,
      NEGATIVE_TAIL_BASE + (phase === "conversation" ? NEGATIVE_TAIL_SOLO : NEGATIVE_TAIL_COUPLE),
    ]
      .filter((part): part is string => typeof part === "string" && part.trim().length > 0)
      .join(", "),
  );
};

const effectiveImagePhase = (phase: ImagePhase, safeMode: boolean): ImagePhase =>
  safeMode ? "conversation" : phase;

const sceneSignalsForMode = (
  history: { role: string; content: string }[],
  safeMode: boolean,
  safeScene?: string,
): { scene: string | null; explicit: { detected: boolean; tags: string[] } } => {
  if (safeMode)
    return { scene: safeScene?.trim() ? safeScene : null, explicit: { detected: false, tags: [] } };
  const scene = sceneHint(history);
  return { scene, explicit: detectExplicitContent(scene ?? "") };
};

const stripPromptTagsForMode = (
  assembled: string,
  effectivePhase: ImagePhase,
  safeMode: boolean,
): { cleaned: string; removed: string[] } => {
  const safetyStripped = safeMode
    ? stripSafeModeExplicitTagsDetailed(
        sanitizeImageTagsForPhaseDetailed("conversation", assembled).cleaned,
      )
    : { cleaned: assembled, removed: [] };
  const phaseStripped =
    effectivePhase === "climax" || effectivePhase === "afterglow"
      ? stripFloatingCumTagsDetailed(safetyStripped.cleaned)
      : { cleaned: safetyStripped.cleaned, removed: [] };
  return {
    cleaned: phaseStripped.cleaned,
    removed: [...safetyStripped.removed, ...phaseStripped.removed],
  };
};

// v1 `[[route]].ts` の組み立てを v2 の台帳フェーズから動かす移植版（RIT-186）。
// 順序: [身元anchor(or LoRA trigger), 被写体, フェーズ positiveHint, 画風/服装,
//        明示タグ, シーン文, 表情, 品質語尾] → dedupe → climax/afterglow だけ浮遊cum除去。
export const buildImagePrompt = (
  visual: CharacterVisual,
  history: { role: string; content: string }[],
  phase: ImagePhase,
  turn: number,
  extraNegative?: string,
  options: { safeMode?: boolean; safeScene?: string } = {},
): { prompt: string; negativePrompt: string; loraActive: boolean } => {
  const meta = visual.imageMeta;
  // セーフモードは利用者が明示した縛りなので、進行中の場面や強い親密度へ
  // 寄らず、必ず着衣の会話絵へ倒す。
  const safeMode = options.safeMode === true;
  // 身元の組み立てで落ちる語もあるので、キャラの絵の設定は元の文も見る
  assertAdultOnly([
    meta?.appearance,
    meta?.outfit,
    meta?.artStyle,
    visual.visualPrompt,
    visual.loraTriggerPrompt,
  ]);
  const effectivePhase = effectiveImagePhase(phase, safeMode);
  const guardrail = PHASE_GUARDRAILS[effectivePhase];
  const { scene, explicit } = sceneSignalsForMode(history, safeMode, options.safeScene);

  const resolved = resolvePromptAnchor(visual, effectivePhase);
  if (!resolved) {
    return { prompt: "", negativePrompt: "", loraActive: false };
  }
  const { anchor, lora } = resolved;

  const explicitTags = explicit.detected ? explicit.tags.join(", ") : "";
  const sceneTags = sanitizeImageTagsForPhase(
    effectivePhase,
    [explicitTags, scene].filter(Boolean).join(", "),
  );

  const assembled = dedupePromptTags(
    [
      anchor,
      subjectTagsForPhase(effectivePhase),
      guardrail.positiveHint,
      meta?.artStyle,
      importedOutfit(visual, lora !== null),
      sceneTags,
      phaseExpressionForPhase(effectivePhase, turn),
      QUALITY_TAIL,
    ]
      .filter((part): part is string => typeof part === "string" && part.trim().length > 0)
      .join(", "),
  );
  const stripped = stripPromptTagsForMode(assembled, effectivePhase, safeMode);
  const negativePrompt = buildNegativePrompt(visual, effectivePhase, lora, extraNegative, safeMode);

  // 除外語は判定に掛かる語そのものなので、見るのは positive だけ
  assertAdultOnly([stripped.cleaned]);
  return {
    prompt: stripped.cleaned,
    // Novita は長い negative の後ろを切るので、外側で合わせて先頭に置く
    negativePrompt: mergeNegativePromptTags(
      MINOR_NEGATIVE_TAGS,
      mergeNegativePromptTags(stripped.removed.join(", "), negativePrompt),
    ),
    loraActive: lora !== null,
  };
};

// プロンプトと確定パラメータをまとめて解決する。generate 本体の分岐を増やさんための切り出し。
export const prepareImageJob = (
  visual: CharacterVisual,
  history: { role: string; content: string }[],
  phase: ImagePhase,
  turn: number,
  overrides: ImageParamOverrides | undefined,
  options: { safeMode?: boolean; safeScene?: string } = {},
): { params: ResolvedImageParams; prompt: string; negativePrompt: string } => {
  const built = buildImagePrompt(visual, history, phase, turn, overrides?.negativePrompt, options);
  const params = resolveImageParams(overrides);
  return {
    params: built.loraActive
      ? {
          ...params,
          width: LORA_PINNED_RECIPE.width,
          height: LORA_PINNED_RECIPE.height,
          steps: LORA_PINNED_RECIPE.steps,
          guidanceScale: LORA_PINNED_RECIPE.guidanceScale,
        }
      : params,
    prompt: built.prompt,
    negativePrompt: built.negativePrompt,
  };
};

// i2i 参照元の解決。参照は同一会話（＝本人所有）の画像付きメッセージだけに限る。
// message_id 経由で生成行へ結び、派生元の generation id も拾う（RIT-184 の派生関係）。
const readImageSource = async (
  db: D1Database,
  conversationId: string,
  messageId: string,
): Promise<{ imageKey: string; sourceGenerationId: string | null } | null> => {
  const row = await db
    .prepare(
      "SELECT m.image_key AS imageKey, g.id AS generationId FROM v2_message m " +
        "LEFT JOIN v2_image_generation g ON g.message_id = m.id " +
        "WHERE m.id = ? AND m.conversation_id = ?",
    )
    .bind(messageId, conversationId)
    .first<{ imageKey: string | null; generationId: string | null }>();
  return row?.imageKey
    ? { imageKey: row.imageKey, sourceGenerationId: row.generationId ?? null }
    : null;
};

// R2 オブジェクトを base64 へ。Workers の btoa は8bit文字列前提なので塊に分けて積む。
const objectToBase64 = async (bucket: R2Bucket, key: string): Promise<string | null> => {
  const object = await bucket.get(key);
  if (!object) return null;
  const bytes = new Uint8Array(await object.arrayBuffer());
  let binary = "";
  const chunk = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk));
  }
  return btoa(binary);
};

const readStoredSource = async (
  env: ImageEnv,
  conversationId: string,
  sourceMessageId: string,
): Promise<{ base64: string; sourceGenerationId: string | null }> => {
  const source = await readImageSource(env.DB, conversationId, sourceMessageId);
  if (!source) {
    throw new ImageGenerationError("参照元の画像が見つかりません。", 404);
  }
  const base64 = await objectToBase64(env.BUCKET, source.imageKey);
  if (!base64) {
    throw new ImageGenerationError("参照元の画像データを読めませんでした。", 502);
  }
  return { base64, sourceGenerationId: source.sourceGenerationId };
};

// i2i 入力の確定。参照元メッセージを同一会話内に限って解決し R2 から元絵を引く。
// 依頼文はプロンプト先頭へ（構図の保持は strength が担う）、strength は実値を記録へ残す。
const prepareI2i = async (
  env: ImageEnv,
  conversationId: string,
  prompt: string,
  params: ResolvedImageParams,
  sourceMessageId: string | undefined,
  instruction: string | undefined,
  phase: ImagePhase,
  negativePrompt: string,
  uploadedBase64?: string,
  safeMode = false,
): Promise<{
  base64: string;
  sourceGenerationId: string | null;
  prompt: string;
  negativePrompt: string;
  strength: number;
}> => {
  const source = uploadedBase64
    ? { base64: uploadedBase64, sourceGenerationId: null }
    : await readStoredSource(env, conversationId, sourceMessageId ?? "");
  const { base64 } = source;
  const explicitInstruction = safeMode && detectExplicitContent(instruction ?? "").detected;
  const usableInstruction = explicitInstruction ? "" : (instruction ?? "");
  const { positive, removed } = splitInstructionForPhase(phase, usableInstruction);
  // 依頼文は prompt 本体へ結合した後では剥がせない。セーフ用の語が汎用の
  // フェーズ語彙へ入っとらんので、結合前に本体と同じ安全側の剥がしを通す。
  const modeStripped = stripPromptTagsForMode(positive, phase, safeMode);
  const instructionPositive = modeStripped.cleaned.trim();
  const finalPrompt = instructionPositive ? `${instructionPositive}, ${prompt}` : prompt;
  // 依頼文は一部が negative へ回るので、元の文も見る
  assertAdultOnly([instruction, finalPrompt]);
  return {
    base64,
    sourceGenerationId: source.sourceGenerationId,
    prompt: finalPrompt,
    // negative は上流の文字数制限で切られるので、禁止タグを先頭へ置いて欠けないようにする。
    negativePrompt: mergeNegativePromptTags(
      MINOR_NEGATIVE_TAGS,
      mergeNegativePromptTags(
        [removed, ...modeStripped.removed].filter(Boolean).join(", "),
        negativePrompt,
      ),
    ),
    strength: params.strength ?? I2I_DEFAULT_STRENGTH,
  };
};

const seedOf = (raw: string | number | undefined): number | null => {
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
};

export type ConversationImageResult =
  | { ok: true; messageId: string; imageUrl: string; generationId: string }
  | { ok: false; generationId: string; status: number; message: string };

// 生成記録の共通部分。プロンプトに加えて確定パラメータも全部入るので、
// 失敗行だけからでも「何を投げようとしたか」が再現できる。
type GenerationBase = ResolvedImageParams & {
  id: string;
  conversationId: string;
  characterId: string;
  prompt: string;
  negativePrompt: string;
  sourceGenerationId?: string | null;
  // 4コマ漫画（RIT-189）では同一起動の行が同じ groupId を持ち、コマ順は panelIndex。
  // 単発生成はどちらも指定されず NULL のまま。
  groupId?: string | null;
  panelIndex?: number | null;
};

type FailureRecorder = (reason: string, taskId?: string) => Promise<ConversationImageResult>;

const recordFailure =
  (db: ReturnType<typeof createDb>, base: GenerationBase): FailureRecorder =>
  async (reason, taskId) => {
    await db.insert(v2ImageGenerationTable).values({
      ...base,
      seed: base.seed ?? null,
      taskId: taskId ?? null,
      model: IMAGE_MODEL,
      status: "failed",
      failureReason: reason,
      createdAt: Date.now(),
    });
    return {
      ok: false,
      generationId: base.id,
      status: 502,
      message: "画像を生成できませんでした。",
    };
  };

// task-result が SUCCEED になるまで待つ。画像 URL を返すか、理由を添えて null。
export const pollForImage = async (
  client: ReturnType<typeof createNovitaClient>,
  taskId: string,
): Promise<{ imageUrl: string; seed: number | null } | { failedReason: string }> => {
  const deadline = Date.now() + POLL_DEADLINE_MS;
  while (Date.now() < deadline) {
    const result = await client.taskResult(taskId);
    if (result.task.status === "TASK_STATUS_SUCCEED") {
      const image = result.images?.[0];
      return image
        ? { imageUrl: image.image_url, seed: seedOf(image.seed) }
        : { failedReason: "task succeeded without images" };
    }
    if (
      result.task.status === "TASK_STATUS_FAILED" ||
      result.task.status === "TASK_STATUS_CANCELED"
    ) {
      return { failedReason: `task ${result.task.status}` };
    }
    await wait(POLL_INTERVAL_MS);
  }
  return { failedReason: "task poll timeout" };
};

export const fetchImageBytes = async (
  fetchImpl: typeof fetch,
  url: string,
): Promise<Uint8Array> => {
  const response = await fetchImpl(url);
  const contentType = response.headers.get("content-type") ?? "";
  if (!response.ok || !contentType.startsWith("image/")) {
    throw new ImageGenerationError("生成画像の取得に失敗しました。", 502);
  }
  return new Uint8Array(await response.arrayBuffer());
};

const discardR2Object = async (input: {
  bucket: R2Bucket;
  key: string;
  generationId: string;
}): Promise<boolean> => {
  try {
    await input.bucket.delete(input.key);
    return true;
  } catch (error) {
    // 消せなかった時だけ監査へ残す。key 自体に利用者の入力は入らない。
    logEvent({
      event: "image_generation_error",
      level: "error",
      reason: describeError(error),
      generationId: input.generationId,
    });
    return false;
  }
};

const releaseR2ObjectReservation = async (input: {
  db: ReturnType<typeof createDb>;
  key: string;
  generationId: string;
}): Promise<void> => {
  try {
    await deleteR2ObjectReservation(input.db, input.key);
  } catch (error) {
    logEvent({
      event: "image_generation_error",
      level: "error",
      reason: describeError(error),
      generationId: input.generationId,
    });
  }
};

// 成功時: R2 へ画像を置き、image_key 付きの v2_message と生成記録を1バッチで書く。
const persistSuccess = async (input: {
  db: ReturnType<typeof createDb>;
  env: ImageEnv;
  fetchImpl: typeof fetch;
  base: GenerationBase;
  taskId: string;
  turn: number;
  image: { imageUrl: string; seed: number | null };
  content?: string;
}): Promise<ConversationImageResult> => {
  const bytes = await fetchImageBytes(input.fetchImpl, input.image.imageUrl);
  const imageKey = `images/${crypto.randomUUID()}.png`;
  // R2 へ置く前に予約する。削除と並走した時は trigger がここで止めるので、
  // 回収できない実体を先に作らない。
  await insertR2ObjectReservation(input.db, {
    objectKey: imageKey,
    conversationId: input.base.conversationId,
  });
  try {
    await input.env.BUCKET.put(imageKey, bytes, { httpMetadata: { contentType: "image/png" } });
  } catch (error) {
    // 実体ができなかった予約は追跡の必要がないので外す。
    await releaseR2ObjectReservation({
      db: input.db,
      key: imageKey,
      generationId: input.base.id,
    });
    throw error;
  }
  const messageId = crypto.randomUUID();
  try {
    await input.db.batch([
      input.db.insert(v2MessageTable).values({
        id: messageId,
        conversationId: input.base.conversationId,
        turn: input.turn,
        role: "assistant",
        content: input.content ?? IMAGE_PLACEHOLDER,
        imageKey,
        createdAt: Date.now(),
      }),
      input.db.insert(v2ImageGenerationTable).values({
        ...input.base,
        messageId,
        taskId: input.taskId,
        model: IMAGE_MODEL,
        // 上流が返した実績 seed を優先する（指定 seed を送った場合は同じ値が返る）。
        seed: input.image.seed ?? input.base.seed ?? null,
        status: "ok",
        imageKey,
        createdAt: Date.now(),
      }),
      deleteR2ObjectReservationStatement(input.db, imageKey),
    ]);
  } catch {
    // DB へ乗らなかった画像は一覧からも削除対象からも外れるので、実体だけ残さない。
    const discarded = await discardR2Object({
      bucket: input.env.BUCKET,
      key: imageKey,
      generationId: input.base.id,
    });
    if (discarded) {
      await releaseR2ObjectReservation({
        db: input.db,
        key: imageKey,
        generationId: input.base.id,
      });
    }
    // D1/drizzle の例外文には SQL の束縛値（プロンプト等）が混ざるので、原因をそのまま返さない。
    throw new Error("image persistence failed");
  }
  return {
    ok: true,
    messageId,
    imageUrl: `/api/media/${encodeURIComponent(messageId)}`,
    generationId: input.base.id,
  };
};

// Novita init が落ちた時に Runware へ切り替える init 部。
// taskClient は後段の poll がどちらの taskId を引くかを決める。
const initTask = async (deps: {
  novita: NovitaClient;
  runware: NovitaClient | null;
  i2i: Awaited<ReturnType<typeof prepareI2i>> | null;
  input: NovitaTxt2ImgInput;
}): Promise<{ taskId: string; taskClient: NovitaClient } | { error: string }> => {
  const init = (client: NovitaClient) =>
    deps.i2i
      ? client.initImg2Img({
          ...deps.input,
          imageBase64: deps.i2i.base64,
          strength: deps.i2i.strength,
        })
      : client.initTxt2Img(deps.input);
  try {
    return { taskId: await init(deps.novita), taskClient: deps.novita };
  } catch (error) {
    const primary = error instanceof Error ? error.message : String(error);
    if (!deps.runware) return { error: primary };
    try {
      return { taskId: await init(deps.runware), taskClient: deps.runware };
    } catch (fallbackError) {
      const secondary =
        fallbackError instanceof Error ? fallbackError.message : String(fallbackError);
      return { error: `${primary} / runware: ${secondary}` };
    }
  }
};

// Novita への init → poll → R2・メッセージ永続化までの実行部。
// i2i 入力があれば img2img へ、無ければ txt2img へ振る。
const runGeneration = async (deps: {
  env: ImageEnv;
  db: ReturnType<typeof createDb>;
  base: GenerationBase;
  i2i: Awaited<ReturnType<typeof prepareI2i>> | null;
  turn: number;
  content?: string;
  fetchImpl?: typeof fetch;
}): Promise<ConversationImageResult> => {
  const { env, db, base, i2i } = deps;
  const fail = recordFailure(db, base);
  const client = createNovitaClient({
    apiKey: env.NOVITA_API_KEY,
    apiBase: env.MOCK_API_BASE,
    fetchImpl: deps.fetchImpl,
  });
  // Novita が残高不足・障害で init に落ちた時の逃げ道（同じ固定モデルを Runware で）。
  const runware = createRunwareClient({
    apiKey: env.RUNWARE_API_KEY,
    apiBase: env.RUNWARE_API_BASE,
    fetchImpl: deps.fetchImpl,
  });

  const initResult = await initTask({
    novita: client,
    runware: env.RUNWARE_API_KEY ? runware : null,
    i2i,
    input: {
      prompt: base.prompt,
      negativePrompt: base.negativePrompt,
      width: base.width,
      height: base.height,
      steps: base.steps,
      guidanceScale: base.guidanceScale,
      seed: base.seed,
    },
  });
  if ("error" in initResult) return fail(initResult.error);
  const { taskId, taskClient } = initResult;

  try {
    const result = await pollForImage(taskClient, taskId);
    if ("failedReason" in result) return fail(result.failedReason, taskId);
    return await persistSuccess({
      db,
      env,
      fetchImpl: deps.fetchImpl ?? fetch,
      base,
      taskId,
      turn: deps.turn,
      image: result,
      content: deps.content,
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    try {
      await fail(reason, taskId);
    } catch (recordError) {
      // 会話削除と並走した時は失敗行そのものも trigger に止められる。会話は消えているので、
      // 記録を再插入せず応答だけ落とす。
      logEvent({
        event: "image_generation_error",
        level: "error",
        reason: describeError(recordError),
        generationId: base.id,
      });
    }
    if (error instanceof ImageGenerationError) throw error;
    return {
      ok: false,
      generationId: base.id,
      status: 502,
      message: "画像を生成できませんでした。",
    };
  }
};

const prepareI2iIfRequested = async (
  env: ImageEnv,
  input: {
    conversationId: string;
    sourceMessageId?: string;
    instruction?: string;
    referenceImageBase64?: string;
  },
  prompt: string,
  params: ResolvedImageParams,
  phase: ImagePhase,
  negativePrompt: string,
  safeMode = false,
): Promise<Awaited<ReturnType<typeof prepareI2i>> | null> => {
  if (!input.sourceMessageId && !input.referenceImageBase64) return null;
  return prepareI2i(
    env,
    input.conversationId,
    prompt,
    params,
    input.sourceMessageId,
    input.instruction,
    phase,
    negativePrompt,
    input.referenceImageBase64,
    safeMode,
  );
};

export const generateConversationImage = async (input: {
  env: ImageEnv;
  characterId: string;
  conversationId: string;
  params?: ImageParamOverrides;
  // i2i: 参照元メッセージ（同一会話の画像付き行のみ受ける）と表情変更等の依頼文。
  sourceMessageId?: string;
  instruction?: string;
  referenceImageBase64?: string;
  fetchImpl?: typeof fetch;
}): Promise<ConversationImageResult> => {
  const { env } = input;
  const db = createDb(env.DB);
  const owners = await listOwnerIds(db);
  const loaded = await loadCharacter(db, input.characterId, owners);
  if (!loaded.ok) {
    throw new ImageGenerationError("会話またはキャラクターが見つかりません。", 404);
  }
  // 会話の所有と次ターンを既存の読込規則で取る（移行会話の失敗ターン除外もここで効く）。
  const display = await readDisplayHistory(
    db,
    { userId: "local", characterId: input.characterId, promptVersion: PROMPT_VERSION },
    input.conversationId,
  );
  const visual = await readCharacterVisual(env.DB, input.characterId);
  // フェーズは台帳の最新値が正。まだ台帳が無い会話（生成だけ先に走るケース）は conversation。
  const ledger = await loadLatestLedger(
    db,
    { userId: "local", characterId: input.characterId, promptVersion: PROMPT_VERSION },
    input.conversationId,
  );
  const phase: ImagePhase = ledger?.phase ?? "conversation";
  const safeMode = await readSafeMode(env.DB, LOCAL_USER_ID);
  const effectivePhase = effectiveImagePhase(phase, safeMode);
  const { params, prompt, negativePrompt } = prepareImageJob(
    visual,
    display.history,
    phase,
    display.turn,
    input.params,
    { safeMode },
  );
  if (!prompt) {
    throw new ImageGenerationError("キャラクターの外見設定がないため画像を生成できません。", 422);
  }

  // i2i: 指定時だけ参照元を解決。確定したプロンプトと実効 strength は記録へ残す。
  const i2i = await prepareI2iIfRequested(
    env,
    input,
    prompt,
    params,
    effectivePhase,
    negativePrompt,
    safeMode,
  );
  const resolved: ResolvedImageParams = i2i ? { ...params, strength: i2i.strength } : params;

  const base: GenerationBase = {
    id: crypto.randomUUID(),
    conversationId: input.conversationId,
    characterId: input.characterId,
    prompt: i2i ? i2i.prompt : prompt,
    negativePrompt: i2i ? i2i.negativePrompt : negativePrompt,
    sourceGenerationId: i2i?.sourceGenerationId ?? null,
    ...resolved,
  };
  return runGeneration({
    env,
    db,
    base,
    i2i,
    turn: await nextFreeTurn(db, input.conversationId),
    fetchImpl: input.fetchImpl,
  });
};

export const isCharacterMismatchError = (error: unknown): boolean =>
  error instanceof ImageGenerationError && error.status === 404;

// 4コマ漫画（RIT-189）。直近シーンを4つのコマへ分け、同じ group_id と panel_index で
// 束ねた生成行を残す。身元 anchor はコマ間で同じなので、コマごとに変えるのは構図と
// シーンの抜き出しだけ。画像メッセージは1コマ1行でタイムラインへ出す。
export const COMIC_PANEL_COUNT = 4;

// コマごとのカメラ距離。起承転結に合わせて「引き→寄り→動き→寄り」にする。
export const COMIC_PANEL_FRAMING = [
  "wide shot",
  "close-up",
  "medium shot",
  "close-up, emotional expression",
];

// 画像メッセージのマーカー文はシーンとして積むとゴミが混ざるので、コマ分けの元から外す。
const isImageMarker = (content: string): boolean =>
  /^（(?:画像を生成した|4コマ|動画を生成した)/.test(content);

// 直近の本文を文単位で4等分する。文が足りんコマは構図指示だけになる（フェーズ表情が効く）。
export const splitSceneBeats = (text: string | null): string[] => {
  if (!text) return [];
  const sentences = text
    .split(/(?<=[\n!.?。！？])/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length > 0);
  if (sentences.length === 0) return [];
  const size = Math.ceil(sentences.length / COMIC_PANEL_COUNT);
  const beats: string[] = [];
  for (let index = 0; index < sentences.length; index += size) {
    beats.push(sentences.slice(index, index + size).join(""));
  }
  return beats.slice(0, COMIC_PANEL_COUNT);
};

export type ComicPanelResult = ConversationImageResult & { panelIndex: number };

export type ConversationComicResult = {
  ok: boolean;
  groupId: string;
  panels: ComicPanelResult[];
};

// コマ再生成は既存の束へ足すだけ。他の会話や存在しない束へ混ざらんよう、
// この会話にその束があることと、対象コマがまだ画像を持たんことを確かめる。
const assertComicGroupRetryable = async (
  db: D1Database,
  conversationId: string,
  groupId: string,
  panelIndex: number | undefined,
): Promise<void> => {
  const groupRows = await db
    .prepare("SELECT id FROM v2_image_generation WHERE group_id = ? AND conversation_id = ?")
    .bind(groupId, conversationId)
    .all<{ id: string }>();
  if (groupRows.results.length === 0) {
    throw new ImageGenerationError("対象の4コマが見つかりません。", 404);
  }
  const occupiedRows = await db
    .prepare(
      // message_id は消した画像へも残るので「生きたメッセージがある」かで判定する。
      // （消したコマの再生成を 409 で永久に塞がんため）
      "SELECT g.id FROM v2_image_generation g " +
        "JOIN v2_message m ON m.id = g.message_id " +
        "WHERE g.group_id = ? AND g.conversation_id = ? AND g.panel_index = ?",
    )
    .bind(groupId, conversationId, panelIndex ?? -1)
    .all<{ id: string }>();
  const occupied = occupiedRows.results.length > 0;
  if (occupied) {
    throw new ImageGenerationError("そのコマはもう生成されています。", 409);
  }
};

export const generateConversationComic = async (input: {
  env: ImageEnv;
  characterId: string;
  conversationId: string;
  // 失敗コマだけの再生成（RIT-189）。指定時はそのコマだけを同じ束へ足す。
  groupId?: string;
  panelIndex?: number;
  fetchImpl?: typeof fetch;
}): Promise<ConversationComicResult> => {
  const { env } = input;
  const db = createDb(env.DB);
  const owners = await listOwnerIds(db);
  const loaded = await loadCharacter(db, input.characterId, owners);
  if (!loaded.ok) {
    throw new ImageGenerationError("会話またはキャラクターが見つかりません。", 404);
  }
  const opts = { userId: "local", characterId: input.characterId, promptVersion: PROMPT_VERSION };
  const display = await readDisplayHistory(db, opts, input.conversationId);
  const visual = await readCharacterVisual(env.DB, input.characterId);
  const ledger = await loadLatestLedger(db, opts, input.conversationId);
  const phase: ImagePhase = ledger?.phase ?? "conversation";
  const safeMode = await readSafeMode(env.DB, LOCAL_USER_ID);

  const lastScene = [...display.history]
    .reverse()
    .find((row) => row.role === "assistant" && !isImageMarker(row.content));
  const beats = splitSceneBeats(lastScene ? stripToneTags(lastScene.content) : null);

  // コマごとのシーンは「構図指示 + 分けた本文」。履歴末尾へ積むと sceneHint が拾う。
  const indices =
    input.panelIndex !== undefined ? [input.panelIndex] : [...new Array(COMIC_PANEL_COUNT).keys()];
  const jobs = indices.map((panelIndex) => {
    const scene = [COMIC_PANEL_FRAMING[panelIndex], beats[panelIndex]]
      .filter((part): part is string => typeof part === "string" && part.length > 0)
      .join(", ");
    const panelHistory = [
      ...display.history,
      { id: "", turn: display.turn, role: "assistant" as const, content: scene, imageKey: null },
    ];
    return {
      panelIndex,
      ...prepareImageJob(visual, panelHistory, phase, display.turn, undefined, {
        safeMode,
        // 本文の場面は safe mode では落とすが、構図指示はこちらが用意した安全な語なので残す。
        safeScene: COMIC_PANEL_FRAMING[panelIndex],
      }),
    };
  });
  if (jobs.some((job) => !job.prompt)) {
    throw new ImageGenerationError("キャラクターの外見設定がないため画像を生成できません。", 422);
  }

  const firstTurn = await nextFreeTurn(db, input.conversationId);
  const groupId = input.groupId ?? crypto.randomUUID();
  if (input.groupId !== undefined) {
    await assertComicGroupRetryable(env.DB, input.conversationId, input.groupId, input.panelIndex);
  }
  // 4コマは同一起動なので並列で投げる。各コマの成否はそれぞれの生成行が持ち、
  // 1コマの失敗で他コマは落ちない。
  const panels = await Promise.all(
    jobs.map(async (job) => {
      const base: GenerationBase = {
        id: crypto.randomUUID(),
        conversationId: input.conversationId,
        characterId: input.characterId,
        prompt: job.prompt,
        negativePrompt: job.negativePrompt,
        groupId,
        panelIndex: job.panelIndex,
        ...job.params,
      };
      try {
        // 画像メッセージのユニーク制約（会話×ターン×役割）に当たらんよう、一括生成はコマごとに
        // ターンをずらす。コマ単位の再生成は1行だけなので次の空きターンそのものを使う
        // （firstTurn + panelIndex だと、後続の4コマが使う枠へ潜り込んで衝突し得る）。
        const result = await runGeneration({
          env,
          db,
          base,
          i2i: null,
          turn: input.panelIndex !== undefined ? firstTurn : firstTurn + job.panelIndex,
          content: `（4コマ ${job.panelIndex + 1}/${COMIC_PANEL_COUNT}）`,
          fetchImpl: input.fetchImpl,
        });
        return { ...result, panelIndex: job.panelIndex };
      } catch {
        // 失敗行は runGeneration 内で既に記録済み。ここでは結果へ畳むだけ。
        return {
          ok: false as const,
          generationId: base.id,
          status: 502,
          message: "画像を生成できませんでした。",
          panelIndex: job.panelIndex,
        };
      }
    }),
  );
  return { ok: panels.some((panel) => panel.ok), groupId, panels };
};
