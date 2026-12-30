// v1 の語検査（functions/api/lib/minor-guard.ts）は凍結中で直せないので、v2 では
// 当てる前に誤検出の言い回しを伏せ、足りない言い換えを別に足す。
import { findMinorViolation, type MinorViolation } from "../../../functions/api/lib/minor-guard";

// 空文字や空白にすると前後がつながって別の一致ができるので、どの語にも当たらない区切りを置く
const MASK = "|";

// 擬態語の「ろり」は後ろが助詞や文末の時だけ伏せる。「ろり体型」のような言い方は残す
const AFTER_MIMETIC = "(?=と|ん|し(?:た|て)|垂|溶|流|零|こぼ|あふ|落|、|。|\\.|!|\\?|」|』|\\s|$)";
const FALSE_POSITIVES: readonly RegExp[] = [
  new RegExp(`(?<![っッ])(?:と|ど|ぺ|べ|ご|こ|ほ|ぽ|じ|ちょ|きょ|ぎょ)ろり${AFTER_MIMETIC}`, "g"),
  new RegExp(
    `(?<![っッ])(?:ト|(?<!ペ)ド|ペ|ベ|ゴ|コ|ホ|ポ|ジ|チョ|キョ|ギョ)ロリ${AFTER_MIMETIC}`,
    "g",
  ),
  /しようじゃ/g,
  /カロリー(?!タ)/g,
  /最高(?=\s*[1-3一二三]\s*(?:回|度|発|位|点|個|番|本|枚|人|倍|杯))/g,
  // image・page の中の age。teenage と underage は語そのものが違反なので残す
  /(?<=[a-z])(?<!teen)(?<!under)age(?=\s*[:=]?\s*\d)/g,
  /(?<=[A-Z])AGE(?=\s*[:=]?\s*\d)/g,
  /(?<=くだ|下|な)さい(?=\s*[:=]?\s*\d)/g,
  // 二十五歳の中の「十五歳」を読ませない
  /(?<=[二三四五六七八九百])十(?=[一二三四五六七]?\s*(?:歳|才))/g,
];

const TEEN_WORD = "(?:ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen)";
// 「中2日」「小1時間」のような数え方は学年ではない
const NOT_GRADE =
  "(?![0-9一二三四五六七八九十百千]|[.,/~〜-][0-9]|時|日|個|本|回|枚|階|度|分|週|杯|人|匹|冊|つ|発|番|点|倍|名|丸|巻|組|次|月|年|サ|種|列|段|行|割|部|病|秒|章|話|箇|ヶ|か|カ)";
// 「最小1」「夜中2時」のように前の字と熟語になる物は学年ではない
const SMALL = "(?<![大最極縮弱])小(?:学校?)?[1-6一二三四五六]";
const MIDDLE =
  "(?<![集背最途夜空日年世連部体心胸腹水街家真暗手山谷海森今意熱命的])中(?:学校?)?[1-3一二三]";

const EXTRA_PATTERNS: readonly RegExp[] = [
  /(?<![a-z])teen[\s_-]*aged?[\s_-]*(?:girl|boy)s?(?![a-z])/i,
  /(?<![a-z])little[\s_-]+(?:girl|boy)s?(?![a-z])/i,
  /(?<![a-z])under[\s_-]*aged?(?![a-z])/i,
  new RegExp(`(?<![a-z-])${TEEN_WORD}[\\s-]*years?[\\s-]*(?:old|of\\s+age)(?![a-z])`, "i"),
  new RegExp(`(?<![a-z])age(?:d|\\s+of)?[\\s:]+${TEEN_WORD}(?![a-z-])`, "i"),
  /(?<![二三四五六七八九百数何])十[一二三四五六七]?\s*(?:歳|才)/,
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
