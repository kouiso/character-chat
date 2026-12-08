export type Voice = {
  firstPerson: string[];
  secondPerson: string[];
  endings: string[];
  // シートの口癖（verbal_tics / 口癖）。judge では使わず、prompt が出力契約に載せる。
  tics: string[];
  // キャラごとの呼び方（composeSystemPrompt の「ユーザーの呼び方」節）。二人称の禁止判定で許す。
  userCallName?: string;
};

const LIST_SEPARATOR = /[,/、，]/;

const stripQuotes = (value: string): string =>
  value
    .trim()
    .replace(/^["'「『]+/, "")
    .replace(/["'」』]+$/, "");

const splitListValue = (value: string): string[] =>
  value
    .split(LIST_SEPARATOR)
    .map(stripQuotes)
    .filter((item) => item.length > 0);

// "一人称: わたし" / "first_person: わたし" の形（コロン記法、ハイフン・アンダースコア両対応）。
const extractLabeledColon = (sheet: string, key: string): string[] => {
  const pattern = new RegExp(`${key}\\s*[:：]\\s*(.+)`, "i");
  const match = pattern.exec(sheet);
  return match ? splitListValue(match[1]) : [];
};

// 実シートの地の文はコロンを使わん: "一人称は「わたし」" / "一人称「わたし」" / 隣接する
// 複数の「」（"呼び方は「お前」「名前呼び」" 等）。は・が は無いこともあるので任意にする。
const extractLabeledQuotes = (sheet: string, key: string): string[] => {
  const pattern = new RegExp(`${key}(?:は|が)?((?:\\s*[「『][^」』]*[」』])+)`, "i");
  const match = pattern.exec(sheet);
  if (!match) return [];
  const quotes = [...match[1].matchAll(/[「『]([^」』]+)[」』]/g)].map((quote) => quote[1]);
  return quotes.flatMap(splitListValue);
};

// シートの表記ゆれ（コロン記法／地の文の「」記法、日本語ラベル・英語ラベルどちらでも）を拾う。
const extractListField = (sheet: string, keys: string[]): string[] => {
  for (const key of keys) {
    const colonValues = extractLabeledColon(sheet, key);
    if (colonValues.length > 0) return colonValues;
    const quoteValues = extractLabeledQuotes(sheet, key);
    if (quoteValues.length > 0) return quoteValues;
  }
  return [];
};

// ローカル D1 の char-koharu-ex 等は行区切りが実改行やのうて 2 文字の "\\n"（バックスラッシュ + n）で
// 入っとる。そのままやとコロン記法の値 "(.+)" がシートの残り全部を拾い、forbidden_words の
// 「僕」まで一人称に混ざって判定から除かれる（2026-09-04 v2 arm、Sakura t6 の 43,204 字が
// 「僕」視点なのに voice ok）。行区切りとして扱うために実改行へ戻す。
const ESCAPED_NEWLINE = /\\n/g;

export const extractVoice = (rawSheet: string): Voice => {
  const sheet = rawSheet.replace(ESCAPED_NEWLINE, "\n");
  // "first-person" と "first_person"（アンダースコア表記のキャラカード）両方拾う。
  const firstPerson = extractListField(sheet, ["first[-_]person", "一人称"]);
  const secondPerson = extractListField(sheet, ["address", "二人称", "呼び方"]);
  const endingsFromLabel = extractListField(sheet, ["speech_endings", "語尾"]);
  // ラベルが無いシートでは「」列挙を語尾の手がかりとして使う（judge_chunk はこれで warn 判定する側の想定）
  const endings =
    endingsFromLabel.length > 0
      ? endingsFromLabel
      : [...sheet.matchAll(/「([^」]+)」/g)].map((match) => match[1]);
  const tics = extractListField(sheet, ["verbal_tics", "口癖"]);
  const userCallName = /【ユーザーの呼び方】\nユーザーを『([^』]+)』と呼ぶ/.exec(sheet)?.[1];
  return { firstPerson, secondPerson, endings, tics, ...(userCallName ? { userCallName } : {}) };
};

export type VoiceResult = {
  ok: boolean;
  forbiddenPronoun?: string;
  forbiddenAddress?: string;
  // ナレーション（<dialogue> 以外）が自分の名前を三人称の主語にしとる（「さくらは微笑んだ」）。
  thirdPersonSelf?: string;
  endingsMismatch?: boolean;
};

// 自分の名前が主語・所有として出る形。2026-09-05 v2 arm（CI 33938927486）の Sakura は全ターン
// 「さくらは…」「さくらの胸が…」の小説調で、視点が本人から外れた。名前だけの出現（相手が名前を
// 呼ぶ台詞の引用など）は拾わんよう、格助詞つきに限る。
const SELF_SUBJECT_PARTICLES = ["は", "が", "の", "を", "に"];

// 「桜庭 さくら」のような姓名は分けて、どちらの呼び方でも拾う。1 字の名（「鈴」）は「鈴の音」のような
// 普通名詞と区別がつかんので対象外にする。
const MIN_SELF_NAME_LENGTH = 2;

const findThirdPersonSelf = (
  narration: string,
  selfName: string | undefined,
): string | undefined => {
  if (!selfName) return undefined;
  const names = selfName.split(/\s+/).filter((part) => part.length >= MIN_SELF_NAME_LENGTH);
  for (const name of names) {
    for (const particle of SELF_SUBJECT_PARTICLES) {
      const form = `${name}${particle}`;
      if (narration.includes(form)) return form;
    }
  }
  return undefined;
};

// シートに無い一人称のバリエーション。シート側の一人称と重なるものは判定から除く。
const FIRST_PERSON_PRONOUNS = ["私", "わたし", "あたし", "俺", "僕", "うち", "自分", "余", "拙者"];

// シートに無い二人称のバリエーション。シート側の二人称と重なるものは判定から除く。
const SECOND_PERSON_PRONOUNS = ["あなた", "貴方", "貴女", "あんた", "きみ", "君", "お前", "そちら"];

const DIALOGUE_PATTERN = /<dialogue>([\S\s]*?)<\/dialogue>/g;

const stripDialogue = (text: string): string => text.replace(DIALOGUE_PATTERN, "");

const extractDialogue = (text: string): string =>
  [...text.matchAll(DIALOGUE_PATTERN)].map((match) => match[1]).join("\n");

// 語尾の「〜」を外して素の語尾だけにする（"〜だわ" → "だわ"）。dialogue 側は「〜」を付けん。
const bareEnding = (ending: string): string => ending.replace(/^[~〜]/, "").trim();

// endings は warning 用（judgeChunk では reasons に入れず、ok を落とさん）。判定材料が無い
// （dialogue 無し／シートに speech_endings 指定無し）時は undefined を返し、既存の
// `toEqual({ ok: true })` 形式のテスト（endings 未指定シート）を壊さんようにする。
const hasEndingsMismatch = (dialogue: string, endings: string[]): boolean | undefined => {
  if (dialogue.length === 0 || endings.length === 0) return undefined;
  return !endings.some((ending) => dialogue.includes(bareEnding(ending)));
};

// voice の判定対象:
// - 一人称: <inner>・タグ外ナレーション（<action> を含む）に加えて <dialogue> も見る。
//   相手・場面で呼び方が揺れるのは二人称の方だけで、自分を呼ぶ一人称はシート固定なので、
//   台詞の中の別一人称（「あたし」キャラが「私…」と言う等）は逸脱。ただし「自分」は
//   台詞でも再帰用法（「自分の気持ち」）が普通に出るので台詞では見ん。
// - 二人称: 逆に <dialogue> こそが相手を呼ぶ場面なので、そこだけ見る。
// - 語尾: <dialogue> の中身を、シートの speech_endings と突き合わせる（warning のみ）。
const findForbiddenPronoun = (
  narration: string,
  dialogue: string,
  voice: Voice,
): string | undefined => {
  if (voice.firstPerson.length === 0) return undefined;
  return FIRST_PERSON_PRONOUNS.find((pronoun) => {
    if (voice.firstPerson.includes(pronoun)) return false;
    if (occursOutsideCallName(narration, pronoun, voice.userCallName)) return true;
    return pronoun !== "自分" && occursOutsideCallName(dialogue, pronoun, voice.userCallName);
  });
};

const JAPANESE_WORD_CHAR = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ーA-Za-z0-9_]/u;
// 接続できる助詞・接尾辞だけを代名詞の右側へ許す。日本語は空白で区切らないので、
// この判定がないと「次郎君」の敬称を二人称「君」と読み違える。
const PRONOUN_SUFFIXES = [
  "ばかり",
  "らしい",
  "から",
  "まで",
  "より",
  "だけ",
  "しか",
  "たち",
  "ども",
  "自身",
  "です",
  "等",
  "方",
  "じゃ",
  "は",
  "が",
  "を",
  "に",
  "へ",
  "で",
  "も",
  "の",
  "や",
  "と",
  "ね",
  "よ",
  "な",
  "ぞ",
  "ぜ",
  "だ",
  "か",
  "ら",
];

const hasPronounLeftBoundary = (text: string, at: number): boolean => {
  const previous = text[at - 1];
  if (!previous) return true;
  if (!JAPANESE_WORD_CHAR.test(previous)) return true;
  // 助詞・終助詞の直後は空白が無くても次の語になる（「熱が僕」「ねえ君」）。
  return [
    "は",
    "が",
    "を",
    "に",
    "へ",
    "で",
    "も",
    "の",
    "や",
    "と",
    "ね",
    "よ",
    "な",
    "さ",
    "ぞ",
    "ぜ",
    "わ",
  ].includes(previous);
};

const hasPronounRightBoundary = (text: string, end: number): boolean => {
  const next = text[end];
  if (!next || !JAPANESE_WORD_CHAR.test(next)) return true;
  const rest = text.slice(end);
  for (const suffix of PRONOUN_SUFFIXES) {
    if (!rest.startsWith(suffix)) continue;
    // 「か」だけは疑問・強調の終助詞と、「わた＋しか」の跨ぎを見分ける。
    // 次が日本語の語なら終助詞として読めず、跨ぎ側と見る（「わたしか持って」）。
    if (suffix === "か") {
      const after = text[end + suffix.length];
      return !after || !JAPANESE_WORD_CHAR.test(after);
    }
    return true;
  }
  return false;
};

// token の出現のうち、呼び方の出現範囲に全体が収まらず、かつ代名詞として読めるものが1つでもあるか。
// 呼び方に含まれる語（「うちださん」の「うち」、「太郎君」の「君」）だけを許し、呼び方と別に
// 出た語や、呼び方より長い語（呼び方「わた」に対する「わたし」）は検査に残すため、文字列の
// 置換でなく範囲で判定する。
const occursOutsideCallName = (text: string, token: string, callName?: string): boolean => {
  const ranges: Array<[number, number]> = [];
  if (callName) {
    for (let at = text.indexOf(callName); at !== -1; at = text.indexOf(callName, at + 1)) {
      ranges.push([at, at + callName.length]);
    }
  }
  for (let at = text.indexOf(token); at !== -1; at = text.indexOf(token, at + 1)) {
    const end = at + token.length;
    if (ranges.some(([from, to]) => from <= at && end <= to)) continue;
    if (hasPronounLeftBoundary(text, at) && hasPronounRightBoundary(text, end)) return true;
  }
  return false;
};

const findForbiddenAddress = (dialogue: string, voice: Voice): string | undefined => {
  if (voice.secondPerson.length === 0) return undefined;
  return SECOND_PERSON_PRONOUNS.find(
    (pronoun) =>
      !voice.secondPerson.includes(pronoun) &&
      occursOutsideCallName(dialogue, pronoun, voice.userCallName),
  );
};

// 語りの視点（#347）。first 以外では地の文が名前を主語にするのが正しい（三人称）か、
// 相手の目に映る形で名前が出る（二人称）ので、名前を主語にした語りを不合格にしない。
export type VoicePov = "first" | "second" | "third";

export const voiceCheck = (
  text: string,
  voice: Voice,
  selfName?: string,
  pov?: VoicePov,
): VoiceResult => {
  const narration = stripDialogue(text);
  const dialogue = extractDialogue(text);
  const forbiddenPronoun = findForbiddenPronoun(narration, dialogue, voice);
  const forbiddenAddress = findForbiddenAddress(dialogue, voice);
  // 二人称・三人称で許すのは <action> の名前主語だけ。<inner> は視点に関係なく
  // 一人称なので、action だけ外した残りへ従来の検査を残す。
  const narrationWithoutAction = narration.replace(/<action>[\s\S]*?<\/action>/g, "");
  const thirdPersonSelf =
    pov && pov !== "first"
      ? findThirdPersonSelf(narrationWithoutAction, selfName)
      : findThirdPersonSelf(narration, selfName);
  const endingsMismatch = hasEndingsMismatch(dialogue, voice.endings);

  return {
    ok: !forbiddenPronoun && !forbiddenAddress && !thirdPersonSelf,
    forbiddenPronoun,
    forbiddenAddress,
    thirdPersonSelf,
    endingsMismatch,
  };
};
