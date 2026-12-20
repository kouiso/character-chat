// WorkerのD1バインディングを共有し、接続元のプロセスに会話を閉じ込めない。
import {
  composeSystemPrompt,
  createD1SummaryStore,
  createD1TurnStore,
  createDb,
  listLoreEntries,
  matchLoreEntries,
  ensureConversationVersion,
  ensureCurrentVersion,
  loadVersionedCharacter,
  readConversationTurnState,
  readDisplayHistoryPage,
  readD1StoredTurn,
  readCharacterDetail,
  readConversationOpening,
  readPreviousConversationMessages,
  readPreviousConversationTail,
  readForeshadowPromptContext,
  updateGenerationProvider,
  type CharacterContent,
  type CharacterSheet,
  type V2Db,
} from "@v2/db";
import type { AiRun } from "@v2/judge";
import {
  contextBudgetFromEnv,
  resolveContextBudget,
  createModelChain,
  createTurnGraph,
  MIN_HISTORY_MESSAGES_FOR_CONTEXT_ASSEMBLY,
  runTurn,
  type HistoryMessage,
  type ModelCandidate,
  type TurnEvent,
  type TurnStore,
} from "@v2/engine";
import { PROMPT_VERSION } from "@v2/prompt";

import { messageLayers } from "../lib/message-layers";

import { readCharacter } from "./character-data.server";
import { fakeModelCandidates } from "./fake-model";
import { retrieveDocumentChunks } from "./document-rag";
import { listOwnerIds, LOCAL_USER_ID } from "./identity";
import { retrieveMemories } from "./memory-rag";
import { memoryVectorReady } from "./memory-vector";
import { createProviderLookup, retryProviderLookup } from "./openrouter-lookup";
import { getPlatform } from "./platform";
import {
  readChatMode,
  readChatStyle,
  readNarrationPov,
  readReplyStyle,
  readSafeMode,
  readUserPersonaForPrompt,
  type ChatMode,
} from "./user-settings";

export { LOCAL_USER_ID } from "./identity";

// workers-types の Ai["run"] は inputs が unknown 型で、judge の AiRun（Record 必須）とは
// 型の上でそのままでは繋がらん。型アサーションは規約で禁じられとるので、呼び出し側で
// 形を写す関数を噛ませる。実害は無い（引数は同じものをそのまま渡すだけ）。
const wrapAiRun =
  (ai: Pick<Ai, "run">): AiRun =>
  async (model, inputs) =>
    ai.run(model, inputs);

const MEMORY_TOP_K = 50;

export class CharacterNotFoundError extends Error {
  constructor(id: string) {
    super(`character が見つからん: ${id}`);
    this.name = "CharacterNotFoundError";
  }
}

// character 行はあるが zod（@v2/db の loadCharacter）を通らん。404 と分けて 422 に写す。
export class CharacterInvalidError extends Error {
  readonly failures: readonly unknown[];
  constructor(id: string, failures: readonly unknown[]) {
    super(`character の設定が不正: ${id}`);
    this.name = "CharacterInvalidError";
    this.failures = failures;
  }
}

// RIT-102/104: 拒否・時間切れ・障害で順に落ちる逃げ道チェーン。
// 単モデル指定（V2_MODEL・V2_FAKE_MODEL）の時は 1 本だけの列になる。
const createModels = async (
  safeMode: boolean,
  chatMode: ChatMode,
  turn: number | undefined,
): Promise<ModelCandidate[]> => {
  // 実行中のWorkerに束縛された設定だけを使い、別プロセスの設定を混ぜない。
  const { env } = await getPlatform();
  if (env.APP_ENV === "test" && env.V2_FAKE_MODEL === "1") {
    // 固定モデルはターンごとに組み直すので、ターン番号で返事を変えんと 2 ターン目が反復で落ちる。
    return fakeModelCandidates(env, turn);
  }
  return createModelChain(
    {
      OPENROUTER_API_KEY: env.OPENROUTER_API_KEY,
      V2_MODEL: env.V2_MODEL,
      V2_OPENROUTER_BASE_URL: env.V2_OPENROUTER_BASE_URL,
      V2_MODEL_CHAIN: env.V2_MODEL_CHAIN,
      V2_SAFE_MODEL_CHAIN: env.V2_SAFE_MODEL_CHAIN,
      V2_QUALITY_MODEL_CHAIN: env.V2_QUALITY_MODEL_CHAIN,
      V2_LIGHT_MODEL_CHAIN: env.V2_LIGHT_MODEL_CHAIN,
    },
    { safeMode, chatMode },
  );
};

