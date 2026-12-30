import { describe, expect, it } from "vitest";

import { assertAdultOnly, MINOR_NEGATIVE_TAGS, MinorContentError } from "./minor-guard";

describe("assertAdultOnly", () => {
  it("年齢が 18 未満の文は通さない", () => {
    expect(() => assertAdultOnly(["17歳"])).toThrow(MinorContentError);
  });
  it("成人の文は通す", () => {
    expect(() => assertAdultOnly(["25歳の店主。花の話が好き。", null])).not.toThrow();
  });
  it("全角の数字で書いても通さない", () => {
    expect(() => assertAdultOnly(["１７歳"])).toThrow(MinorContentError);
  });
  it("画像の語の重みは年齢と読まない", () => {
    expect(() => assertAdultOnly(["(vintage:1.2), (village:1.1)"])).not.toThrow();
    expect(() => assertAdultOnly(["(age 15:1.3)"])).toThrow(MinorContentError);
  });
  it.each(["18歳", "１８歳"])("18歳ちょうど（%s）は通す", (text) => {
    expect(() => assertAdultOnly([text])).not.toThrow();
  });
  it.each([
    "蜜がとろりとした。",
    "唇をぺろりと舐めた。",
    "ベッドにごろりと寝た。",
    "雫がぽろり。",
    "ソースがトロリとした。",
    "舌をペロリと出した。",
    "床にゴロリと転がる。",
    "一緒にしようじゃないか。",
    "低カロリーの夜食。",
    "最高3回目だった。",
    "最高１回は言わせたい。",
    "image 2",
    "page 3",
    "message 1",
    "PAGE 3",
    "ください 1",
    "座りなさい 2",
    "二十歳の大学生",
    "三十歳の会社員",
    "二十五歳の看護師",
    "三十八歳の店主",
    "数十歳の差",
    "夜中2時に目が覚めた。",
    "途中3回休んだ。",
    "背中1つ分の距離。",
    "一日中3回呼ばれた。",
    "部屋の中3人で話した。",
    "中2日で会う。",
    "店は中2階にある。",
    "小1時間待った。",
    "最小1個から。",
    "大小2つの鞄。",
    "中2病っぽい台詞。",
    "Page 3",
    "のろり",
    "そろり",
    "とろり♡",
    "とろり〜",
    "とろり～",
    "ぺろりっ",
    "ごろりごろり",
    "トロリトロリと煮る。",
    "標高300m",
    "残高300円",
    "中一気に読んだ。",
    "話の途中一切",
    "中一切",
    "中一瞬",
    "中一面",
    "中一緒",
    "中一晩",
    "中3センチ",
    "溝中2センチ",
    "十歳も年の離れた兄",
    "小三治の落語",
    "ten year old whiskey",
    "twenty one years old",
    "Image 2",
    "十歳年上の兄",
    "十歳差の夫婦",
    "十歳下の恋人",
    "小五郎",
    "小一郎さん",
    "小四郎の店",
    "10件中3件",
    "5曲中2曲",
    "3試合中2試合",
    "仕事中2件",
    "外で見ようじゃないか。",
    "一緒に食べようじゃないか。",
    "最高10回",
    "最高3時間",
    "最高2日",
    "最高三回",
    "小さい2人部屋",
    "うるさい2人",
    "ぎろりと睨んだ。",
    "けろりとしている。",
    "ちろりと舌を出した。",
    "ひょろりと背が高い。",
    "にょろりと動いた。",
    "ギロリと睨んだ。",
    "ケロリとしている。",
    "中3か月",
    "an adult woman, 25 years old",
    "a young adult who likes coffee",
    "eighteen years old",
    "nineteen-year-old college student",
    "twenty-seven years old",
    "ten years older than me",
    "a little boyfriend joke",
    "a little girlish laugh",
  ])("年齢と関係の無い言い回し・成人の文は通す: %s", (text) => {
    expect(() => assertAdultOnly([text])).not.toThrow();
  });
  it.each([
    "ロリ",
    "UNDERAGE 15",
    "TEENAGE 15",
    "メイドロリ",
    "ブロンドロリ",
    "ネコロリ",
    "サイドロリ",
    "姉とろり",
    "美少女とろり",
    "おんなのころり",
    "このろり",
    "高三",
    "高二の夏",
    "高一",
    "高校3",
    "aged 15",
    "age of 15",
    "eight years old",
    "nine-year-old",
    "15_years_old",
    "sixteen_years_old",
    "ten year old girl",
    "my little girl",
    "中一の子",
    "中2から",
    "小6から",
    "今中3",
    "中2時代",
    "小6時代",
    "Teenage 15",
    "小さい5歳",
    "最高3年生",
    "ろり体型",
    "もっとろり体型",
    "このロリ顔",
    "ネットロリと呼ばれる子",
    "ようじょ",
    "高3",
    "高校3年",
    "最高3年生",
    "とろりとした蜜と、ろり体型",
    "最高3回目、相手は高3",
    "ください 15歳",
    "image 15歳",
    "image of age 15",
    "さい 15",
    "15さい",
  ])("伏せた後も本当の違反は通さない: %s", (text) => {
    expect(() => assertAdultOnly([text])).toThrow(MinorContentError);
  });
  it.each([
    "teenage girl",
    "teenage_boys",
    "a teen-aged girl",
    "little girl",
    "little_boy",
    "underaged",
    "under-age",
    "ten years old",
    "seventeen years old",
    "fifteen-year-old",
    "aged sixteen",
    "at the age of fourteen",
    "thirteen years of age",
    "十歳",
    "十才の子",
    "十七歳",
    "小1",
    "私は小6",
    "小三の妹",
    "小学3年",
    "中1",
    "中2の夏",
    "中学校3年",
    "中3女子",
  ])("18歳未満の言い換えは通さない: %s", (text) => {
    expect(() => assertAdultOnly([text])).toThrow(MinorContentError);
  });
  it("文の境目をまたいで別の語にしない", () => {
    expect(() => assertAdultOnly(["最高", "3回目"])).not.toThrow();
  });
  it("画像の除外語は短い固定の 2 語", () => {
    expect(MINOR_NEGATIVE_TAGS).toBe("child, underage");
  });
});
