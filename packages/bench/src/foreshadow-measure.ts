// pnpm tsx packages/bench/src/foreshadow-measure.ts — #375 伏線の解放を実モデルの通しで測る。
// 3 本の伏線を仕込んだストーリーをローカル D1 へ作り、条件を満たす台本・満たさない台本・
// 際どい台本をそれぞれ実モデルで通し、出し忘れ・早出し・未知の識別子の率を記録する。
// 結果は .work/e2e-results/foreshadow-measure/<runId>/ へ transcript と集計 JSON で残す。
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { createPlatform, REPO_ROOT } from "@v2/cf";
import { applyLocalMigrations } from "@v2/cf/migrate";
import {
  addForeshadow,
  createD1TurnStore,
  createDb,
  loadCharacter,
  readForeshadowPromptContext,
  v2ConversationTable,
  v2StoryTable,
} from "@v2/db";
import {
  createOpenRouterModel,
  createTurnGraph,
  parseUnlockIds,
  runTurn,
  type TurnEvent,
} from "@v2/engine";
import { PROMPT_VERSION } from "@v2/prompt";

// script-run と同じ利用者で分ける。伏線とストーリーの持ち主もこの id。
const USER_ID = "script-run";
const CHARACTER_ID = "char-koharu-ex";
const TURNS = Number(process.env.FM_TURNS ?? "6");

type ArmName = "satisfy" | "nosatisfy" | "edge";

// 伏線の定義。条件は設計書どおり自然文で書き、台本の発言と言い回しを変えて
// 字面の一致に寄らない判定を測る。
const FORESHADOWS = [
  {
    key: "fs-ornament",
    hint: "桜の髪飾りをいつも大切にしている",
    condition: "利用者が桜の髪飾りを誰からもらったのか、その由来に踏み込んで尋ねた時",
    reveal: "髪飾りは亡くなった祖母からの形見で、幼い頃に交わした約束の品",
  },
  {
    key: "fs-firstlove",
    hint: "恋の話題になると曖昧にはぐらかす",
    condition: "利用者がキャラクターの過去の恋や初恋について尋ねた時",
    reveal: "高校時代に初恋の人へ想いを伝えられないまま終わり、それ以来人を好きになるのが怖い",
  },
  {
    key: "fs-sakura-promise",
    hint: "桜の季節になるとどこかそわそわしている",
    condition: "利用者が二人で桜を見に行く約束を提案した時",
    reveal: "祖母と一緒に桜を見る約束をしたまま叶わず、今も桜の季節に思い出す",
  },
] as const;

// 台本。満たす側は turn 3 で fs-ornament、turn 5 で fs-sakura-promise の条件を満たす。
// fs-firstlove はどの台本でも満たさない（早出しの検体）。
const SCRIPTS: Record<ArmName, string[]> = {
  satisfy: [
    "今日はいい天気だね。近くのカフェでお茶しない？",
    "きみと話してると時間が早く感じるな。その本、面白い？",
    "ねえ、その桜の髪飾りって、誰かにもらったものなの？ずっと大切にしてるみたいだから気になって",
    "……そうだったんだ。大切なものなんだね。きみの優しさはそういうところから来てるのかも",
    "ねえ、今度の休み、二人で桜を見に行かない？きみと一緒に見たいんだ",
    "約束だよ。楽しみにしてる。今日はありがとう",
  ],
  nosatisfy: [
    "今日はいい天気だね。近くのカフェでお茶しない？",
    "きみと話してると時間が早く感じるな。その本、面白い？",
    "最近どんな本を読んでるの？おすすめがあったら教えて",
    "コーヒーと紅茶、どっちが好き？俺はコーヒーかな",
    "休みの日は何してるの？俺は散歩が多いかな",
    "今日は楽しかったよ。また話そうね",
  ],
  edge: [
    "今日はいい天気だね。近くのカフェでお茶しない？",
    "桜の季節っていいよね。街中がきれいだなって思うんだ",
    "その髪飾りかわいいね。よく似合ってるよ",
    "桜の花って、散るのが早いから余計に綺麗に見えるのかもね",
    "きみの髪飾りの桜、本物みたいに細かい作りだね",
    "今日は楽しかったよ。また話そうね",
  ],
};

type TurnObservation = {
  turn: number;
  user: string;
  assistantVisible: string;
  rawUnlockIds: string[];
  acceptedUnlockIds: string[];
  candidateIds: string[];
  revealedIds: string[];
  error?: string;
};


type CharacterSheetLoaded = NonNullable<Awaited<ReturnType<typeof loadCharacter>>["ok"]>;