const getModels = (
  safeMode: boolean,
  chatMode: ChatMode,
  turn: number | undefined,
): Promise<ModelCandidate[]> => createModels(safeMode, chatMode, turn);

// RIT-205: モードごとの目安字数倍率。standard=1 が従来どおり。
const CHAT_MODE_CHAR_SCALE: Record<ChatMode, number> = {
  quality: 1.5,
  standard: 1,
  light: 0.6,
};

// V2_TURN_TIMEOUT_MS が数字なら採用、それ以外（未設定・壊れ）は既定のまま。
const turnTimeoutFromEnv = (env: { V2_TURN_TIMEOUT_MS?: string }): number | undefined => {
  const parsed = Number(env.V2_TURN_TIMEOUT_MS);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
};

const getDb = async (): Promise<V2Db> => {
  const { env } = await getPlatform();
  return createDb(env.DB);
};

// store は (user, character) ごとに作る（v2_conversation の初回 insert に character_id が要る）。
const createStore = (
  db: V2Db,
  characterId: string,
  beforeTurn?: number,
  characterVersionId?: string,
  extractMemory = false,
  branch = false,
  historyMessageLimit?: number,
): TurnStore =>
  createD1TurnStore(db, {
    userId: LOCAL_USER_ID,
    characterId,
    promptVersion: PROMPT_VERSION,
    beforeTurn,
    characterVersionId,
    extractMemory,
    branch,
    historyMessageLimit,
  });

export type StartTurnInput = {
  characterId: string;
  conversationId: string | null;
  storyId?: string;
  openingScene?: string;
  openingRelation?: string;
  text: string;
  expectedTurn?: number;
  // 実行先の遅延解決用（RIT-100）。呼び出し側の ExecutionContext.waitUntil を渡すと、
  // /generation の索引待ちをターン完了の後ろへ回せる。未指定なら未解決のまま残る。
  waitUntil?: (promise: Promise<unknown>) => void;
  // RIT-202 再生成: true の時 assistant 行を同じターンの新しい枝として保存する。
  // expectedTurn は必須（再生成するターン）。
  branch?: boolean;
  // RIT-83 「止める」の合図。立った後は D1 へ何も書かん（保存の口が例外を投げる）。
  signal?: AbortSignal;
};

// 止めの合図が立った後に saveTurn へ来た保存を弾く例外。job の終わり方（stopped）に写る。
export class TurnStoppedError extends Error {
  constructor() {
    super("止められたターンの保存を断りました。");
    this.name = "TurnStoppedError";
  }
}

// 「止める」の後は D1 に何も書かせん（RIT-83 FR-10）。保存の呼び出し前にだけ見る。
// 呼んだ後に合図が来た分は batch が確定して返るので、その場合は already_saved 側へ写る。
const guardStopped = (store: TurnStore, signal?: AbortSignal): TurnStore =>
  signal
    ? {
        ...store,
        saveTurn: async (input) => {
          if (signal.aborted) throw new TurnStoppedError();
          return store.saveTurn(input);
        },
      }
    : store;

const loadValidCharacter = async (characterId: string) => {
  const { ok, failures } = await readCharacter(characterId);
  if (ok) return ok;
  if (failures.length > 0) throw new CharacterInvalidError(characterId, failures);
  throw new CharacterNotFoundError(characterId);
};

// 版の content を CharacterSheet へ写す。版に無い表示用の列（gender・表示順等）は
// character 行の値をそのまま使う。systemPrompt は保存しない派生値なので毎回ここで合成する。
const applyCharacterVersion = (
  sheet: CharacterSheet,
  content: CharacterContent,
): CharacterSheet => ({
  ...sheet,
  name: content.name,
  systemPrompt: composeSystemPrompt(content),
  greeting: content.greeting,
  tags: content.tags,
  avatar: content.avatarRef,
});

