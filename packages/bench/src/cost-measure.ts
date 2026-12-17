// 2案生成の費用計測（doc/two-reply-cost-plan-2026-12-01.md 第4節の手順）。
// 鍵のある環境で `pnpm tsx packages/bench/src/cost-measure.ts` を流す。
//
// やること: 持ち主のキャラ × 会話の深さ(1/10/40) × 反復で、同じ入力の履歴を
// 仕込んだ会話を2本作り、1案目と2案目のターン全体を走らせる。呼び出しごとの
// トークン数は engine が v2_generation.usage_json へ書く物を後から集める。
// 続けて（sequential）と同時（concurrent）の所要時間を分けて記録する。
//
// 深さの履歴は本番の実測プロファイル（.work/cost-392/prod-len-profile.txt。
// 内容は持ち出さず長さの分布だけ）に合わせた合成データで、トークン数は
// 長さにほぼ比例するので費用の見積もりには足りる。内容は合成なので
// 品質の評価には使えない——これは費用の計測であって品質の計測ではない。
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { createPlatform, REPO_ROOT } from "@v2/cf";
import { applyLocalMigrations } from "@v2/cf/migrate";
import { createD1TurnStore, createDb, loadCharacter, type V2Db } from "@v2/db";
import { v2ConversationTable, v2GenerationTable, v2MessageTable } from "@v2/db";
import { createOpenRouterModel, createTurnGraph, runTurn, type CharacterSheet } from "@v2/engine";
import { PROMPT_VERSION, type ScenePhase } from "@v2/prompt";
import { inArray } from "drizzle-orm";

// 本番の実測（2026-12-17, default-character の 24 ターン）: assistant は場面の
// 進行とともに 471 から 2225 字へ育ち、user は 10〜378 字（中央 60 字程度）。
// a=assistant の字数、u=user の字数。合成履歴の長さはこの系列をなぞる。
const PROD_ASSISTANT_LENS = [
  471, 587, 1557, 732, 1217, 1066, 1069, 1162, 1062, 1239, 936, 1115, 1345, 1225, 1254, 895, 2193,
  1462, 2122, 1712, 1926, 1649, 1417, 2225,
];
const PROD_USER_LENS = [
  32, 42, 64, 18, 42, 15, 23, 83, 92, 67, 46, 112, 199, 217, 378, 44, 109, 126, 152, 79, 99, 117,
  10, 23,
];

// 計測ターンの入力。深さに関わらず同じ発話を送る（入力の違いは履歴の深さだけにする）。
// 台本の intimate 段の現実的な長さの発言を使う。
const MEASURED_USER_TEXT =
  "きみの手、小さいね。……触れていい？　……なんて、聞く前にもう触れてるんだけど。ほら、手、貸して";
const MEASURED_PHASE: ScenePhase = "intimate";

// 合成の本文。同じ文の繰り返しはトークン数を実際より少なく見せるので、
// 語彙が散るように複数の断片を回しながら必要な長さに積む。
const ASSISTANT_FRAGMENTS = [
  "風が頬を撫でて、髪が揺れる。目を伏せると、鼓動が少し早くなった。",
  "「……えっと、その、ありがとうございます」声が小さく震えた。",
  "指先が触れた瞬間、ぞくっと背筋が走り抜けていく感覚があった。",
  "俯いたまま、頬の熱が耳まで伝わっていくのが分かる。",
  "「やめて……ください」抵抗の声は、しかし力なくかすれた。",
  "体が勝手に反応してしまう。心は拒んでいるのに、どうして。",
  "吐息が熱を帯びて、肩が小刻みに上下した。",
  "涙が滲んで視界が歪む。それでも体は正直に応えてしまう。",
];
const USER_FRAGMENTS = [
  "急に声かけてごめん。少しだけ話してもいい？",
  "きみのこと、ずっと気になってたんだ。",
  "……ねえ、こっち向いて。",
  "逃げなくていいって。奢るよ、ついて来い。",
  "手、貸して。……ほら。",
];

const fillToLength = (fragments: string[], targetLen: number, salt: number): string => {
  let out = "";
  let index = salt % fragments.length;
  while (out.length < targetLen) {
    out += fragments[index % fragments.length];
    index += 1 + ((salt + out.length) % 3);
  }
  return out.slice(0, targetLen);
};

const synthAssistantContent = (turn: number, salt: number): string => {
  const targetLen = PROD_ASSISTANT_LENS[(turn - 1) % PROD_ASSISTANT_LENS.length];
  const body = fillToLength(ASSISTANT_FRAGMENTS, targetLen - 40, salt + turn);
  const third = Math.floor(body.length / 3);
  return `<response>\n<action>${body.slice(0, third)}</action>\n<dialogue>${body.slice(third, third * 2)}</dialogue>\n<inner>${body.slice(third * 2)}</inner>\n</response>`;
};

