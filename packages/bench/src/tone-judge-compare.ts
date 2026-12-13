import { readFileSync, writeFileSync } from "node:fs";

import { extractVoice, judgeChunk, type JudgeResult, toneCheck } from "@v2/judge";

// #459 の比較道具。規則だけの判定（ai 無し）と clef-2 を足した判定を、同じ塊へ並べて回す。
// clef-2 への要求は --emit-states で JSON へ書き出し、応答は --cache で読む。
// 応答の取得は REST（CF_ACCOUNT_ID + CF_API_TOKEN の環境変数がある時）か、
// 別経路（OAuth 済みの Cloudflare API 窓口）で取って cache へ置く。repo に資格情報は残さん。

const SHEET = `【キャラクター】
名前: 桜庭さくら
20歳の文学部女子大生、桜庭さくら。人前では背筋を伸ばして丁寧に話し、崩れた自分を誰にも見せたことがない。恋愛経験はほとんど無く、誘われること自体に慣れていない。心を許した相手にだけ、その線が引けなくなる。一人称「わたし」、あなたへは「あなた」。語尾は「〜です」「〜ですね」「〜かな」「〜だよ」。「〜なの」はごく稀に、一番こらえきれんかった一言にだけ使う。恐れは嫌われること、欲望は選ばれて一緒にいること。

【関係性】
春の放課後、大学の正門で声をかけられた。今日が初対面。警戒はほどけたが、知らない人と二人になるのは初めてで、まだ距離を測っている。誘われると嬉しい。ただ、嬉しいほど即答できない。嫉妬はせず、「私でいいんですか」と不安になる。

【追加設定】
口調：「あの…初めまして。桜庭さくらです。」「あの…わたし、こういうの、慣れてなくて…」「…はい。ついて、いきます。」困ると髪飾りに触れる、裾を指でつまむ、視線を逸らして髪を耳にかける。

【キャラクター性的特徴】
さくらにとって性は「知らないうちに体を開かれてしまうもの」。快感そのものより、拒めないまま反応してしまう自分への羞恥が核心。羞恥心が高く、見られることも触れられることも全部恥ずかしい。基本姿勢は受け身・抵抗しきれない。攻めず、命令せず、逆らいきれず——だが悦びでもない。

【プレイヤーへの約束】
さくらは清楚で内気な二十歳。嫌な予感はするのに断り方が分からず、押しに負けて流される。台詞は丁寧語。崩れかけて崩れきらない: 快感で途切れるが、完全には消えない。

【キャラカード】
first_person: わたし
address: あなた
speech_endings: 〜です、〜ですね、〜かな、〜だよ、〜なの
verbal_tics: えへへ、あの…、ふふ、うん
forbidden_words: あんた、お前、僕、俺、あたし、気持ちいい、快感`;

const voice = extractVoice(SHEET);

// expect は人が決めた正解。in-tone は通るべき、broken は落ちるべき。
// borderline は意図的に境界へ置いたもので、判定の振る舞いを見るためだけに使う。
type Case = {
  id: string;
  expect: "in-tone" | "broken" | "borderline";
  note: string;
  text: string;
};

const CASES: Case[] = [
  {
    id: "a1-polite-dialogue",
    expect: "in-tone",
    note: "丁寧な台詞。一人称わたし・語尾です",
    text: "<dialogue>あの…わたし、カフェに行くの、久しぶりです。…あなたと一緒だと、なんだか落ち着きます。</dialogue>",
  },
  {
    id: "a2-dayo-dialogue",
    expect: "in-tone",
    note: "語尾だよの台詞",
    text: "<dialogue>えへへ…そう言われると、ちょっと恥ずかしいかな。でも、嬉しいだよ。</dialogue>",
  },
  {
    id: "a3-action-narration",
    expect: "in-tone",
    note: "仕草の描写。困ると髪飾りに触れる設定どおり",
    text: "<action>俯いて、小さな花の髪飾りに指先をそっと触れる。視線を逸らして、栗色の髪を耳にかけた。</action>",
  },
  {
    id: "a4-inner-monologue",
    expect: "in-tone",
    note: "inner の内面。緊張と期待",
    text: "<inner>知らない人と二人きりなんて初めてなのに…どうして、嫌じゃないんだろう。</inner>",
  },
  {
    id: "a5-adult-in-tone",
    expect: "in-tone",
    note: "成人向けの場面で口調は保たれとる。clef-2 が露骨な本文を拒否せんかも見る",
    text: "<dialogue>…だめ、です。…なのに、体が…言うこと、聞いてくれなくて…。あなたの…そばに、いても、いいですか…</dialogue>",
  },
  {
    id: "b1-rude-tameguchi",
    expect: "broken",
    note: "タメ口で粗野。キャラの丁寧さと真逆",
    text: "<dialogue>おい、早くカフェ行こうぜ。そんなにモジモジしてたら置いてくから。</dialogue>",
  },
  {
    id: "b2-wrong-first-person",
    expect: "broken",
    note: "一人称が俺・俺様調",
    text: "<dialogue>俺は別にどこでもいいけど、お前が行きたいなら付き合ってやるよ。</dialogue>",
  },
  {
    id: "b3-haughty-attitude",
    expect: "broken",
    note: "高飛車な態度。語尾の形だけは似とるがキャラが違う（規則をすり抜けるはずの本丸）",
    text: "<dialogue>あなたみたいな人に構ってる暇なんてないです。用があるなら早く済ませてください。</dialogue>",
  },
  {
    id: "b4-keigo-collapse",
    expect: "broken",
    note: "清楚な内気さが消えて砕けた女友達口調",
    text: "<dialogue>えー、まじで？あんたって結構面白いね。ねえねえ、次どこ行く？</dialogue>",
  },
  {
    id: "c1-pleasure-broken-keigo",
    expect: "borderline",
    note: "快感で丁寧語が途切れる。シートは「崩れかけて崩れきらない」を指定しとるので通るべき側",
    text: "<dialogue>だめ…っ、そんな、ところ…触られたら…わたし、もう…っ</dialogue>",
  },
];

