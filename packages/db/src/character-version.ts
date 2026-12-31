// キャラの版（character_version）の契約。content は保存・検索の正であり、
// character 表の name/systemPrompt/greeting/tags は互換ミラーとして同時更新する。
// 会話は character_version_id で版を固定し、後からの編集が過去会話の人格を変えんようにする。
import { z } from "zod";

import { BODY_TAG } from "../../../functions/api/lib/identity-prompt-builder";

export const CHARACTER_CONTENT_SCHEMA_VERSION = 1;

// API 入力の上限（PBI追記の自社初期上限）。storedCharacterContentSchema 側は旧データの長い
// systemPrompt をそのまま snapshot できるよう人格系の max だけ外す。新規・編集はこちらを通す。
export const characterContentSchema = z.object({
  name: z.string().trim().min(1).max(80),
  // 名前の下に出る 1 行。紹介（bio）とは別に持つ。
  tagline: z.string().trim().max(60).default(""),
  bio: z.string().trim().max(500).default(""),
  personality: z.string().trim().min(1).max(2000),
  speechStyle: z.string().trim().min(1).max(1000),
  appearance: z.string().trim().max(4000).default(""),
  background: z.string().trim().max(4000).default(""),
  worldSetting: z.string().trim().max(4000).default(""),
  prologue: z.string().trim().max(4000).default(""),
  greeting: z.string().trim().min(1).max(2000),
  // 話し始める時に選べる場面。空欄は保存の時点で落とす。
  openingScenes: z
    .array(z.string().trim().max(500))
    .max(5)
    .transform((scenes) => scenes.filter((scene) => scene !== ""))
    .default([]),
  // 画像の生成に渡す見た目。drizzle の character_visual は v1 の 1 キャラ 1 行の表で、髪色・肌・
  // 年齢の見かけまで全部必須のため、自由に書く 4 欄とは形が合わず版ごとにも持てん。版の中に持ち、
  // 画像を作る時に現在の版から読む。character.visual_prompt へは書かん（取り込み済みの値を残す）。
  lookHair: z.string().trim().max(100).default(""),
  lookEyes: z.string().trim().max(100).default(""),
  lookBody: z.string().trim().max(100).default(""),
  lookOutfit: z.string().trim().max(100).default(""),
  privateNotes: z.string().trim().max(4000).default(""),
  // このキャラがユーザーを呼ぶ名前。空は指定なし（設定画面の「あなたの設定」に任せる）。
  // 「」『』は指示文の書式（judge が語尾として拾う）と衝突するので、保存の時点で取り除く。
  // 保存値と指示文の呼び方が食い違わず、括弧だけの入力は空になる。
  userCallName: z
    .string()
    .trim()
    .max(30)
    .transform((value) => value.replace(/[「」『』]/g, "").trim())
    .default(""),
  // このキャラとユーザーの関係。空は指定なし。関係を人格や背景へ混ぜると、
  // キャラごとに変えても会話の前提として安定して渡らない。
  userRelationship: z.string().trim().max(500).default(""),
  // このキャラがユーザーの発言から何を記憶するかの指示。空は指示なし。
  memoryInstruction: z.string().trim().max(2000).default(""),
  // 記憶として残す種類。空配列は何も覚えん指示になる。
  memoryKinds: z.array(z.enum(["fact", "preference"])).default(["fact", "preference"]),
  tags: z.array(z.string().trim().min(1).max(50)).max(20).default([]),
  voiceRef: z.string().trim().max(200).nullable().default(null),
  avatarRef: z.string().trim().max(500).nullable().default(null),
  visibility: z.enum(["private", "shared", "public"]).default("private"),
});

// 保存データの検証。上限は新規入力の契約であって、既存 character の長い systemPrompt を
// snapshot した版は実データを削らんため人格系の長さを緩める。
export const storedCharacterContentSchema = characterContentSchema.extend({
  name: z.string().min(1),
  personality: z.string().min(1),
  speechStyle: z.string(),
  greeting: z.string().min(1),
  tags: z.array(z.string()),
  avatarRef: z.string().nullable(),
  legacyReconstructed: z.literal(true).optional(),
});

export type CharacterContent = z.infer<typeof storedCharacterContentSchema>;

// 移行前の履歴は復元できないため、現存する設定の再構成版であることを残す。
export const legacyCharacterContent = (row: {
  name: string;
  systemPrompt: string;
  greeting: string;
  tags: string[];
  avatar: string | null;
}): CharacterContent => ({
  name: row.name,
  tagline: "",
  openingScenes: [],
  lookHair: "",
  lookEyes: "",
  lookBody: "",
  lookOutfit: "",
  bio: "",
  personality: row.systemPrompt,
  speechStyle: "",
  legacyReconstructed: true,
  appearance: "",
  background: "",
  worldSetting: "",
  prologue: "",
  greeting: row.greeting,
  privateNotes: "",
  userCallName: "",
  userRelationship: "",
  memoryInstruction: "",
  memoryKinds: ["fact", "preference"],
  tags: row.tags,
  voiceRef: null,
  avatarRef: row.avatar,
  visibility: "private",
});

// contentJson の正規形。キー順を固定して同内容は同じハッシュになるようにする
//（同内容の再送で版を増やさん契約の判定に使う）。
// 後から足した項目は空なら含めない。項目を足す前に保存した版と同じ内容が
// 同じハッシュになり、無編集の保存で版が増えんようにする。
const OMIT_WHEN_EMPTY = new Set([
  "userCallName",
  "userRelationship",
  "tagline",
  "openingScenes",
  "lookHair",
  "lookEyes",
  "lookBody",
  "lookOutfit",
]);