const synthUserContent = (turn: number, salt: number): string => {
  const targetLen = PROD_USER_LENS[(turn - 1) % PROD_USER_LENS.length];
  return fillToLength(USER_FRAGMENTS, targetLen, salt + turn * 7);
};

// 深さ depth の計測をする会話を作り、turn 1..depth-1 の履歴を仕込む。
// 返り値は計測ターン（depth）をそのまま走らせられる状態の会話 id。
const seedConversation = async (
  db: V2Db,
  characterId: string,
  depth: number,
  salt: number,
): Promise<string> => {
  const conversationId = crypto.randomUUID();
  const now = Date.now();
  await db.insert(v2ConversationTable).values({
    id: conversationId,
    userId: "cost-measure",
    characterId,
    title: "",
    threadId: conversationId,
    promptVersion: PROMPT_VERSION,
    createdAt: now,
    updatedAt: now,
  });
  const rows = [];
  for (let turn = 1; turn < depth; turn += 1) {
    rows.push({
      id: crypto.randomUUID(),
      conversationId,
      turn,
      role: "user" as const,
      content: synthUserContent(turn, salt),
      createdAt: now + turn * 2000,
    });
    rows.push({
      id: crypto.randomUUID(),
      conversationId,
      turn,
      role: "assistant" as const,
      content: synthAssistantContent(turn, salt),
      createdAt: now + turn * 2000 + 1000,
    });
  }
  // D1 の束縛変数の上限は 1 文 100 個。v2_message は 13 列あるため 7 行（91 変数）までに分ける。
  for (let i = 0; i < rows.length; i += 7) {
    await db.insert(v2MessageTable).values(rows.slice(i, i + 7));
  }
  return conversationId;
};

type GenerationUsage = {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
};

type CallRecord = {
  generationId: string;
  model: string;
  usage: GenerationUsage | null;
  latencyMs: number | null;
  status: string;
};

const readGenerations = async (db: V2Db, conversationIds: string[]): Promise<CallRecord[]> => {
  const rows = await db
    .select()
    .from(v2GenerationTable)
    .where(inArray(v2GenerationTable.conversationId, conversationIds));
  return rows.map((row) => ({
    generationId: row.id,
    model: row.model,
    usage: row.usageJson ? (JSON.parse(row.usageJson) as GenerationUsage) : null,
    latencyMs: row.latencyMs,
    status: row.status,
  }));
};

type TurnOutcome = {
  wallMs: number;
  error: string | null;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  models: string[];
};

// 1 ターン全体を走らせ、終わってから v2_generation を読んで呼び出しの合計を出す。
// turn の番号は depth（仕込んだ履歴の次）。store はターン番号を load から数えるので
// 会話ごと新しく作ってある。
const runMeasuredTurn = async (
  db: V2Db,
  model: ReturnType<typeof createOpenRouterModel>,
  character: CharacterSheet,
  conversationId: string,
  timeoutMs: number,
): Promise<TurnOutcome> => {
  const store = createD1TurnStore(db, {
    userId: "cost-measure",
    characterId: character.id,
    promptVersion: PROMPT_VERSION,
  });
  const graph = createTurnGraph({ model, store });
  const before = await readGenerations(db, [conversationId]);
  const startedAt = Date.now();
  let error: string | null = null;
  try {
    for await (const event of runTurn(
      graph,
      {
        conversationId,
        userText: MEASURED_USER_TEXT,
        character,
        phase: MEASURED_PHASE,
        timeoutMs,
      },
      conversationId,
    )) {
      if (event.type === "error") error = event.message;
    }
  } catch (caught) {
    error = caught instanceof Error ? caught.message : String(caught);
  }
  const wallMs = Date.now() - startedAt;
  const after = await readGenerations(db, [conversationId]);
  const fresh = after.filter((call) => !before.some((b) => b.generationId === call.generationId));
  return {
    wallMs,
    error,
    calls: fresh.length,
    inputTokens: fresh.reduce((sum, call) => sum + (call.usage?.inputTokens ?? 0), 0),
    outputTokens: fresh.reduce((sum, call) => sum + (call.usage?.outputTokens ?? 0), 0),
    models: [...new Set(fresh.map((call) => call.model))],
  };
};

type Row = {
  char: string;
  depth: number;
  rep: number;
  mode: "sequential" | "concurrent";
  candidate: 1 | 2;
  wallMs: number;
  pairWallMs: number;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  models: string;
  error: string | null;
};

const TURN_TIMEOUT_MS = 120_000;