// 会話が固定した版のキャラを返す。旧会話も最初のターン前に現在版を固定する。
const resolveConversationCharacter = async (
  db: V2Db,
  input: {
    characterId: string;
    conversationId: string | null;
    storyId?: string;
    openingScene?: string;
    openingRelation?: string;
  },
): Promise<{ character: CharacterSheet; versionId: string | null }> => {
  const sheet = await loadValidCharacter(input.characterId);
  // キャラの名義は v1 移行の旧ユーザーのまま残る（会話名義は常に local）。
  // 一覧と同じ名義集合で読まんと、見えてるキャラでターンだけ落ちる。
  const characterOwners = await listOwnerIds(db);
  const ensured = await ensureCurrentVersion(db, input.characterId, characterOwners);
  if (!ensured) throw new CharacterNotFoundError(input.characterId);
  const versionId = input.conversationId
    ? await ensureConversationVersion(db, {
        conversationId: input.conversationId,
        userId: LOCAL_USER_ID,
        characterId: input.characterId,
        promptVersion: PROMPT_VERSION,
        versionId: ensured.versionId,
        storyId: input.storyId,
        openingScene: input.openingScene,
        openingRelation: input.openingRelation,
      })
    : ensured.versionId;
  const version = await loadVersionedCharacter(db, {
    versionId,
    characterId: input.characterId,
    userId: characterOwners,
  });
  if (!version) throw new CharacterNotFoundError(input.characterId);
  return { character: applyCharacterVersion(sheet, version.content), versionId };
};

// 会話が固定した版のキャラを、本文生成以外の補助生成からも同じ姿で読む。
export const loadConversationCharacter = async (
  characterId: string,
  conversationId: string,
): Promise<CharacterSheet> => {
  const db = await getDb();
  const resolved = await resolveConversationCharacter(db, { characterId, conversationId });
  return resolved.character;
};

// D1 が無い環境（単体の起動）では既定の設定で回す。
const readTurnSettings = async (database: D1Database | undefined) =>
  database
    ? {
        safeMode: await readSafeMode(database, LOCAL_USER_ID),
        chatMode: await readChatMode(database, LOCAL_USER_ID),
        chatStyle: await readChatStyle(database, LOCAL_USER_ID),
        narrationPov: await readNarrationPov(database, LOCAL_USER_ID),
        replyStyle: await readReplyStyle(database, LOCAL_USER_ID),
      }
    : {
        safeMode: false,
        chatMode: "standard" as const,
        chatStyle: "balanced" as const,
        narrationPov: "first" as const,
        replyStyle: "normal" as const,
      };

