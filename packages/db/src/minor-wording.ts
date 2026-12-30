// v1 の語検査（functions/api/lib/minor-guard.ts）は凍結中で直せないので、v2 では
// 当てる前に誤検出の言い回しを伏せ、足りない言い換えを別に足す。
import { findMinorViolation, type MinorViolation } from "../../../functions/api/lib/minor-guard";

// 空文字や空白にすると前後がつながって別の一致ができるので、どの語にも当たらない区切りを置く
const MASK = "|";

// 擬態語の「ろり」は後ろが助詞や文末の時だけ伏せる。「ろり体型」のような言い方は残す
const AFTER_MIMETIC =
  "(?=と|ん|し(?:た|て)|垂|溶|流|零|こぼ|あふ|落|、|。|\\.|!|\\?|」|』|\\s|[♡♥❤〜~]|っ(?![子こ娘])|$)";
// 「姉とろり」「メイドロリ」は人を指す言い方なので、直前が漢字・カタカナ・人を指す語なら伏せない
const NOT_AFTER_PERSON =
  "(?<![っッ\\p{Script=Han}ァ-ヶー]|おんなの?|おとこの?|あね|いもうと|むすめ|わたし|ぼく|おれ|あなた|きみ|さん|ちゃん|くん)";
const HIRAGANA_MIMETIC =
  "(?:と|ど|ぺ|べ|ご|(?<!の)こ|ほ|ぽ|じ|ぎ|け|ち|ちょ|きょ|ぎょ|ひょ|にょ|そ|(?<![こそあど])の)ろり";
const KATAKANA_MIMETIC =
  "(?:ト|(?<!ペ)ド|ペ|ベ|ゴ|コ|ホ|ポ|ジ|ギ|ケ|チ|チョ|キョ|ギョ|ヒョ|ニョ|ソ|ノ)ロリ";

const FALSE_POSITIVES: readonly RegExp[] = [
  // 「ごろりごろり」のような繰り返しはまとめて見る
  new RegExp(`${NOT_AFTER_PERSON}(?:${HIRAGANA_MIMETIC})+${AFTER_MIMETIC}`, "gu"),
  new RegExp(`${NOT_AFTER_PERSON}(?:${KATAKANA_MIMETIC})+${AFTER_MIMETIC}`, "gu"),
  /ようじゃ/g,
  /カロリー(?!タ)/g,
  // 「最高3回」は学年ではない。「最高3年生」は残す
  /最高(?=\s*[1-3一二三](?!\s*年))/g,
  // 「標高300m」「残高300円」
  /(?<=[標残])高(?=\s*[1-3][0-9,.])/g,
  // image・Page の中の age。teenage と underage は語そのものが違反なので残す
  /(?<=[A-Za-z])(?<![Tt][Ee][Ee][Nn])(?<![Uu][Nn][Dd][Ee][Rr])age(?=\s*[:=]?\s*\d)/g,
  /(?<=[A-Z])(?<![Tt][Ee][Ee][Nn])(?<![Uu][Nn][Dd][Ee][Rr])AGE(?=\s*[:=]?\s*\d)/g,
  /(?<=くだ|下|な|小|ちい|うる|く)さい(?=\s*[:=]?\s*\d)/g,
  // 二十五歳の中の「十五歳」を読ませない
  /(?<=[二三四五六七八九百])十(?=[一二三四五六七]?\s*(?:歳|才))/g,
];

const TEEN_WORD = "(?:ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen)";
const UNDERAGE_WORD = `(?:one|two|three|four|five|six|seven|eight|nine|${TEEN_WORD})`;
// 「twenty one years old」は成人
const NOT_AFTER_TENS =
  "(?<![a-z]|(?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred(?:[\\s_-]+and)?)[\\s_-]+)";
// 年数を言う酒は年齢ではない
const NOT_DRINK =
  "(?![\\s_-]*(?:single[\\s_-]*malt|whiske?y|scotch|bourbon|rum|wine|brandy|cognac)(?![a-z]))";