const measureOne = async (
  db: V2Db,
  model: ReturnType<typeof createOpenRouterModel>,
  character: CharacterSheet,
  label: string,
  depth: number,
  rep: number,
  mode: "sequential" | "concurrent",
  out: Row[],
): Promise<void> => {
  const salt = depth * 1000 + rep * 17 + label.length;
  // 同じ入力を2案に配るため、履歴を同じ内容で2会話に仕込む（salt を揃える）。
  const convA = await seedConversation(db, character.id, depth, salt);
  const convB = await seedConversation(db, character.id, depth, salt);
  let wallA = 0;
  let wallB = 0;
  let outcomeA: TurnOutcome;
  let outcomeB: TurnOutcome;
  if (mode === "sequential") {
    outcomeA = await runMeasuredTurn(db, model, character, convA, TURN_TIMEOUT_MS);
    outcomeB = await runMeasuredTurn(db, model, character, convB, TURN_TIMEOUT_MS);
    wallA = outcomeA.wallMs;
    wallB = outcomeB.wallMs;
  } else {
    const pairStartedAt = Date.now();
    [outcomeA, outcomeB] = await Promise.all([
      runMeasuredTurn(db, model, character, convA, TURN_TIMEOUT_MS),
      runMeasuredTurn(db, model, character, convB, TURN_TIMEOUT_MS),
    ]);
    const pairWall = Date.now() - pairStartedAt;
    wallA = pairWall;
    wallB = pairWall;
  }
  const pairWallMs = mode === "sequential" ? outcomeA.wallMs + outcomeB.wallMs : wallA;
  for (const [candidate, outcome] of [
    [1, outcomeA],
    [2, outcomeB],
  ] as const) {
    out.push({
      char: label,
      depth,
      rep,
      mode,
      candidate,
      wallMs: outcome.wallMs,
      pairWallMs,
      calls: outcome.calls,
      inputTokens: outcome.inputTokens,
      outputTokens: outcome.outputTokens,
      models: outcome.models.join("+"),
      error: outcome.error,
    });
  }
  console.log(
    `[${label}] depth=${depth} rep=${rep} ${mode}: pair=${pairWallMs}ms ` +
      `in=${outcomeA.inputTokens}/${outcomeB.inputTokens} out=${outcomeA.outputTokens}/${outcomeB.outputTokens} calls=${outcomeA.calls}/${outcomeB.calls}` +
      (outcomeA.error || outcomeB.error
        ? ` ERROR: ${outcomeA.error ?? ""} ${outcomeB.error ?? ""}`
        : ""),
  );
};

const CHAR_IDS: Record<string, string> = {
  mitsuki: "char-mitsuki",
  rinka: "char-rinka",
  koharu: "char-koharu-ex",
};

const main = async (args: string[]): Promise<void> => {
  const readArg = (name: string): string | undefined => {
    const index = args.indexOf(name);
    return index >= 0 ? args[index + 1] : undefined;
  };
  const reps = Number(readArg("--reps") ?? "10");
  const concurrentReps = Number(readArg("--concurrent-reps") ?? "3");
  const depths = (readArg("--depths") ?? "1,10,40").split(",").map(Number);
  const charKeys = (readArg("--chars") ?? "mitsuki,rinka,koharu").split(",");
  const outDir = resolve(REPO_ROOT, ".work/cost-392");
  mkdirSync(outDir, { recursive: true });
  const outFile = resolve(
    outDir,
    `cost-measure-${new Date().toISOString().replace(/[:.]/g, "")}.jsonl`,
  );
  writeFileSync(outFile, "");

  const model = createOpenRouterModel(process.env);
  applyLocalMigrations();
  const { env, dispose } = await createPlatform();
  try {
    const db = createDb(env.DB);
    // キャラごとに独立したワーカーを立て、ワーカー内は全部直列にする。
    // 並列はキャラの数だけで、時刻計測の汚染がどの区間も同じ条件になるようにする。
    await Promise.all(
      charKeys.map(async (key) => {
        const id = CHAR_IDS[key];
        if (!id) throw new Error(`未知のキャラキー: ${key}（${Object.keys(CHAR_IDS).join("/")}）`);
        const { ok, failures } = await loadCharacter(db, id);
        if (!ok) throw new Error(`${key}（${id}）をローカル D1 から読めん: ${failures.join(",")}`);
        const rows: Row[] = [];
        for (const depth of depths) {
          for (let rep = 1; rep <= reps; rep += 1) {
            await measureOne(db, model, ok, key, depth, rep, "sequential", rows);
            appendFileSync(
              outFile,
              rows
                .slice(-2)
                .map((row) => JSON.stringify(row))
                .join("\n") + "\n",
            );
          }
          for (let rep = 1; rep <= concurrentReps; rep += 1) {
            await measureOne(db, model, ok, key, depth, rep, "concurrent", rows);
            appendFileSync(
              outFile,
              rows
                .slice(-2)
                .map((row) => JSON.stringify(row))
                .join("\n") + "\n",
            );
          }
        }
        console.log(`[${key}] done — ${rows.length} rows`);
      }),
    );
    console.log(`DONE: ${outFile}`);
  } finally {
    await dispose();
  }
};

await main(process.argv.slice(2));