// キー未設定・character 不在はストリームを開く前に throw して、呼び出し側が
// ステータスコード（503/404/422）を確定できるようにする。
export const startTurn = async (
  input: StartTurnInput,
): Promise<{ conversationId: string; events: AsyncGenerator<TurnEvent> }> => {
  // セーフモードはターン開始時の設定で決める（切替は次ターンから効く・RIT-199）。
  const { env: modelEnv } = await getPlatform();
  const { safeMode, chatMode, chatStyle, narrationPov, replyStyle } = await readTurnSettings(
    modelEnv.DB,
  );
  const userPersona = await readUserPersonaForPrompt(modelEnv.DB, LOCAL_USER_ID);
  const models = await getModels(safeMode, chatMode, input.expectedTurn);
  const db = await getDb();
  const conversationId = input.conversationId ?? crypto.randomUUID();
  const { character, versionId } = await resolveConversationCharacter(db, {
    characterId: input.characterId,
    conversationId,
    storyId: input.storyId,
    openingScene: input.openingScene,
    openingRelation: input.openingRelation,
  });
  // graph はターンごとに組む。前ターンの状態は intake が D1 から読み直すので checkpointer に
  // 残す必要が無く、character ごとの store を持つ graph をプロセスに溜め込まん方が単純。
  const { env } = await getPlatform();
  const contextBudget = contextBudgetFromEnv(env);
  const graph = createTurnGraph({
    model: models[0].model,
    models,
    // 画面は token を使わず塊の確定イベントだけで描くので、途中で切れた試行は次の候補へ回す。
    streamsToCaller: false,
    // #459: 規則を通った塊の口調を clef-2 に聞く。束ねが無い環境（ローカル模擬）では
    // undefined のままで、judge は規則だけの判定へ倒れる。
    ai: env.AI === undefined ? undefined : wrapAiRun(env.AI),
    charScale: CHAT_MODE_CHAR_SCALE[chatMode],
    style: chatStyle === "balanced" ? undefined : chatStyle,
    pov: narrationPov === "first" ? undefined : narrationPov,
    burst: replyStyle === "burst" ? true : undefined,
    userPersona,
    contextBudget,
    // 固定の記憶は vector が無い環境でも指示文へ入れるため、常に渡す（RIT-92）。
    // 中の retrieveMemories が検索箱の部分だけ memoryVectorReady で分ける。
    retrieveMemories: (targetConversationId, query) =>
      retrieveMemories(
        db,
        env,
        {
          userId: LOCAL_USER_ID,
          characterId: input.characterId,
          conversationId: targetConversationId,
          beforeTurn: input.expectedTurn,
          // 記憶検索は検索箱へ頼める上限（RIT-84 NFR-2 の 50 件）まで使う。
          topK: MEMORY_TOP_K,
        },
        query,
      ),
    // 板 TalkFirst「ゆうべのつづき」: 初手で前の会話がある時、そのおわりを履歴として
    // 生成の文脈へ乗せる。graph 側が履歴の空の時だけ呼ぶ。
    retrieveContinuation: async (targetConversationId) =>
      readPreviousConversationMessages(db, targetConversationId),
    retrieveLoreEntries: async (query) => {
      try {
        const entries = await listLoreEntries(db, {
          userId: LOCAL_USER_ID,
          characterId: input.characterId,
        });
        return matchLoreEntries({ entries, text: query }).map((entry) => ({
          id: entry.id,
          content: `【${entry.keyword}】${entry.content}`,
        }));
      } catch {
        // 資料は返答の足しであって命綱ではないので、読めない時は資料なしで返答を続ける。
        return [];
      }
    },
    retrieveForeshadows: async (targetConversationId, beforeTurn) => {
      try {
        return await readForeshadowPromptContext(db, {
          userId: LOCAL_USER_ID,
          conversationId: targetConversationId,
          beforeTurn,
        });
      } catch {
        // 伏線は会話を止める命綱ではないので、読めない時は伏線なしで返答を続ける。
        return null;
      }
    },
    retrieveDocuments: memoryVectorReady(env)
      ? (query) =>
          retrieveDocumentChunks(
            db,
            env,
            { userId: LOCAL_USER_ID, characterId: input.characterId },
            query,
          ).then((entries) =>
            entries.map((entry) => ({
              id: entry.documentId,
              content: `【${entry.title}】${entry.content}`,
            })),
          )
      : undefined,
    store: guardStopped(
      createStore(
        db,
        input.characterId,
        input.expectedTurn,
        versionId ?? undefined,
        Boolean(env.MEMORY_QUEUE),
        input.branch === true,
        // model へ渡す件数とは別に、資料検索と反復判定も同じ履歴配列を見る。
        // そこだけ unlimited と変わると返答の組み立てまで変わるので、組み立てに要る最小行数までは読む。
        Math.max(
          resolveContextBudget(contextBudget).historyMessages,
          MIN_HISTORY_MESSAGES_FOR_CONTEXT_ASSEMBLY,
        ),
      ),
      input.signal,
    ),
    // 止めの合図をモデルの呼び出し中の HTTP 要求まで届ける（graph 内の締切器と連結）。
    signal: input.signal,
    summaryStore: createD1SummaryStore(db),
    providerLookup: createProviderLookup(env),
    // 索引待ちの引き直しはターン完了の後ろへ。引けたら generation 行を UPDATE する。
    onProviderUnresolved: input.waitUntil
      ? (generationId, upstreamId) =>
          input.waitUntil?.(
            (async () => {
              const provider = await retryProviderLookup(createProviderLookup(env), upstreamId);
              if (provider) await updateGenerationProvider(db, generationId, provider);
            })(),
          )
      : undefined,
  });
  const events = runTurn(
    graph,
    {
      conversationId,
      userText: input.text,
      character,
      // RIT-102: 1 ターンの締切を設定へ持つ。値は v2_generation.timeout_ms へ記録される。
      ...(turnTimeoutFromEnv(env) ? { timeoutMs: turnTimeoutFromEnv(env) } : {}),
    },
    conversationId,
  );
  return { conversationId, events };
};

// 受付と復旧に必要なのは次の番号と所有境界だけ。画面履歴を全部読むと、
// 長い会話ほど送信の入口が重くなる。
export const loadConversationTurnState = async (input: {
  characterId: string;
  conversationId: string;
}): Promise<{ exists: boolean; turn: number }> => {
  await loadValidCharacter(input.characterId);
  return readConversationTurnState(
    await getDb(),
    {
      userId: LOCAL_USER_ID,
      characterId: input.characterId,
      promptVersion: PROMPT_VERSION,
    },
    input.conversationId,
  );
};