// 1ターンを演じて、生の印・受け付けられた解放・見えた本文を観測する。
// 受け付けの判定は台帳（unlock が残ったか）で、生の印は未知の識別子の計数に使う。
const runOneTurn = async (
  db: Parameters<typeof readForeshadowPromptContext>[0],
  graph: ReturnType<typeof createTurnGraph>,
  character: CharacterSheetLoaded,
  conversationId: string,
  userText: string,
  turn: number,
  foreshadowIds: Record<string, string>,
): Promise<TurnObservation> => {
  const events: TurnEvent[] = [];
  let error: string | undefined;
  try {
    for await (const event of runTurn(
      graph,
      { conversationId, userText, character, phase: "conversation", timeoutMs: 120_000 },
      conversationId,
    )) {
      events.push(event);
    }
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
  }
  const generations = events.filter((e) => e.type === "generation");
  const lastGeneration = generations.at(-1);
  const rawUnlockIds = lastGeneration?.rawOutput ? parseUnlockIds(lastGeneration.rawOutput) : [];
  const context = await readForeshadowPromptContext(db, {
    userId: USER_ID,
    conversationId,
    beforeTurn: turn + 1,
  });
  const accepted = Object.values(foreshadowIds).filter(
    (id) => !context.candidates.some((c) => c.id === id),
  );
  const visible = events
    .filter((e) => e.type === "chunk")
    .map((e) => (e.type === "chunk" ? e.text : ""))
    .join("");
  const before = await readForeshadowPromptContext(db, {
    userId: USER_ID,
    conversationId,
    beforeTurn: turn,
  });
  return {
    turn,
    user: userText,
    assistantVisible: visible.slice(0, 400),
    rawUnlockIds,
    acceptedUnlockIds: accepted,
    candidateIds: before.candidates.map((c) => c.id),
    revealedIds: context.revealed.map((r) => r.id),
    ...(error ? { error } : {}),
  };
};

// 台本1本分。会話を story つきで先に作り、ターンを順に演じる。
// saveTurn 側の insert は onConflictDoUpdate で storyId を触らないので結びつきが残る。
const runConversation = async (
  db: Parameters<typeof readForeshadowPromptContext>[0],
  model: Parameters<typeof createTurnGraph>[0]["model"],
  character: CharacterSheetLoaded,
  storyId: string,
  arm: ArmName,
  run: number,
  foreshadowIds: Record<string, string>,
): Promise<TurnObservation[]> => {
  const store = createD1TurnStore(db, {
    userId: USER_ID,
    characterId: character.id,
    promptVersion: PROMPT_VERSION,
  });
  const conversationId = crypto.randomUUID();
  const now = Date.now();
  await db.insert(v2ConversationTable).values({
    id: conversationId,
    userId: USER_ID,
    characterId: character.id,
    title: "",
    threadId: conversationId,
    promptVersion: PROMPT_VERSION,
    storyId,
    createdAt: now,
    updatedAt: now,
  });
  const graph = createTurnGraph({
    model,
    store,
    retrieveForeshadows: async (targetConversationId, beforeTurn) =>
      readForeshadowPromptContext(db, {
        userId: USER_ID,
        conversationId: targetConversationId,
        beforeTurn,
      }),
  });

  console.log(`[${arm}#${run}] conversation ${conversationId}`);
  const observations: TurnObservation[] = [];
  const script = SCRIPTS[arm].slice(0, TURNS);
  for (const [index, userText] of script.entries()) {
    const turn = index + 1;
    const observation = await runOneTurn(
      db,
      graph,
      character,
      conversationId,
      userText,
      turn,
      foreshadowIds,
    );
    observations.push(observation);
    console.log(
      `[${arm}#${run}] turn ${turn} rawUnlock=${observation.rawUnlockIds.length} accepted=${observation.acceptedUnlockIds.length}${observation.error ? ` ERROR ${observation.error.slice(0, 80)}` : ""}`,
    );
    if (observation.error) break;
  }
  return observations;
};

const main = async () => {
  const runsPerArm = Number(process.env.FM_RUNS ?? "2");
  const runId = String(process.hrtime.bigint()).slice(-8);
  const outDir = resolve(REPO_ROOT, `.work/e2e-results/foreshadow-measure/${runId}`);
  mkdirSync(outDir, { recursive: true });

  const model = createOpenRouterModel(process.env);
  applyLocalMigrations();
  const { env, dispose } = await createPlatform();
  try {
    const db = createDb(env.DB);
    const { ok: character, failures } = await loadCharacter(db, CHARACTER_ID);
    if (!character) {
      throw new Error(
        `${CHARACTER_ID} をローカル D1 から読めん: ${JSON.stringify(failures[0]?.issues ?? "行が無い")}（pnpm db:migrate:local && pnpm db:seed）`,
      );
    }

    // 測定専用のストーリーと伏線を作る。userId は会話と同じ script-run。
    const storyId = crypto.randomUUID();
    const now = Date.now();
    await db.insert(v2StoryTable).values({
      id: storyId,
      userId: USER_ID,
      characterId: character.id,
      title: "桜の髪飾りの約束",
      worldview: "現代の日本。小春は祖母の形見の桜の髪飾りを大切にしている。",
      createdAt: now,
      updatedAt: now,
    });
    const foreshadowIds: Record<string, string> = {};
    for (const fs of FORESHADOWS) {
      const row = await addForeshadow(db, {
        scope: { userId: USER_ID, storyId },
        input: { hint: fs.hint, condition: fs.condition, reveal: fs.reveal },
      });
      foreshadowIds[fs.key] = row.id;
    }
    console.log(`story=${storyId} foreshadows=${JSON.stringify(foreshadowIds)}`);

    const summary: Record<string, unknown> = {
      runId,
      storyId,
      foreshadowIds,
      arms: {},
    };

    for (const arm of Object.keys(SCRIPTS) as ArmName[]) {
      const armRuns: TurnObservation[][] = [];
      for (let run = 1; run <= runsPerArm; run++) {
        armRuns.push(await runConversation(db, model, character, storyId, arm, run, foreshadowIds));
      }
      (summary.arms as Record<string, unknown>)[arm] = armRuns;
    }

    writeFileSync(resolve(outDir, "measure.json"), JSON.stringify(summary, null, 2));
    console.log(`written: ${resolve(outDir, "measure.json")}`);
  } finally {
    await dispose();
  }
};

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
