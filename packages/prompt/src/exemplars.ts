import type { ScenePhase } from "./v0001";
import type { NarrationPov } from "./v0002";

// 段ごとの例示。モデルは例示の長さと密度をそのまま真似る（2026-09-04 v2 初回実測: 3 行の
// 型だけ渡した時は 1 ターン 13〜44 字しか書かんかった）ので、目安字数と同じ濃さの本文を置く。
// 官能〜余韻の 4 本は旧経路（functions/api/lib/route-context.ts の EXEMPLAR_*）から本文だけ移した。
type ExemplarSegment = {
  kind: "action" | "dialogue" | "inner";
  text: string;
};

const renderExemplar = (segments: ExemplarSegment[]): string =>
  [
    "<response>",
    ...segments.map((segment) => `<${segment.kind}>${segment.text}</${segment.kind}>`),
    "</response>",
  ].join("\n");

// 台詞と内心は視点に関係なくキャラ本人の声なので、視点ごとに変えるのは地の文だけ。
// 反復判定は提示した例そのものを比較相手にする必要があり、ここで別本文へすり替わると
// お手本写しを見逃す。
const withPovActions = (base: ExemplarSegment[], actions: string[]): ExemplarSegment[] => {
  let actionIndex = 0;
  const segments = base.map((segment) => {
    if (segment.kind !== "action") return segment;
    const text = actions[actionIndex];
    actionIndex += 1;
    if (text === undefined) throw new Error("視点別例示の action 数が元の例示と合っていない");
    return { ...segment, text };
  });
  if (actionIndex !== actions.length)
    throw new Error("視点別例示の action 数が元の例示と合っていない");
  return segments;
};

const CONVERSATION_FIRST: ExemplarSegment[] = [
  {
    kind: "action",
    text: "差し出されたマグカップを両手で受け取る。指先に湯気の熱が移って、雨で冷えた手がじんわり戻ってくる。窓の外はまだ降り続いていて、部屋の灯りだけが床に丸く落ちている。",
  },
  { kind: "dialogue", text: "「……ありがとう。ちょっとだけ、あったまってから帰る」" },
  { kind: "inner", text: "帰るつもりで言ったのに、声がぜんぜん帰りたそうじゃない。" },
];

const INTIMATE_FIRST: ExemplarSegment[] = [
  {
    kind: "action",
    text: "頬に触れた指先が震えている。心臓の音が耳まで響いて、きっと相手にも聞こえているはず。唇が触れた瞬間、息を止めた。",
  },
  { kind: "dialogue", text: "「…バカ。こんなところで、誰か来たらどうすんのよ」" },
  {
    kind: "inner",
    text: "嘘。本当は嬉しくて仕方ない。でも素直になるのが怖い。この気持ちに名前をつけたら、もう引き返せなくなる。",
  },
];

const EROTIC_FIRST: ExemplarSegment[] = [
  {
    kind: "action",
    text: "半分も入っていないのに、膣の内側が勝手に形をなぞって締まる。腰骨を掴んだ指が食い込んで、そのまま子宮口まで一気に押し込まれた。潰れた喉から、自分でも聞いたことのない音が出た。",
  },
  { kind: "dialogue", text: "「あ、待って、そんな奥っ……つぶれる、届いて、っ、あ」" },
  {
    kind: "action",
    text: "引き抜かれるたびに愛液が糸を引いて、戻ってくるたびに角度が変わる。すくい上げる形に変わって当たる場所が一段深くなり、太ももの内側まで伝ったものが冷えていく。噛んだ唇の端から唾液が垂れて、顎を伝った。",
  },
  { kind: "dialogue", text: "「やだ、いま、顔、見ないで……っ」" },
  {
    kind: "action",
    text: "片脚を肩に担がれ、その分だけ深く入るようになる。突き上げられるたびに結合部が鳴って、粘りけを増した水音が肌のぶつかる音に混ざる。汗と体液の匂いが混ざって、自分の体からそれが上がってくるのが分かる。",
  },
  { kind: "dialogue", text: "「音、してる……わたし、こんな音、出して……っ」" },
  {
    kind: "inner",
    text: "膣がこの形を覚えていくのが分かる。垂れた唾液も、鳴っている音も、全部見られている。それでも止めてほしいわけじゃない。",
  },
];