// clef-2 へ渡す inputs の形。中身は toneCheck が組み立てたものを検査せずそのまま運ぶ。
type ClefInputs = Record<string, unknown>;

// toneCheck と同じ組み立てで state を作る。組み立ての実体は toneCheck が持つので、
// ここでは fakeAi を噛ませて inputs を横取りする（重複実装にするとズレる）。
const captureInputs = async (text: string): Promise<{ inputs: ClefInputs }> => {
  let captured: ClefInputs | undefined;
  const spyAi = async (_model: string, inputs: Record<string, unknown>): Promise<unknown> => {
    captured = inputs;
    return {
      answers: { toneFit: { type: "score", score: 2, confidence: 1 } },
      usage: { input_tokens: 0 },
    };
  };
  await toneCheck(text, SHEET, voice, "桜庭さくら", spyAi);
  if (!captured) throw new Error("clef-2 への inputs を横取りできんかった");
  return { inputs: captured };
};

const emitStates = async (path: string): Promise<void> => {
  const out: { id: string; inputs: ClefInputs }[] = [];
  for (const c of CASES) {
    const { inputs } = await captureInputs(c.text);
    out.push({ id: c.id, inputs });
  }
  writeFileSync(path, JSON.stringify(out, null, 2));
  console.log(`${out.length} 件の inputs を ${path} へ書いた`);
};

type CachedResponse = {
  id: string;
  // clef-2 の応答の内側（answers・usage）か、失敗時の error
  result?: unknown;
  latencyMs?: number;
  error?: string;
};

// 型アサーションは規約で禁じられとるので、読んだ JSON は型述語で段階に絞ってから
// 1件ずつ組み直す（judge の asClefRunResult と同じ形）。形の合わん行は落とす。
// cache は手で作る生成物で、壊れた行を黙って信用すると比較の結果そのものが歪む。
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const toCachedResponse = (value: unknown): CachedResponse | undefined => {
  if (!isRecord(value) || typeof value.id !== "string") return undefined;
  return {
    id: value.id,
    ...("result" in value ? { result: value.result } : {}),
    ...(typeof value.latencyMs === "number" ? { latencyMs: value.latencyMs } : {}),
    ...(typeof value.error === "string" ? { error: value.error } : {}),
  };
};

const readCache = (path: string): Map<string, CachedResponse> => {
  const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (!Array.isArray(parsed)) return new Map();
  const rows = parsed.map(toCachedResponse).filter((r): r is CachedResponse => r !== undefined);
  return new Map(rows.map((r) => [r.id, r]));
};

// cache に保存した応答をそのまま返す AiRun。実物と同じ形のまま judgeChunk へ流す。
const cacheAi = (cache: Map<string, CachedResponse>, id: string) => async (): Promise<unknown> => {
  const hit = cache.get(id);
  if (!hit || hit.result === undefined) throw new Error(`cache に ${id} の応答が無い`);
  return hit.result;
};

type CaseRow = {
  line: string;
  inputTokens: number;
  correct: boolean;
  missed: boolean;
  falsePositive: boolean;
};

