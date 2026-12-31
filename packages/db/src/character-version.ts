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

export type LookFields = Pick<
  CharacterContent,
  "lookHair" | "lookEyes" | "lookBody" | "lookOutfit"
>;

// 肌色と体型は英語の SD タグが要る（REVIEW.md IMG-3）。v1 の functions/api/lib/route-context.ts の
// 表を元に語を足した。あちらはサーバ全体を抱える module なので、読み込まずにここで持つ。
type WordRule = [RegExp, string];

// 色の語は髪や目にも使うので、肌でない言い方は外す。英語は単語の境で当てる（metallic は tall でない）。
const SKIN_WORDS: WordRule[] = [
  [/色白|白い肌|\bpale(?:[- ]skin(?:ned)?)?\b/gi, "pale skin"],
  [/\bfair[- ]skin(?:ned)?\b/gi, "fair skin"],
  [/\bolive(?:[- ]skin(?:ned)?)?\b(?![- ](?:eyes?|green|drab|hair))/gi, "olive skin"],
  [/(?:褐色|小麦色)(?!の?(?:髪|瞳|目))|浅黒い?|日焼け(?!止め)/g, "tanned skin"],
  [/\btan(?:ned)?(?:[- ]skin)?\b|\bbrown[- ]skin(?:ned)?\b/gi, "tanned skin"],
  [/日に焼け(?:た|ている|てる)?/g, "tanned skin"],
  [/黒い肌|色黒|ダークスキン|\bdark[- ]skin(?:ned)?\b/gi, "dark skin"],
];
const BODY_WORDS: WordRule[] = [
  [/スレンダー|細身|華奢|\bslender\b|\bslim\b/gi, "slender"],
  [/グラマー|むっちり|\bcurvy\b/gi, "curvy"],
  [/ぽっちゃり|\bplump\b|\bchubby\b/gi, "plump"],
  [/小柄|\bpetite\b/gi, "petite"],
  [/長身|高身長|背が高[いめ]?|すらり|\btall\b/gi, "tall"],
  [/引き締ま|\bathletic\b/gi, "athletic"],
  [/筋肉質|\bmuscular\b/gi, "muscular"],
  [/がっしり|\bsturdy\b/gi, "sturdy build"],
  [/豊満|\bvoluptuous\b/gi, "voluptuous"],
  [/巨乳|大きな胸|豊かな胸|\blarge breasts\b/gi, "large breasts"],
];
// 打ち消した語は表に当てない（「色白ではない」「not tanned」）。
const NEGATED_AFTER =
  /^(?:の?肌|な?体型|体つき)?(?:(?:に|は)?(?:し|っ)?て?い?(?:ない|ません)|(?:では?|じゃ)(?:な[いく]|ありません)|くな[いく])/;
const NEGATED_BEFORE = /\b(?:not|no|non)[- ](?:very[- ])?$/i;
// 対応する語を除いてこれだけが残る区切りは、元の語を残さんでも意味が落ちん。
const BODY_FILLER = /とした|した|った|体型|体つき|肌|[のでなと\s]/g;
// 既定値は v1 の見た目の既定（src/lib/character-visual-meta.ts の fair / average）と同じ。
const DEFAULT_SKIN_TAG = "fair skin";
const DEFAULT_BODY_TAG = BODY_TAG.average;
// 指定はあるのに表で読めん時は、指定と逆にならん英語のタグを添える。
const UNREAD_SKIN_TAG = "natural skin tone";
const UNREAD_BODY_TAG = "natural body proportions";

// 打ち消しでない語だけをタグにする。mentioned は打ち消しも含めて語が在ったか。
const scanWords = (rules: WordRule[], text: string) => {
  const tags = new Set<string>();
  let mentioned = false;
  let rest = text;
  for (const [pattern, tag] of rules) {
    const source = rest;
    rest = source.replace(pattern, (word: string, ...args: unknown[]) => {
      // この表の正規表現は捕捉の括弧を持たんので、次の引数が当たった位置
      const at = Number(args[0]);
      mentioned = true;
      const negated =
        NEGATED_AFTER.test(source.slice(at + word.length)) ||
        NEGATED_BEFORE.test(source.slice(0, at));
      if (negated) return word;
      tags.add(tag);
      return "";
    });
  }
  return { tags: [...tags], mentioned, rest };
};