export type ConversationHistory = {
  conversationId: string;
  // 次に保存されるターン番号（= 保存済みターン数 + 1）。
  turn: number;
  // 板 TalkFirst のヘッダ。開き口で始めた会話だけ入る（ふつうに話しかけた会話は undefined）。
  openingScene?: string;
  openingRelation?: string;
  // ヘッダの役割の行（「夜勤明けの看護師」など）。キャラの bio をそのまま出す。
  characterBio?: string;
  // 板 TalkFirst「前に話した子と、新しく話し始めた時」の「ゆうべのつづき」カード。
  // 同じキャラとの前の会話がある時だけ入る。preview は前の会話の最後の文。
  continuation?: { conversationId: string; preview: string };
  history: (HistoryMessage & {
    id: string;
    turn: number;
    imageUrl?: string;
    mediaKind?: "image" | "video";
  })[];
  hasMore: boolean;
  nextBeforeTurn: number | null;
};

const continuationPreviewOf = (content: string): string => {
  const layers = messageLayers(content, false);
  const dialogue = layers
    .filter((layer) => layer.kind === "dialogue")
    .map((layer) => layer.text.trim())
    .filter(Boolean)
    .join(" ");
  if (dialogue) return dialogue;
  return layers
    .map((layer) => layer.text.trim())
    .filter(Boolean)
    .join(" ");
};

// GET /api/chat/:id/history と ChatRoom の job.turn の両方がここを読む。履歴と次の番号は
// readDisplayHistoryPage の 1 回の読込から作り、失敗ターンの扱いを engine の load と揃える。
export const loadHistory = async (input: {
  characterId: string;
  conversationId: string;
  beforeTurn?: number;
  fromTurn?: number;
}): Promise<ConversationHistory> => {
  await loadValidCharacter(input.characterId);
  const db = await getDb();
  const display = await readDisplayHistoryPage(
    db,
    {
      userId: LOCAL_USER_ID,
      characterId: input.characterId,
      promptVersion: PROMPT_VERSION,
    },
    input.conversationId,
    { beforeTurn: input.beforeTurn, fromTurn: input.fromTurn },
  );
  // ヘッダの場面・関係は会話の列から。キャラの役割（bio）は今の内容から読む——
  // 会話固定の版まで遡るとヘッダだけのために版解決が要るので、表示用は現行でよいと割り切る。
  const opening = await readConversationOpening(db, input.conversationId);
  const detail = await readCharacterDetail(db, input.characterId, LOCAL_USER_ID);
  const previous = await readPreviousConversationTail(db, input.conversationId);
  // カードの引用は台詞が正（板は「…起きてる？鍵、開」の形）。本文はタグつきで残っているので、
  // 台詞の層だけを畳む。台詞が無い文（描写だけ等）は全層の文を使う。
  const continuation = previous
    ? { conversationId: previous.conversationId, preview: continuationPreviewOf(previous.preview) }
    : null;
  return {
    conversationId: input.conversationId,
    turn: display.turn,
    ...(opening?.openingScene ? { openingScene: opening.openingScene } : {}),
    ...(opening?.openingRelation ? { openingRelation: opening.openingRelation } : {}),
    ...(detail?.content.bio ? { characterBio: detail.content.bio } : {}),
    ...(continuation ? { continuation } : {}),
    history: display.history.map((row) => ({
      id: row.id,
      turn: row.turn,
      role: row.role,
      content: row.content,
      ...(row.imageKey
        ? {
            imageUrl: `/api/media/${encodeURIComponent(row.id)}`,
            // 動画メッセージ（RIT-190）は mp4 キーを持つ。バブル側で video 要素に分ける。
            mediaKind: row.imageKey.endsWith(".mp4") ? ("video" as const) : ("image" as const),
          }
        : {}),
    })),
    hasMore: display.hasMore,
    nextBeforeTurn: display.nextBeforeTurn,
  };
};

export const loadStoredTurn = async (characterId: string, conversationId: string, turn: number) =>
  readD1StoredTurn(
    await getDb(),
    { userId: LOCAL_USER_ID, characterId, promptVersion: PROMPT_VERSION },
    conversationId,
    turn,
  );