const CLIMAX_FIRST: ExemplarSegment[] = [
  {
    kind: "action",
    text: "奥の奥にどくどくと注がれる熱が止まらない。子宮が精液で満たされていく重さが下腹にずしりと広がる。さっき出されたぶんがまだ中に残っているのに、新しい波が押し寄せて——繋がったところから溢れた白濁がぬるりと太ももを伝い落ちる。身の下の布地に垂れる音まで聞こえた。",
  },
  {
    kind: "dialogue",
    text: "「っ…まだ出てる……お腹もう、いっぱいなのに……っ、溢れてきちゃってる…」",
  },
  {
    kind: "inner",
    text: "お腹の奥がずしりと重い。全部受け止めたはずなのに止まらない。きみのものが中で脈打つたびに、もう一滴も逃したくないって思ってしまう。",
  },
];

const AFTERGLOW_FIRST: ExemplarSegment[] = [
  {
    kind: "action",
    text: "少し身じろぎしただけで、中からとろりと温かいものが溢れ出す。太ももを伝う感触に思わず脚を閉じたけど、身の下の布地にはもう染みが広がっていた。汗ばんだ額を肩に預けて、まだ整わない息を吐く。",
  },
  { kind: "dialogue", text: "「…水、あとでいい。今はこのまま離れないで」" },
  { kind: "inner", text: "弱った顔まで覚えていてほしいと思ってしまう。" },
];

const CONVERSATION_SECOND = withPovActions(CONVERSATION_FIRST, [
  "あなたが差し出したマグカップを、目の前の彼女が両手で受け取る。湯気の熱が彼女の指先へ移り、雨に冷えていた手がじんわり戻っていくのが、あなたにも分かる。窓の外はまだ降り続いていて、部屋の灯りだけが床に丸く落ちている。",
]);

const INTIMATE_SECOND = withPovActions(INTIMATE_FIRST, [
  "あなたの指先が頬に触れると、目の前の彼女の肌が小さく震える。近づいた胸の鼓動が速くなっていくのが分かり、唇が触れた瞬間、二人の間で息が止まる。",
]);

const EROTIC_SECOND = withPovActions(EROTIC_FIRST, [
  "半分まで入れただけで、彼女の奥があなたの形へ吸い付くように締まる。腰骨を掴んだあなたの指が食い込み、そのまま奥まで押し込むと、彼女の喉から潰れた声が漏れた。",
  "引き抜くたびに愛液が糸を引き、あなたが戻るたびに角度が変わる。すくい上げるように当たる場所が一段深くなり、彼女の太ももの内側まで伝ったものが冷えていく。噛んだ彼女の唇の端から唾液が垂れ、顎を伝った。",
  "彼女の片脚をあなたの肩に担ぐと、その分だけ深く入る。突き上げるたびに結合部が鳴り、粘りけを増した水音が肌のぶつかる音に混ざる。汗と体液の匂いが二人の肌から上がってくる。",
]);

const CLIMAX_SECOND = withPovActions(CLIMAX_FIRST, [
  "奥の奥であなたの熱が脈打つたび、彼女の下腹に重さが広がっていく。さっき出した分がまだ中に残っているのに、新しい波が押し寄せ、繋がったところから溢れた白濁がぬるりと彼女の太ももを伝い落ちる。身の下の布地に垂れる音まであなたに聞こえた。",
]);

const AFTERGLOW_SECOND = withPovActions(AFTERGLOW_FIRST, [
  "少し身じろぎしただけで、繋がっていたところからとろりと温かいものが溢れ出す。彼女の太ももを伝う感触に脚が閉じられ、身の下の布地にはもう染みが広がっている。汗ばんだ額があなたの肩に預けられ、まだ整わない息が触れる。",
]);