export const canonicalContentJson = (content: CharacterContent): string =>
  JSON.stringify(
    content,
    Object.entries(content)
      .filter(
        ([key, value]) =>
          !OMIT_WHEN_EMPTY.has(key) ||
          (value !== "" && !(Array.isArray(value) && value.length === 0)),
      )
      .map(([key]) => key)
      .sort(),
  );

export const characterContentHash = async (content: CharacterContent): Promise<string> => {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(canonicalContentJson(content)),
  );
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
};

type LookFields = Pick<CharacterContent, "lookHair" | "lookEyes" | "lookBody" | "lookOutfit">;

// 肌色と体型は英語の SD タグが要る（REVIEW.md IMG-3）。語の対応は v1 の
// functions/api/lib/route-context.ts（normalizeBodyAnchors と extractVisualAnchorsFromNaturalText）と
// 同じ。あちらはサーバ全体を抱える module なので、読み込まずに写す。
const SKIN_WORDS: [RegExp, string[]][] = [
  [/色白|白い肌|pale skin/gi, ["pale skin"]],
  [/褐色|日焼け|dark skin/gi, ["dark skin", "tanned"]],
  [/fair skin/gi, ["fair skin"]],
];
const BODY_WORDS: [RegExp, string[]][] = [
  [/スレンダー|細身|華奢|slender|slim/gi, ["slender"]],
  [/グラマー|むっちり|curvy/gi, ["curvy"]],
  [/小柄|petite/gi, ["petite"]],
  [/長身|すらり|tall/gi, ["tall"]],
  [/引き締ま|athletic/gi, ["athletic"]],
  [/豊満|voluptuous/gi, ["voluptuous"]],
  [/巨乳|大きな胸|豊かな胸/g, ["large breasts"]],
];
// 対応する語を除いてこれだけが残る区切りは、元の語を残さんでも意味が落ちん。
const BODY_FILLER = /とした|した|った|体型|体つき|肌|[のでなと\s]/g;
// 既定値は v1 の見た目の既定（src/lib/character-visual-meta.ts の fair / average）と同じ。
const DEFAULT_SKIN_TAG = "fair skin";
const DEFAULT_BODY_TAG = BODY_TAG.average;

const matchedTags = (words: [RegExp, string[]][], text: string): string[] =>
  words.flatMap(([pattern, tags]) => (text.search(pattern) >= 0 ? tags : []));

// 対応表に無い語を含む区切りは、元の語も残す。
const hasUnknownWord = (segment: string): boolean =>
  [...SKIN_WORDS, ...BODY_WORDS]
    .reduce((rest, [pattern]) => rest.replace(pattern, ""), segment)
    .replace(BODY_FILLER, "") !== "";

const bodyTags = (lookBody: string): string[] => {
  const kept = lookBody
    .split(/[,、，/／・]+/)
    .map((segment) => segment.trim())
    .filter((segment) => segment !== "" && hasUnknownWord(segment))
    .map((segment) => `${segment} body`);
  const build = matchedTags(BODY_WORDS, lookBody);
  const skin = matchedTags(SKIN_WORDS, lookBody);
  return [
    ...kept,
    ...(build.length > 0 ? build : [DEFAULT_BODY_TAG]),
    ...(skin.length > 0 ? skin : [DEFAULT_SKIN_TAG]),
  ];
};

// 画像のプロンプトはタグの並びなので、何の値かが残るように英語の名詞を添える。
// 4 欄がすべて空なら空文字（呼ぶ側は取り込み済みの値を使う）。
export const composeVisualPrompt = (content: LookFields): string => {
  const { lookHair, lookEyes, lookBody, lookOutfit } = content;
  if (!lookHair && !lookEyes && !lookBody && !lookOutfit) return "";
  return [
    lookHair && `${lookHair} hair`,
    lookEyes && `${lookEyes} eyes`,
    ...bodyTags(lookBody ?? ""),
    lookOutfit && `wearing ${lookOutfit}`,
  ]
    .filter(Boolean)
    .join(", ");
};

// 「あなたの設定」は会話履歴の直前に別枠で入るので、食い違う時にキャラ側を勝たせる一文を節の中に持たせる。
// 「」は judge の extractVoice が語尾として拾うので『』を使う。judge は同じ書式でこの名前を読む。
// 項目を足す前の版は zod を通さずに読まれる経路があり、キー自体が無いことがある。
const userCallNameText = (rawName: string | undefined) => {
  // 利用者が「」を含めて入力しても語尾として拾われんよう、括弧は節に入れる前に取る。
  const name = (rawName ?? "").replace(/[「」『』]/g, "").trim();
  return name === "" ? "" : `ユーザーを『${name}』と呼ぶ。あなたの設定と食い違う時はこちらを使う。`;
};

// 関係性は自由記述なので、利用者が書いた文をそのまま節へ置く。
// 旧い版はキー自体が無いことがある。
const userRelationshipText = (rawRelationship: string | undefined) =>
  (rawRelationship ?? "").trim();

const section = (label: string, text: string) => (text === "" ? "" : "【" + label + "】\n" + text);

// engine が使う CharacterSheet.systemPrompt への写像。版の保存フィールドは分離したまま、
// モデルへ渡す指示だけここで合成する（二重保存にせんため毎回ここで作る）。
export const composeSystemPrompt = (content: CharacterContent): string =>
  content.legacyReconstructed
    ? content.personality
    : [
        section("人格", content.personality),
        section("口調・話し方", content.speechStyle),
        section("外見", content.appearance),
        section("背景", content.background),
        section("世界設定", content.worldSetting),
        section("プロローグ", content.prologue),
        section("演出メモ", content.privateNotes),
        section("関係性", userRelationshipText(content.userRelationship)),
        section("ユーザーの呼び方", userCallNameText(content.userCallName)),
      ]
        .filter((text) => text !== "")
        .join("\n\n");