// 指定の在る最初の出所のタグを使う。既定は、指定がどこにも無くて欄に読めん区切りも無い時だけ。
const pickTags = (
  sources: { specified: boolean; tags: string[] }[],
  hasUnread: boolean,
  unread: string,
  fallback: string,
): string[] => {
  const source = sources.find((item) => item.specified);
  if (!source) return [hasUnread ? unread : fallback];
  return source.tags.length > 0 ? source.tags : [unread];
};

// skinny は肌の話でない
const SKIN_MENTION = /肌|\bskin(?:ned)?\b/i;
const BODY_MENTION = /体型|体つき|体格|\bbuild\b|\bbody\b/i;

// 対応表に無い語を含む区切り。
const unreadSegments = (lookBody: string): string[] =>
  lookBody
    .split(/[,、，/／・]+/)
    .map((segment) => segment.trim())
    .filter((segment) => {
      const { rest } = scanWords(BODY_WORDS, scanWords(SKIN_WORDS, segment).rest);
      return rest.replace(BODY_FILLER, "") !== "";
    });

// 欄の指定が体型と肌のどちらに及ぶか。肌だけの指定は、取り込んだ体型を残す。
const BUILD_MENTIONED = (lookBody: string): boolean =>
  scanWords(BODY_WORDS, lookBody).mentioned ||
  BODY_MENTION.test(lookBody) ||
  unreadSegments(lookBody).some(
    (segment) =>
      scanWords(SKIN_WORDS, segment)
        .rest.replace(/[^で]*肌|\S*\s*\bskin\b/gi, "")
        .replace(BODY_FILLER, "") !== "",
  );
const SKIN_MENTIONED = (text: string): boolean =>
  scanWords(SKIN_WORDS, text).mentioned || SKIN_MENTION.test(text);

// 欄の指定が先、次に取り込んだ外見の指定。
const bodyTags = (lookBody: string, appearance: string): string[] => {
  // 対応表に無い語を含む区切りは、元の語も残す。
  const unknown = unreadSegments(lookBody);
  const skin = scanWords(SKIN_WORDS, lookBody);
  const build = scanWords(BODY_WORDS, lookBody);
  const outerSkin = scanWords(SKIN_WORDS, appearance);
  const outerBuild = scanWords(BODY_WORDS, appearance);
  return [
    ...unknown.map((segment) => `${segment} body`),
    ...pickTags(
      [
        { specified: BUILD_MENTIONED(lookBody), tags: build.tags },
        {
          specified: outerBuild.mentioned || BODY_MENTION.test(appearance),
          tags: outerBuild.tags,
        },
      ],
      unknown.length > 0,
      UNREAD_BODY_TAG,
      DEFAULT_BODY_TAG,
    ),
    ...pickTags(
      [
        { specified: SKIN_MENTIONED(lookBody), tags: skin.tags },
        { specified: SKIN_MENTIONED(appearance), tags: outerSkin.tags },
      ],
      unknown.length > 0,
      UNREAD_SKIN_TAG,
      DEFAULT_SKIN_TAG,
    ),
  ];
};

// 画像のプロンプトはタグの並びなので、何の値かが残るように英語の名詞を添える。
// 4 欄がすべて空なら空文字（呼ぶ側は取り込み済みの値を使う）。appearance は取り込んだ外見の文で、
// そこに肌や体型の指定がある子へ逆の既定を足さんために見る。
export const composeVisualPrompt = (content: LookFields, appearance = ""): string => {
  const { lookHair, lookEyes, lookBody, lookOutfit } = content;
  if (!lookHair && !lookEyes && !lookBody && !lookOutfit) return "";
  return [
    lookHair && `${lookHair} hair`,
    lookEyes && `${lookEyes} eyes`,
    ...bodyTags(lookBody ?? "", spaced(appearance)),
    lookOutfit && `wearing ${lookOutfit}`,
  ]
    .filter(Boolean)
    .join(", ");
};