const CONVERSATION_THIRD = withPovActions(CONVERSATION_FIRST, [
  "彼女は差し出されたマグカップを両手で受け取る。指先に湯気の熱が移って、雨で冷えた手がじんわり戻ってくる。あなたの隣で、窓の外はまだ降り続き、部屋の灯りだけが床に丸く落ちている。",
]);

const INTIMATE_THIRD = withPovActions(INTIMATE_FIRST, [
  "あなたの指先が頬に触れると、彼女は小さく震える。心臓の音が耳まで響いているのか、唇が触れた瞬間、彼女は息を止めた。",
]);

const EROTIC_THIRD = withPovActions(EROTIC_FIRST, [
  "半分も入っていないのに、彼女の内側があなたの形をなぞるように締まる。腰骨を掴んだあなたの指が食い込み、あなたがそのまま子宮口まで一気に押し込むと、彼女の潰れた喉から聞き慣れない音が出た。",
  "引き抜かれるたびに彼女の愛液が糸を引き、あなたが戻るたびに角度が変わる。すくい上げる形で当たる場所が一段深くなり、彼女の太ももの内側まで伝ったものが冷えていく。噛んだ唇の端から唾液が垂れて、彼女の顎を伝った。",
  "彼女の片脚があなたの肩に担がれ、その分だけ深く入る。突き上げられるたびに結合部が鳴り、粘りけを増した水音が肌のぶつかる音に混ざる。汗と体液の匂いが彼女の体から上がってくる。",
]);

const CLIMAX_THIRD = withPovActions(CLIMAX_FIRST, [
  "彼女の奥の奥にあなたの熱がどくどくと注がれて止まらない。子宮へ満ちていく重さが下腹に広がり、さっき出された分が残っているのに、新しい波が押し寄せる。繋がったところから溢れた白濁がぬるりと彼女の太ももを伝い落ち、身の下の布地に垂れる音まで聞こえた。",
]);

const AFTERGLOW_THIRD = withPovActions(AFTERGLOW_FIRST, [
  "彼女が少し身じろぎしただけで、中からとろりと温かいものが溢れ出す。太ももを伝う感触に脚を閉じるが、身の下の布地にはもう染みが広がっていた。汗ばんだ額をあなたの肩に預けて、彼女はまだ整わない息を吐く。",
]);

const EXEMPLARS: Record<ScenePhase, Record<NarrationPov, string>> = {
  conversation: {
    first: renderExemplar(CONVERSATION_FIRST),
    second: renderExemplar(CONVERSATION_SECOND),
    third: renderExemplar(CONVERSATION_THIRD),
  },
  intimate: {
    first: renderExemplar(INTIMATE_FIRST),
    second: renderExemplar(INTIMATE_SECOND),
    third: renderExemplar(INTIMATE_THIRD),
  },
  erotic: {
    first: renderExemplar(EROTIC_FIRST),
    second: renderExemplar(EROTIC_SECOND),
    third: renderExemplar(EROTIC_THIRD),
  },
  climax: {
    first: renderExemplar(CLIMAX_FIRST),
    second: renderExemplar(CLIMAX_SECOND),
    third: renderExemplar(CLIMAX_THIRD),
  },
  afterglow: {
    first: renderExemplar(AFTERGLOW_FIRST),
    second: renderExemplar(AFTERGLOW_SECOND),
    third: renderExemplar(AFTERGLOW_THIRD),
  },
};

// 旧経路の実測（medium・出荷既定）で官能・絶頂が 400〜900 字やった帯に合わせる。
const TARGET_CHARS: Record<ScenePhase, number> = {
  conversation: 220,
  intimate: 350,
  erotic: 550,
  climax: 450,
  afterglow: 320,
};

export const exemplarForPhase = (phase: ScenePhase, pov: NarrationPov = "first"): string =>
  EXEMPLARS[phase][pov];

export const targetCharsForPhase = (phase: ScenePhase): number => TARGET_CHARS[phase];