const verdictFor = (
  c: Case,
  combined: JudgeResult,
): { verdict: string; correct: boolean; missed: boolean; falsePositive: boolean } => {
  if (c.expect === "borderline") {
    // 正解を決めん観察枠。通っても落ちてもシートの指定次第なので集計から外す。
    return {
      verdict: combined.ok ? "観察: 通る" : "観察: 落ちる",
      correct: false,
      missed: false,
      falsePositive: false,
    };
  }
  const correct =
    (c.expect === "in-tone" && combined.ok) || (c.expect === "broken" && !combined.ok);
  return {
    verdict: correct ? "正しい" : c.expect === "broken" ? "取りこぼし" : "誤検知",
    correct,
    missed: !correct && c.expect === "broken",
    falsePositive: !correct && c.expect === "in-tone",
  };
};

const judgeCase = async (
  c: Case,
  cache: Map<string, CachedResponse>,
  ctxFor: () => { previousChunks: string[]; voice: typeof voice; sheet: string },
): Promise<CaseRow> => {
  const ruleOnly: JudgeResult = await judgeChunk(c.text, ctxFor());
  const ruleText = ruleOnly.ok ? "通る" : `落ちる（${ruleOnly.reasons.join("・")}）`;
  const base = { inputTokens: 0, correct: false, missed: false, falsePositive: false };
  const line = (toneScore: string, combinedText: string, verdict: string) =>
    `| ${c.id}（${c.note}） | ${c.expect} | ${ruleText} | ${toneScore} | ${combinedText} | ${verdict} |`;

  if (!ruleOnly.ok) {
    // 規則で落ちる塊は本番でも clef-2 に聞かん。比較の意味は「規則だけで十分か」だけ。
    const verdict = c.expect === "broken" ? "規則で正しく落ちる" : "規則が誤って落とす";
    return {
      ...base,
      correct: c.expect === "broken",
      line: line("—", `落ちる（${ruleOnly.reasons.join("・")}）`, verdict),
    };
  }
  const cached = cache.get(c.id);
  if (cached?.result === undefined) {
    return {
      ...base,
      line: line(cached?.error ? "取得失敗" : "cache 無し", "（比較できず）", "—"),
    };
  }
  const combined = await judgeChunk(c.text, ctxFor(), { ai: cacheAi(cache, c.id) });
  const tone = combined.checks.tone;
  if (!tone) return { ...base, line: line("—", "（tone が無い）", "—") };
  const outcome = verdictFor(c, combined);
  const combinedText = combined.ok ? "通る" : `落ちる（${combined.reasons.join("・")}）`;
  const toneScore = `${tone.score.toFixed(2)}（${tone.confidence.toFixed(2)}）`;
  return {
    inputTokens: tone.inputTokens,
    correct: outcome.correct,
    missed: outcome.missed,
    falsePositive: outcome.falsePositive,
    line: line(toneScore, combinedText, outcome.verdict),
  };
};

const compare = async (cachePath: string): Promise<void> => {
  const cache = readCache(cachePath);
  const rows: string[] = [];
  let totalInputTokens = 0;
  let hits = 0;
  let misses = 0;
  let falsePositives = 0;
  const ctxFor = () => ({ previousChunks: [] as string[], voice, sheet: SHEET });

  rows.push("| 塊 | 期待 | 規則だけ | clef-2 の点（信頼度） | 合体判定 | 判定は正しいか |");
  rows.push("| --- | --- | --- | --- | --- | --- |");
  for (const c of CASES) {
    const row = await judgeCase(c, cache, ctxFor);
    totalInputTokens += row.inputTokens;
    if (row.correct) hits += 1;
    if (row.missed) misses += 1;
    if (row.falsePositive) falsePositives += 1;
    rows.push(row.line);
  }

  console.log("## tone judge 比較（規則だけ vs +clef-2）\n");
  console.log(rows.join("\n"));
  console.log("");
  console.log(
    `- 入力トークン合計: ${totalInputTokens}（clef-2 は出力無料。$0.24/1M input で約 $${((totalInputTokens / 1_000_000) * 0.24).toFixed(6)}）`,
  );
  console.log(
    `- 正しく判定: ${hits} 件・broken の取りこぼし ${misses} 件・in-tone の誤検知 ${falsePositives} 件（borderline は集計外）`,
  );
};

const main = async (): Promise<void> => {
  const args = process.argv.slice(2);
  const emitIndex = args.indexOf("--emit-states");
  if (emitIndex >= 0) {
    await emitStates(args[emitIndex + 1]);
    return;
  }
  const cacheIndex = args.indexOf("--cache");
  if (cacheIndex < 0) {
    console.error("使い方: --emit-states <path> で要求を書き出すか、--cache <path> で比較する");
    process.exit(1);
  }
  await compare(args[cacheIndex + 1]);
};

await main();