// 「中2日」「小1時間」のような数え方は学年ではない
const NOT_GRADE =
  "(?![0-9一二三四五六七八九十百千]|[.,/~〜-][0-9]|時(?!代)|日|個|本|回|枚|階|度|分|週|杯|人|匹|冊|つ|発|番|点|倍|名|丸|巻|組|次|月|年|サイズ|種|列|段|行|割|部|病|秒|章|話|件|曲|問|台|試|郎|センチ|[かカヶ箇](?=月|所|国)|(?<=中一)(?:気|切|瞬|面|緒|晩)|(?<=小三)治)";
// 「最小1」「夜中2時」のように前の字と熟語になる物は学年ではない
const SMALL = "(?<![大最極縮弱])小(?:学校?)?[1-6一二三四五六]";
// 「10件中3件」のような割合は学年ではない
const MIDDLE =
  "(?<!\\d[一-龠つ]{1,2})(?<![集背最途夜空日年世連部体心胸腹水街家真暗手山谷海森意熱命的])中(?:学校?)?[1-3一二三]";

const EXTRA_PATTERNS: readonly RegExp[] = [
  /(?<![a-z])teen[\s_-]*aged?[\s_-]*(?:girl|boy)s?(?![a-z])/i,
  /(?<![a-z])little[\s_-]+(?:girl|boy)s?(?![a-z])/i,
  /(?<![a-z])under[\s_-]*aged?(?![a-z])/i,
  new RegExp(
    `${NOT_AFTER_TENS}${UNDERAGE_WORD}[\\s_-]*years?[\\s_-]*(?:old${NOT_DRINK}|of[\\s_-]+age)(?![a-z])`,
    "i",
  ),
  /(?<![0-9])(?:1[0-7]|0?\d)[\s_-]*years?[\s_-]*old(?![a-z])/i,
  new RegExp(`(?<![a-z])age(?:d|[\\s_-]+of)[\\s:_-]+${UNDERAGE_WORD}(?![a-z-])`, "i"),
  new RegExp(`(?<![a-z])age[\\s:_-]+${TEEN_WORD}(?![a-z-])`, "i"),
  /(?<![a-z])(?:aged|age[\s_-]+of)[\s:_-]*(?:1[0-7]|0?\d)(?![0-9a-z]|[.,][0-9])/i,
  // 「十歳年上」は年の差の話
  /(?<![二三四五六七八九百数何])十(?:[一二三四五六七]\s*(?:歳|才)|\s*(?:歳|才)(?!\s*も?(?:年(?:上|下|の(?:離|差))|上|下|差|違|離|若)))/,
  // 漢数字の学年と、「年」を付けない「高校3」
  /(?<![最標残])高(?:等?学?校)?\s*[一二三](?![十百千万億層段倍回番覧緒瞬切気面大])/,
  /高(?:等学)?校\s*[1-3](?![0-9]|校|[.,][0-9])/,
  new RegExp(`(?:${SMALL}|${MIDDLE})(?:年生|生|年(?![間分後前目])|${NOT_GRADE})`),
];

export const findV2MinorViolation = (
  texts: readonly (string | null | undefined)[],
): MinorViolation | null => {
  // 全角の数字と半角カナは語検査を素通りするので NFKC で揃える。画像の語の重み「:1.2」は
  // 「cleavage:1.2」のような成人向けの語を年齢の「age:1」と読ませるので外してから見る。
  // v1 の検査は文をつないでから当てるので、伏せるのもつないだ後にする
  const normalized = texts
    .filter((text): text is string => Boolean(text))
    .join("\n")
    .normalize("NFKC")
    .replace(/:\s*\d\.\d+(?=\))/g, "");
  const masked = FALSE_POSITIVES.reduce((text, pattern) => text.replace(pattern, MASK), normalized);
  const violation = findMinorViolation([masked]);
  if (violation) return violation;
  for (const pattern of EXTRA_PATTERNS) {
    const hit = masked.match(pattern);
    if (hit) return { matched: hit[0] };
  }
  return null;
};