// 取り込んだ外見の文のうち、どの欄の話かを語で見分ける。
const HAIR_PHRASE =
  /\bhair(?:ed|style|cut)?\b(?![- ]?(?:ornament|ribbon|pin|clip|tie|band|accessor))|\b(?:ponytail|twin ?tails?|pigtails|bob cut|braids?|bangs)\b|髪(?!飾り|留め)|ヘア(?!ピン|バンド|アクセ)|ポニーテール|ツインテール|ボブ|おさげ|三つ編み/i;
const EYES_PHRASE =
  /\beye(?:s|d)?\b(?![- ]?(?:patch|shadow|liner|wear))|瞳|目元|目つき|(?<=[いなの色青赤緑茶黒金紫灰])目(?![立標指的印])/i;
const BUILD_PHRASE = /\bfigure\b|\bbreasts?\b|筋肉|胸(?!元|ポケット)/i;
const OUTFIT_PHRASE =
  /\b(?:wearing|dress|shirt|t-shirt|blouse|skirt|uniform|jacket|coat|hoodie|parka|sweater|kimono|yukata|suit|bodysuit|jeans|pants|shorts|apron|cardigan|swimsuit|bikini|lingerie|outfit|clothes|gown|vest)\b|服|衣装|着(?:て|た|る|こな)|(?:下|上|水|部屋|作業|施術|寝間)着|着物|浴衣|シャツ|ブラウス|スカート|ドレス|ワンピース|パーカー|カーディガン|エプロン|スーツ|ジャケット|コート|ウェア|ジャージ|セーター/i;

// 取り込みは下線つきのタグ（silver_hair）もある。下線は語の境にならんので、空けて読む。
const spaced = (text: string): string => text.replace(/_/g, " ");
// 外見の文に混ざる年齢や大人の指定は、区切りを外しても残す。
const AGE_WORDS = /\d+\s*歳|\d+[- ]years?[- ]old|\badult(?: woman| man)?\b|成人(?:女性|男性)?/gi;
const PHRASE_BOUNDARY =
  /[,、，。;]+|\s+with\s+|\s+(?=wearing\b)|(?<=\b(?:hair|eyes))\s+and\s+|(?<=[髪瞳目肌])[でと]/i;

// 欄を入れた項目の取り込み値を、画像の指示へ渡す外見の文から外す（保存した列は変えない）。
// 1 つの区切りに、欄を入れておらず composeVisualPrompt も拾い直さん項目が混ざる時は残す。
export const withoutEditedLook = (appearance: string, look: LookFields): string => {
  const lookBody = look.lookBody ?? "";
  const skinEdited = SKIN_MENTIONED(lookBody);
  const buildEdited = BUILD_MENTIONED(lookBody);
  const attributes = (text: string) => {
    // 表で読める体型と肌の語は composeVisualPrompt がタグにして残すので、区切りごと外してよい
    const readBuild = scanWords(BODY_WORDS, text).mentioned;
    const readSkin = scanWords(SKIN_WORDS, text).mentioned;
    return [
      { edited: Boolean(look.lookHair), found: HAIR_PHRASE.test(text), reread: false },
      { edited: Boolean(look.lookEyes), found: EYES_PHRASE.test(text), reread: false },
      { edited: Boolean(look.lookOutfit), found: OUTFIT_PHRASE.test(text), reread: false },
      {
        edited: buildEdited,
        found: readBuild || BODY_MENTION.test(text) || BUILD_PHRASE.test(text),
        reread: readBuild,
      },
      { edited: skinEdited, found: readSkin || SKIN_MENTION.test(text), reread: readSkin },
    ].filter((attribute) => attribute.found);
  };
  const phrases = appearance
    .split(PHRASE_BOUNDARY)
    .map((phrase) => phrase.trim())
    .filter(Boolean);
  const kept = phrases.flatMap((phrase) => {
    const found = attributes(spaced(phrase));
    const drop =
      found.some((attribute) => attribute.edited) &&
      found.every((attribute) => attribute.edited || attribute.reread);
    return drop ? (spaced(phrase).match(AGE_WORDS) ?? []) : [phrase];
  });
  const unchanged =
    kept.length === phrases.length && kept.every((phrase, index) => phrase === phrases[index]);
  return unchanged ? appearance : kept.join(", ");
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
