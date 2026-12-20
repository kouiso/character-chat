// TurnStore の契約と、その D1 実装（v2_* テーブル）。
// 契約をここ（@v2/db）に置くのは、@v2/engine が package.json で @v2/db に依存しとるため。
// engine 側で定義すると db → engine → db の循環になる。engine は型を再 export して使う。
import { emptyLedger, type SceneLedger, type ScenePhase } from "@v2/prompt";
import { asc, desc, eq, and, gt, gte, inArray, lt, lte, ne, sql, type SQL } from "drizzle-orm";
import { z } from "zod";

import { messageTable } from "../../../src/schema/message";

import { chunkSendTimes } from "./chunk-schedule";
import { logEvent } from "./log";
import { recomputeSupersessionStatements } from "./memory-supersession";
import { generationMemoryStatements } from "./memory-use-store";
import { invalidateSummariesFromStatement } from "./summary-store";
import { compareStoredTurnRows, splitDeadTurns, type StoredTurnRow } from "./turn-dead-split";
import { deadTurnExclusionSql, JS_TRIM_CODEPOINTS } from "./turn-dead-sql";
import {
  v2ChunkTable,
  v2ConversationTable,
  v2ForeshadowTable,
  v2ForeshadowUnlockTable,
  v2GenerationTable,
  v2ImageGenerationTable,
  v2LedgerTable,
  v2MemoryJobTable,
  v2MemorySourceTable,
  v2MemoryTable,
  v2MessageTable,
  v2StoryTable,
} from "./v2-schema";

import type { V2Db } from "./client";
import type { JudgeResult } from "@v2/judge";

export type HistoryMessage = {
  role: "user" | "assistant";
  content: string;
  // そのメッセージが属するターン番号。窓の境目（oldestIncludedTurn）をターン番号で
  // 返すために載せる。指示文へ渡す messages には含めん（request_json の形を変えんため）。
  turn?: number;
};

// 層ごとの使用字数と窓の境目（RIT-71）。v2_generation.context_usage_json に入る形。
// 数え方は「指示文に入る文字を見出し・区切りまで全部数える」（層の字数の数え方）どおり。
export type ContextUsage = {
  system: number;
  summary: number;
  memory: number;
  documents: number;
  persona: number;
  // ストーリーの伏線（#373）。結んでいない会話では 0。
  foreshadow: number;
  history: number;
  current: number;
  total: number;
  omittedHistoryMessages: number;
  // 窓に入った一番古いターン。窓が空（履歴無しか全滅）なら null。
  oldestIncludedTurn: number | null;
};

// RIT-84: 記憶の塊に実際に入った 1 件。via は入った経由（pinned=固定 / search=束ねの検索）。
export type UsedMemory = { id: string; via: "pinned" | "search" };
// RIT-84: そのターンの記憶検索がどう終わったか。v2_generation.memory_retrieval と同じ値。
export type MemoryRetrievalMarker = "ok" | "pinned_only" | "disabled" | "off";

// RIT-102: 逃げ道チェーンの 1 試行分。使った順に並び、最後の要素が採用モデル
// （全滅時は全要素が失敗理由を持つ）。
export type ModelAttempt = {
  model: string;
  outcome: "ok" | "refused" | "error" | "timeout";
  detail?: string;
};

// v2_generation 1 行分。engine の generate ノードが 1 回の生成ごとに作り、persist が events の
// 先頭に "generation" イベントとして載せる（SSE には流さん）。
export type GenerationRecord = {
  generationId: string;
  model: string;
  // 実際に返事を返した実行先（OpenRouter の provider 名）。未記録は NULL、引けんかった時は "unknown"。
  provider?: string | null;
  // OpenRouter 側の生成 id（gen-…）。実行先の照合・課金の確認に使う。
  upstreamId?: string | null;
  promptVersion: string;
  systemPrompt: string;
  // 送った messages[]（system は含まん。system は systemPrompt）。
  request: HistoryMessage[];
  rawOutput: string;
  usage: { inputTokens: number; outputTokens: number; totalTokens: number } | null;
  latencyMs: number;
  // "aborted" は engine 側が request を止めた時（受信字数の上限か締切）。理由は truncated に載る。
  status: "ok" | "error" | "aborted";
  error?: string;
  // 1 ターンの上限で切った生成。chars = 受け取った生の字数が上限を超えた、deadline = 締切（timeoutMs）。
  truncated?: "chars" | "deadline";
  // 逃げ道チェーンを組んだ時の試行履歴（単モデルでも 1 件入る）。切り替えの理由を D1 に残す。
  attempts?: ModelAttempt[];
  // このターンに掛けた締切（設定値を記録して後から値を追えるようにする）。
  timeoutMs?: number;
  // 層ごとの使用字数（RIT-71）。compose が測った値を persist が context_usage_json へ書く。
  // 記録の無い旧行・生成を経ない保存では省略。
  contextUsage?: ContextUsage;
  // RIT-84: 記憶の塊に実際に入った記憶（入った順）と、そのターンの検索の終わり方。
  // persist が v2_generation_memory・v2_generation.memory_retrieval へ書く。
  usedMemories?: UsedMemory[];
  memoryRetrieval?: MemoryRetrievalMarker;
};

export type TurnEvent =
  | { type: "token"; text: string }
  // preExtend: extend ノードの書き足しより前（初回生成分）に切れた塊かどうか。
  // N2 解析が水増し前の本文を塊単位で復元するのに使う（graph.ts の chunk ノードで
  // 生の出力内の開始位置と preExtendRawLength を比べて決める）。
  | {
      type: "chunk";
      seq: number;
      text: string;
      judge: JudgeResult;
      attempt: number;
      preExtend: boolean;
      // RIT-67: 1 つ前に配った塊を出してからこの塊を出すまでの間（ミリ秒）。
      // emit が配信の時だけ付ける。保存用の events・導入前の出来事には無い。
      gapMs?: number;
      // RIT-67: この塊を出した時のエンジンの時計 now() の値（ミリ秒の epoch）。
      // 画面は端末の時計と比べん（部屋が SSE で送る時に経過へ換えるのは RIT-69）。
      emittedAt?: number;
    }
  // 判定で 2 回落ちて配らんことにした塊。本文には出さず、監視と transcript の数字にだけ使う。
  // text/judge は保存用の events だけが持つ。配信には載せん（SSE スキーマが削る）。
  | {
      type: "dropped";
      seq: number;
      reasons: string[];
      attempt: number;
      text?: string;
      judge?: JudgeResult;
    }
  | ({ type: "generation" } & GenerationRecord)
  // ターンの観測値だけを SSE へ流す。generation 本体は systemPrompt と request 丸ごとを抱えとるので
  // 配信に載せられん（engine テストが not.toContain("generation") で固定しとる）。ベンチが要るのは
  // 「字数不足で書き足しを食らったか」「打ち切られたか」だけなので、その 2 つを別の軽い事象で出す。
  | {
      type: "turn-meta";
      extended: number;
      truncated: "chars" | "deadline" | null;
      model: string;
      latencyMs: number;
      // 実際に閾値・penalty・目安字数を決めた段（--mechanics 指定時は台帳の段とズレる）。
      // 段ごとの率は全部これで集計する。台本の intent とは別物。
      mechanicsPhase: ScenePhase;
      // extend が走る前の本文（初回生成）の可視字数。extend が走らんかったターンでも
      // 常に入る（shortfall の連続量は発火の有無に関わらず要る）。
      preExtendVisibleChars: number;
      // 文脈の予算で model へ渡さんかった古い履歴の件数。長い会話で「忘れた」と「切った」を見分ける。
      omittedHistoryMessages: number;
      // RIT-70: そのターンで、書き直しても判定を通らず配らなかった塊の数。
      // 導入前に保存された事象には無いので optional。
      droppedChunks?: number;
      // RIT-70: そのターンで書き直しを呼んだ回数（0〜3）。同上 optional。
      regeneratedChunks?: number;
    }
  | {
      type: "done";
      conversationId: string;
      turn: number;
      generationId: string | null;
      // 各塊の表示予定を最初の塊からの経過ミリ秒で持つ（先頭は 0）。端末の時計に依らんため。
      // 保存済みの旧イベントは v2_chunk.send_at と同じ絶対時刻のまま残るので、受け手は先頭を引いて読む。
      // 塊が無い失敗ターンは空配列。
      // 古い保存済みイベント再生では欠けるため optional。
      sendAt?: number[];
      // 保存した時刻（サーバの時計）。開き直した画面が、とうに経った分を差し引く基準。
      savedAt?: number;
      // 配る瞬間にサーバが付ける現在時刻（保存はせん）。savedAt との差が「保存からの経過」になる。
      serverNow?: number;
    }
  | { type: "error"; message: string };

export type TurnStoreLoaded = { history: HistoryMessage[]; ledger: SceneLedger; turn: number };

export type SaveTurnInput = {
  conversationId: string;
  turn: number;
  userText: string;
  events: TurnEvent[];
  ledger: SceneLedger;
  // LangGraph の thread_id。engine が渡さん場合は conversationId と同じ値で保存する。
  threadId?: string;
  // このターンの生成が解放した伏線。engine が渡した候補だけを記録し、
  // 同じバッチで本文と一緒に入れるので、本文だけ残って解放だけ消えた形にせん。
  foreshadowUnlocks?: string[];
};

// load() が返す turn は「次に演じるターン番号」（graph.ts の intake がそのまま state.turn に入れ、
// persist が同じ値で saveTurn する）。空の会話は 1。createMemoryTurnStore と同じ意味。
export type TurnStore = {
  load: (conversationId: string) => Promise<TurnStoreLoaded>;
  saveTurn: (input: SaveTurnInput) => Promise<{ chunkSendAt: number[] }>;
};

export type D1TurnStoreOptions = {
  userId: string;
  characterId: string;
  // 会話の初回 insert で固定するキャラ版。以後のターンで参照は変えん
  //（onConflictDoUpdate の set に含めておらん）。旧会話・版未導入の流れでは省略。
  characterVersionId?: string;
  promptVersion: string;
  beforeTurn?: number;
  // engine が使う履歴件数の上限。省略した従来の読込は全件返す（画面や検証用のstoreと混ざらんように）。
  historyMessageLimit?: number;
  extractMemory?: boolean;
  // RIT-202: true の時 saveTurn は assistant 行だけを同じ (conv,turn,role) の新しい枝
  // （branch_no+1・active=1）として保存し、既存枝は眠らせる。user 行と同一ターンの
  // 削除系（memory 出処の cascade 保護）・記憶 job は一切触らん。再生成専用。
  branch?: boolean;
};

// 板 TalkFirst のヘッダに出す場面と関係。開き口で始めた会話だけ値が入る。
export const readConversationOpening = async (
  db: V2Db,
  conversationId: string,
): Promise<{ openingScene: string | null; openingRelation: string | null } | null> => {
  const [row] = await db
    .select({
      openingScene: v2ConversationTable.openingScene,
      openingRelation: v2ConversationTable.openingRelation,
    })
    .from(v2ConversationTable)
    .where(eq(v2ConversationTable.id, conversationId))
    .limit(1);
  return row ?? null;
};

// 板 TalkFirst「前に話した子と、新しく話し始めた時」の「ゆうべのつづき」カードに出す、
// 同じキャラとの前の会話とその最後の文。自分より前に作られ・文のある一番新しい会話を返す。
// 文の無い会話（開いてすぐ閉じた等）は対象外。無ければ null。
export const readPreviousConversationTail = async (
  db: V2Db,
  conversationId: string,
): Promise<{ conversationId: string; preview: string } | null> => {
  const [self] = await db
    .select({
      userId: v2ConversationTable.userId,
      characterId: v2ConversationTable.characterId,
      createdAt: v2ConversationTable.createdAt,
    })
    .from(v2ConversationTable)
    .where(eq(v2ConversationTable.id, conversationId))
    .limit(1);
  if (!self) return null;
  const earlier = await db
    .select({ id: v2ConversationTable.id })
    .from(v2ConversationTable)
    .where(
      and(
        eq(v2ConversationTable.userId, self.userId),
        eq(v2ConversationTable.characterId, self.characterId),
        lt(v2ConversationTable.createdAt, self.createdAt),
        ne(v2ConversationTable.id, conversationId),
      ),
    )
    .orderBy(desc(v2ConversationTable.createdAt));
  for (const conv of earlier) {
    const [last] = await db
      .select({ content: v2MessageTable.content })
      .from(v2MessageTable)
      .where(and(eq(v2MessageTable.conversationId, conv.id), eq(v2MessageTable.active, 1)))
      .orderBy(desc(v2MessageTable.turn), desc(v2MessageTable.createdAt))
      .limit(1);
    if (last) return { conversationId: conv.id, preview: last.content };
  }
  return null;
};

// 前の会話の id を返す内部の部品。自分より前に作られ文のある一番新しい会話。
const findPreviousConversationId = async (
  db: V2Db,
  conversationId: string,
): Promise<string | null> => {
  const [self] = await db
    .select({
      userId: v2ConversationTable.userId,
      characterId: v2ConversationTable.characterId,
      createdAt: v2ConversationTable.createdAt,
    })
    .from(v2ConversationTable)
    .where(eq(v2ConversationTable.id, conversationId))
    .limit(1);
  if (!self) return null;
  const earlier = await db
    .select({ id: v2ConversationTable.id })
    .from(v2ConversationTable)
    .where(
      and(
        eq(v2ConversationTable.userId, self.userId),
        eq(v2ConversationTable.characterId, self.characterId),
        lt(v2ConversationTable.createdAt, self.createdAt),
        ne(v2ConversationTable.id, conversationId),
      ),
    )
    .orderBy(desc(v2ConversationTable.createdAt));
  for (const conv of earlier) {
    const [any1] = await db
      .select({ id: v2MessageTable.id })
      .from(v2MessageTable)
      .where(and(eq(v2MessageTable.conversationId, conv.id), eq(v2MessageTable.active, 1)))
      .limit(1);
    if (any1) return conv.id;
  }
  return null;
};

// 板 TalkFirst「ゆうべのつづき」の生成の文脈。前の会話の最近の文を古い順で limit 件返す。
// 前の会話が無ければ null。
export const readPreviousConversationMessages = async (
  db: V2Db,
  conversationId: string,
  limit = 8,
): Promise<{ role: "user" | "assistant"; content: string }[] | null> => {
  const previousId = await findPreviousConversationId(db, conversationId);
  if (!previousId) return null;
  const rows = await db
    .select({ role: v2MessageTable.role, content: v2MessageTable.content })
    .from(v2MessageTable)
    .where(and(eq(v2MessageTable.conversationId, previousId), eq(v2MessageTable.active, 1)))
    .orderBy(desc(v2MessageTable.turn), desc(v2MessageTable.createdAt))
    .limit(limit);
  return rows.reverse();
};

export class ConversationAccessError extends Error {
  constructor() {
    super("会話が見つかりません");
    this.name = "ConversationAccessError";
  }
}

// INSERT の値の構築。storyId の条件 SQL が複雑さを押し上げるので本体から分ける。
const conversationInsertValues = (
  input: {
    conversationId: string;
    userId: string;
    characterId: string;
    promptVersion: string;
    versionId: string;
    storyId?: string;
    openingScene?: string;
    openingRelation?: string;
  },
  now: number,
) => ({
  id: input.conversationId,
  userId: input.userId,
  characterId: input.characterId,
  title: "",
  threadId: input.conversationId,
  promptVersion: input.promptVersion,
  characterVersionId: input.versionId,
  // 受付からジョブ実行までにストーリーが消えても外部キー違反で初回送信を落とさない。
  // INSERT と同じ SQL で所有者つきの存在を引き、消えていれば NULL で会話を残す。
  storyId: input.storyId
    ? sql`(select ${v2StoryTable.id} from ${v2StoryTable} where ${v2StoryTable.id} = ${input.storyId} and ${v2StoryTable.userId} = ${input.userId} and ${v2StoryTable.characterId} = ${input.characterId} limit 1)`
    : null,
  openingScene: input.openingScene ?? null,
  openingRelation: input.openingRelation ?? null,
  createdAt: now,
  updatedAt: now,
});

export const ensureConversationVersion = async (
  db: V2Db,
  input: {
    conversationId: string;
    userId: string;
    characterId: string;
    promptVersion: string;
    versionId: string;
    storyId?: string;
    openingScene?: string;
    openingRelation?: string;
  },
): Promise<string> => {
  const now = Date.now();
  await db
    .insert(v2ConversationTable)
    .values(conversationInsertValues(input, now))
    .onConflictDoNothing();
  let [row] = await db
    .select({
      userId: v2ConversationTable.userId,
      characterId: v2ConversationTable.characterId,
      characterVersionId: v2ConversationTable.characterVersionId,
    })
    .from(v2ConversationTable)
    .where(eq(v2ConversationTable.id, input.conversationId));
  if (!row || row.userId !== input.userId || row.characterId !== input.characterId) {
    throw new ConversationAccessError();
  }
  if (row.characterVersionId) return row.characterVersionId;
  await db
    .update(v2ConversationTable)
    .set({ characterVersionId: input.versionId })
    .where(
      and(
        eq(v2ConversationTable.id, input.conversationId),
        eq(v2ConversationTable.userId, input.userId),
        eq(v2ConversationTable.characterId, input.characterId),
        sql`${v2ConversationTable.characterVersionId} is null`,
      ),
    );
  [row] = await db
    .select({
      userId: v2ConversationTable.userId,
      characterId: v2ConversationTable.characterId,
      characterVersionId: v2ConversationTable.characterVersionId,
    })
    .from(v2ConversationTable)
    .where(eq(v2ConversationTable.id, input.conversationId));
  if (
    !row ||
    row.userId !== input.userId ||
    row.characterId !== input.characterId ||
    !row.characterVersionId
  ) {
    throw new ConversationAccessError();
  }
  return row.characterVersionId;
};

const assertConversationOwner = async (db: V2Db, opts: D1TurnStoreOptions, id: string) => {
  const [row] = await db
    .select({ userId: v2ConversationTable.userId, characterId: v2ConversationTable.characterId })
    .from(v2ConversationTable)
    .where(eq(v2ConversationTable.id, id));
  if (row && (row.userId !== opts.userId || row.characterId !== opts.characterId)) {
    throw new ConversationAccessError();
  }
};

// 移行済み会話には挨拶や連続するassistant発言があるため、配列位置でターンを推測しない。
export const readD1StoredTurn = async (
  db: V2Db,
  opts: D1TurnStoreOptions,
  conversationId: string,
  turn: number,
): Promise<HistoryMessage[]> => {
  await assertConversationOwner(db, opts, conversationId);
  return db
    .select({
      role: v2MessageTable.role,
      content: v2MessageTable.content,
      turn: v2MessageTable.turn,
    })
    .from(v2MessageTable)
    .where(
      and(
        eq(v2MessageTable.conversationId, conversationId),
        eq(v2MessageTable.turn, turn),
        eq(v2MessageTable.active, 1),
      ),
    )
    .orderBy(asc(v2MessageTable.createdAt), asc(v2MessageTable.id));
};

export const readOwnedImageKey = async (db: V2Db, userId: string, messageId: string) => {
  // v2 生成は v2_message.image_key、旧移行メッセージは legacy message 表側に画像キーが残る。
  const [row] = await db
    .select({ key: v2MessageTable.imageKey, legacyKey: messageTable.imageKey })
    .from(v2MessageTable)
    .innerJoin(v2ConversationTable, eq(v2ConversationTable.id, v2MessageTable.conversationId))
    .leftJoin(messageTable, eq(messageTable.id, v2MessageTable.id))
    .where(and(eq(v2MessageTable.id, messageId), eq(v2ConversationTable.userId, userId)));
  return row ? (row.key ?? row.legacyKey) : null;
};

// 即時 lookup で引けんかった実行先を後から書き戻す（RIT-100: /generation の索引は ~10s 遅れる）。
// upstream_id は INSERT 時に入っとるので provider 欄だけを更新する。
export const updateGenerationProvider = async (
  db: V2Db,
  generationId: string,
  provider: string,
): Promise<void> => {
  await db
    .update(v2GenerationTable)
    .set({ provider })
    .where(eq(v2GenerationTable.id, generationId));
};

type ChunkEvent = Extract<TurnEvent, { type: "chunk" }>;
type DroppedEvent = Extract<TurnEvent, { type: "dropped" }>;
type GenerationEvent = Extract<TurnEvent, { type: "generation" }>;

// 型注釈の optional を保存時の NULL に揃えるだけ（undefined も null も空として入れる）。
const toNull = (v: string | null | undefined): string | null => v ?? null;

const isChunkEvent = (event: TurnEvent): event is ChunkEvent => event.type === "chunk";
const isDroppedEvent = (event: TurnEvent): event is Extract<TurnEvent, { type: "dropped" }> =>
  event.type === "dropped";
const isGenerationEvent = (event: TurnEvent): event is GenerationEvent =>
  event.type === "generation";

// createMemoryTurnStore と同じ結合（chunk を seq 順に空行で繋ぐ）。履歴として model に戻す本文。
const assistantTextOf = (chunks: ChunkEvent[]): string =>
  chunks.map((chunkEvent) => chunkEvent.text).join("\n\n");

const RESPONSE_WRAPPER = /^\s*<response>([\S\s]*?)<\/response>\s*$/;

// 出力契約 <response><action/><dialogue/><inner/></response> の各タグの中身を抜く。
// splitChunks は <response> の包みを剥がしとるので、包みは有っても無くても受ける。
// 同じタグが複数あれば空行で繋ぐ（捨てん）。該当タグが無ければ null。
const TAG_PATTERNS = {
  action: /<action>([\S\s]*?)<\/action>/g,
  dialogue: /<dialogue>([\S\s]*?)<\/dialogue>/g,
  inner: /<inner>([\S\s]*?)<\/inner>/g,
} as const;

const extractTag = (content: string, tag: keyof typeof TAG_PATTERNS): string | null => {
  const body = RESPONSE_WRAPPER.exec(content)?.[1] ?? content;
  const parts = [...body.matchAll(TAG_PATTERNS[tag])].map((match) => match[1].trim());
  return parts.length > 0 ? parts.join("\n\n") : null;
};

export const sceneLedgerSchema = z.object({
  phase: z.enum(["conversation", "intimate", "erotic", "climax", "afterglow"]),
  location: z.string().nullable(),
  time: z.string().nullable(),
  present: z.array(z.string()),
  clothing: z.record(z.string(), z.string()),
  position: z.string().nullable(),
  lastEvents: z.array(z.string()),
  // v0002 で持ち物を追加。旧台帳行には無いので、無ければ空として読む（後方互換）。
  items: z.record(z.string(), z.string()).default({}),
}) satisfies z.ZodType<SceneLedger>;

// 壊れた ledger_json は null を返し、呼び出し側が一個前の台帳へ遡る。
// ここで投げると会話そのものが止まる（RIT-118 確かめ要件）。warn は呼び出し側が出す。
const tryParseLedger = (ledgerJson: string): SceneLedger | null => {
  try {
    const parsed = sceneLedgerSchema.safeParse(JSON.parse(ledgerJson));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
};

// 壊れた台帳は捨てて手前へ遡る。台帳が全滅しても会話は止めん（RIT-118）。
// 遡った事実は運用で追えるよう構造化ログに残す（apps/v2 の document.ts と同じ出し方）。
const pickLedger = (
  rows: { turn: number; ledgerJson: string }[],
  conversationId: string,
): SceneLedger => {
  const skippedTurns: number[] = [];
  let ledger: SceneLedger | null = null;
  for (const row of rows) {
    ledger = tryParseLedger(row.ledgerJson);
    if (ledger) break;
    skippedTurns.push(row.turn);
  }
  if (skippedTurns.length > 0) {
    // 飛ばした番号そのものではなく個数だけ残す（RIT-66 NFR-1 の項目に合わせる）。
    logEvent({
      event: "ledger_fallback",
      level: "warn",
      conversationId,
      count: skippedTurns.length,
    });
  }
  return ledger ?? emptyLedger();
};

// role の並びは 'assistant' < 'user' の辞書順やと逆になるので、明示的に user を先にする。
const userFirst = sql`case ${v2MessageTable.role} when 'user' then 0 else 1 end`;

/**
 * 手直し用: 会話の最新台帳行をまるごと差し替える（RIT-118）。
 * load は最新台帳を拾うので、直した値がそのまま次のターンの指示文に入る。
 * 台帳行が無い会話（1 ターンも persist されてない）は null を返す。
 */
export const updateLatestLedger = async (
  db: V2Db,
  opts: D1TurnStoreOptions,
  conversationId: string,
  ledger: SceneLedger,
): Promise<number | null> => {
  await assertConversationOwner(db, opts, conversationId);
  const [latest] = await db
    .select({ turn: v2LedgerTable.turn })
    .from(v2LedgerTable)
    .where(eq(v2LedgerTable.conversationId, conversationId))
    .orderBy(desc(v2LedgerTable.turn))
    .limit(1);
  if (!latest) return null;
  await db
    .update(v2LedgerTable)
    .set({ ledgerJson: JSON.stringify(ledger) })
    .where(
      and(eq(v2LedgerTable.conversationId, conversationId), eq(v2LedgerTable.turn, latest.turn)),
    );
  return latest.turn;
};

/**
 * 雰囲気の切り替え用: 最新台帳行の phase だけを書き換える（RIT-202 板 Mood）。
 * 全体を読み直してから書き戻すと、開いた時点の台帳で「生成で新しく作られた行」の
 * 場面・持ち物・登場人物を古い値で潰す。json_set で場の1項目だけ更新すれば
 * 読み→書きの間に行が入れ替わっても他の項目は失われん。
 * 台帳行が無い会話は null を返す。
 */
export const updateLatestLedgerPhase = async (
  db: V2Db,
  opts: D1TurnStoreOptions,
  conversationId: string,
  phase: SceneLedger["phase"],
): Promise<number | null> => {
  await assertConversationOwner(db, opts, conversationId);
  // 最新行の選択と更新は 1 文にしないと、読み→書きの間に返事の保存で
  // 新しい台帳行が積まれた時、古い行だけを直して成功を返してしまい、
  // 選んだ雰囲気が次の読み込み（新しい行）に出ない。
  const rows = await db
    .update(v2LedgerTable)
    .set({
      ledgerJson: sql`json_set(${v2LedgerTable.ledgerJson}, '$.phase', ${phase})`,
    })
    .where(
      and(
        eq(v2LedgerTable.conversationId, conversationId),
        eq(
          v2LedgerTable.turn,
          sql`(select max(${v2LedgerTable.turn}) from ${v2LedgerTable} where ${v2LedgerTable.conversationId} = ${conversationId})`,
        ),
      ),
    )
    .returning({ turn: v2LedgerTable.turn });
  return rows[0]?.turn ?? null;
};

/**
 * 手直し画面用: 会話の最新台帳を返す（RIT-118）。
 * load と同じく壊れた行は直近3件の中で遡り、全滅なら初期台帳。
 * 台帳行そのものが無い会話は null（画面は「まだ台帳がない」を出す）。
 */
export const loadLatestLedger = async (
  db: V2Db,
  opts: D1TurnStoreOptions,
  conversationId: string,
): Promise<SceneLedger | null> => {
  await assertConversationOwner(db, opts, conversationId);
  const rows = await db
    .select({ turn: v2LedgerTable.turn, ledgerJson: v2LedgerTable.ledgerJson })
    .from(v2LedgerTable)
    .where(eq(v2LedgerTable.conversationId, conversationId))
    .orderBy(desc(v2LedgerTable.turn))
    .limit(3);
  if (rows.length === 0) return null;
  return pickLedger(rows, conversationId);
};

export type ConversationTurnState = { exists: boolean; turn: number };

// 受付と復旧で必要なのは会話の有無と次の番号だけ。本文まで読むと長い会話ほど
// 受付が重くなるので、空かどうかの判定だけを SQL へ寄せて本文そのものは返さない。
// active な行は turn ごと user/assistant で最大2行なので、末尾2行だけ見れば
// 末尾ターンの生死を全履歴を読まずに決められる。
export const readConversationTurnState = async (
  db: V2Db,
  opts: D1TurnStoreOptions,
  conversationId: string,
): Promise<ConversationTurnState> => {
  const [conversation] = await db
    .select({ userId: v2ConversationTable.userId, characterId: v2ConversationTable.characterId })
    .from(v2ConversationTable)
    .where(eq(v2ConversationTable.id, conversationId));
  if (!conversation) return { exists: false, turn: 1 };
  if (conversation.userId !== opts.userId || conversation.characterId !== opts.characterId) {
    throw new ConversationAccessError();
  }
  const rows = await db
    .select({
      turn: v2MessageTable.turn,
      role: v2MessageTable.role,
      emptyAssistant:
        sql<number>`case when ${v2MessageTable.role} = 'assistant' and trim(${v2MessageTable.content}, ${sql.raw(JS_TRIM_CODEPOINTS)}) = '' then 1 else 0 end`.mapWith(
          Number,
        ),
    })
    .from(v2MessageTable)
    .where(
      and(
        eq(v2MessageTable.conversationId, conversationId),
        eq(v2MessageTable.active, 1),
        opts.beforeTurn === undefined ? undefined : lt(v2MessageTable.turn, opts.beforeTurn),
      ),
    )
    .orderBy(desc(v2MessageTable.turn))
    .limit(2);
  const latestTurn = rows[0]?.turn;
  if (latestTurn === undefined) return { exists: true, turn: 1 };
  const latestRows = rows.filter((row) => row.turn === latestTurn);
  const assistants = latestRows.filter((row) => row.role === "assistant");
  const latestIsDead =
    latestRows.some((row) => row.role === "user") &&
    assistants.length > 0 &&
    assistants.every((row) => row.emptyAssistant === 1);
  return { exists: true, turn: latestIsDead ? latestTurn : latestTurn + 1 };
};

export type DisplayHistoryRow = {
  id: string;
  turn: number;
  role: "user" | "assistant";
  content: string;
  imageKey: string | null;
};

export const DISPLAY_HISTORY_PAGE_TURNS = 10;

export type DisplayHistoryPage = {
  turn: number;
  history: DisplayHistoryRow[];
  hasMore: boolean;
  nextBeforeTurn: number | null;
};

export type DisplayHistoryQuery = {
  beforeTurn?: number;
  fromTurn?: number;
};

type DisplayTurnAggregate = {
  turn: number;
  hasUser: number;
  assistants: number;
  emptyAssistants: number;
};

const deadDisplayTurn = (row: DisplayTurnAggregate): boolean =>
  row.hasUser === 1 && row.assistants > 0 && row.emptyAssistants === row.assistants;

const displayTurnAggregateSelection = {
  turn: v2MessageTable.turn,
  hasUser: sql<number>`max(case when ${v2MessageTable.role} = 'user' then 1 else 0 end)`.mapWith(
    Number,
  ),
  assistants: sql<number>`count(case when ${v2MessageTable.role} = 'assistant' then 1 end)`.mapWith(
    Number,
  ),
  emptyAssistants:
    sql<number>`count(case when ${v2MessageTable.role} = 'assistant' and trim(${v2MessageTable.content}, ${sql.raw(JS_TRIM_CODEPOINTS)}) = '' then 1 end)`.mapWith(
      Number,
    ),
};

// 画面のページングは本文を全部読んでから JS で捨てると長い会話ほど重い。
// turn ごとの存亡だけを新しい側から数え、選んだターンの本文だけを読む。
const readDisplayTurnAggregates = async (
  db: V2Db,
  conversationId: string,
  input: { beforeTurn?: number; limit: number },
): Promise<DisplayTurnAggregate[]> =>
  db
    .select(displayTurnAggregateSelection)
    .from(v2MessageTable)
    .where(
      and(
        eq(v2MessageTable.conversationId, conversationId),
        eq(v2MessageTable.active, 1),
        input.beforeTurn === undefined ? undefined : lt(v2MessageTable.turn, input.beforeTurn),
      ),
    )
    .groupBy(v2MessageTable.turn)
    .orderBy(desc(v2MessageTable.turn))
    .limit(input.limit);

const DISPLAY_TURN_BATCH = 32;

const readLiveDisplayTurns = async (
  db: V2Db,
  conversationId: string,
  input: { beforeTurn?: number; limit: number },
): Promise<number[]> => {
  const liveTurns: number[] = [];
  let beforeTurn = input.beforeTurn;
  while (liveTurns.length < input.limit) {
    // 初回表示には hasMore の境界を含む十数件だけ要る。定数の塊で読むと、
    // 長い会話ほど画面へ出さないターンまで余分に読んでしまう。
    const batchLimit = Math.min(DISPLAY_TURN_BATCH, input.limit - liveTurns.length);
    const batch = await readDisplayTurnAggregates(db, conversationId, {
      beforeTurn,
      limit: batchLimit,
    });
    if (batch.length === 0) break;
    liveTurns.push(...batch.filter((row) => !deadDisplayTurn(row)).map((row) => row.turn));
    beforeTurn = batch.at(-1)?.turn;
    if (batch.length < batchLimit) break;
  }
  return liveTurns;
};

const readDisplayNextTurn = async (db: V2Db, conversationId: string): Promise<number> => {
  const [latest] = await readDisplayTurnAggregates(db, conversationId, { limit: 1 });
  if (!latest) return 1;
  return deadDisplayTurn(latest) ? latest.turn : latest.turn + 1;
};

const readDisplayRows = async (
  db: V2Db,
  conversationId: string,
  turnCondition: SQL | undefined,
): Promise<DisplayHistoryRow[]> => {
  const rawRows = await db
    .select({
      id: v2MessageTable.id,
      turn: v2MessageTable.turn,
      role: v2MessageTable.role,
      content: v2MessageTable.content,
      imageKey: v2MessageTable.imageKey,
      legacyImageKey: messageTable.imageKey,
    })
    .from(v2MessageTable)
    .leftJoin(messageTable, eq(messageTable.id, v2MessageTable.id))
    .where(
      and(
        eq(v2MessageTable.conversationId, conversationId),
        eq(v2MessageTable.active, 1),
        turnCondition,
      ),
    )
    .orderBy(asc(v2MessageTable.turn), userFirst);
  return rawRows.map((row) => ({
    id: row.id,
    turn: row.turn,
    role: row.role,
    content: row.content,
    imageKey: row.imageKey ?? row.legacyImageKey,
  }));
};

// 生成や内部処理へ渡す表示履歴。画面のページングとは分けて、従来どおり会話全体を返す。
// 画像だけのターンが続いても直前の本文を落とさないことが、画像・動画生成の前提になっている。
export const readDisplayHistory = async (
  db: V2Db,
  opts: D1TurnStoreOptions,
  conversationId: string,
): Promise<{ turn: number; history: DisplayHistoryRow[] }> => {
  await assertConversationOwner(db, opts, conversationId);
  const rows = await readDisplayRows(db, conversationId, undefined);
  const { live, nextTurn } = splitDeadTurns(rows);
  return { turn: nextTurn, history: live };
};

// 画面の履歴と次の番号を 1 回の読込から作る（GET history と ChatRoom の job.turn が同じ値を見る）。
export const readDisplayHistoryPage = async (
  db: V2Db,
  opts: D1TurnStoreOptions,
  conversationId: string,
  query: DisplayHistoryQuery = {},
): Promise<DisplayHistoryPage> => {
  await assertConversationOwner(db, opts, conversationId);
  const nextTurn = await readDisplayNextTurn(db, conversationId);
  if (query.fromTurn !== undefined) {
    const rows = await readDisplayRows(
      db,
      conversationId,
      gte(v2MessageTable.turn, query.fromTurn),
    );
    const { live } = splitDeadTurns(rows);
    const olderTurns = await readLiveDisplayTurns(db, conversationId, {
      beforeTurn: query.fromTurn,
      limit: 1,
    });
    return {
      turn: nextTurn,
      history: live,
      hasMore: olderTurns.length > 0,
      nextBeforeTurn: olderTurns.length > 0 ? query.fromTurn : null,
    };
  }

  const liveTurns = await readLiveDisplayTurns(db, conversationId, {
    beforeTurn: query.beforeTurn,
    limit: DISPLAY_HISTORY_PAGE_TURNS + 1,
  });
  const pageTurns = liveTurns.slice(0, DISPLAY_HISTORY_PAGE_TURNS);
  if (pageTurns.length === 0) {
    return { turn: nextTurn, history: [], hasMore: false, nextBeforeTurn: null };
  }
  const rows = await readDisplayRows(db, conversationId, inArray(v2MessageTable.turn, pageTurns));
  const oldestPageTurn = pageTurns.at(-1)!;
  return {
    turn: nextTurn,
    history: rows,
    hasMore: liveTurns.length > pageTurns.length,
    nextBeforeTurn: liveTurns.length > pageTurns.length ? oldestPageTurn : null,
  };
};

export type ConversationImageRow = {
  id: string;
  turn: number;
  imageKey: string;
  generationId: string | null;
  // 4コマ漫画の束（RIT-189）。同じ起動のコマは同じ値、並びは panelIndex。
  groupId: string | null;
  panelIndex: number | null;
  createdAt: number;
};

// 画像履歴の一覧（RIT-185）。生成記録ではなく画面のメッセージを正にする:
// 削除はメッセージ行ごと消すので、ここは画像付き v2_message だけを見れば一覧から消える。
// 生成記録は起動の監査として残すため、message が残っているものだけを拾う結合にする。
export const listConversationImages = async (
  db: V2Db,
  opts: D1TurnStoreOptions,
  conversationId: string,
): Promise<ConversationImageRow[]> => {
  await assertConversationOwner(db, opts, conversationId);
  const rows = await db
    .select({
      id: v2MessageTable.id,
      turn: v2MessageTable.turn,
      imageKey: v2MessageTable.imageKey,
      legacyImageKey: messageTable.imageKey,
      generationId: v2ImageGenerationTable.id,
      groupId: v2ImageGenerationTable.groupId,
      panelIndex: v2ImageGenerationTable.panelIndex,
      createdAt: v2MessageTable.createdAt,
    })
    .from(v2MessageTable)
    .leftJoin(messageTable, eq(messageTable.id, v2MessageTable.id))
    .leftJoin(v2ImageGenerationTable, eq(v2ImageGenerationTable.messageId, v2MessageTable.id))
    .where(
      and(
        eq(v2MessageTable.conversationId, conversationId),
        eq(v2MessageTable.active, 1),
        sql`coalesce(${v2MessageTable.imageKey}, ${messageTable.imageKey}) is not null`,
      ),
    )
    .orderBy(desc(v2MessageTable.createdAt), desc(v2MessageTable.id));
  return rows
    .filter((row) => (row.imageKey ?? row.legacyImageKey) !== null)
    .map((row) => ({
      id: row.id,
      turn: row.turn,
      imageKey: (row.imageKey ?? row.legacyImageKey) as string,
      generationId: row.generationId ?? null,
      groupId: row.groupId ?? null,
      panelIndex: row.panelIndex ?? null,
      createdAt: row.createdAt,
    }));
};

// 画像メッセージの削除（RIT-185）。行ごと消すので履歴・一覧・i2i 参照元から姿が消える。
// 生成記録は「何を投げたか」の監査として残し、呼び出し側へ R2 キーを返して実体も消す。
// 本人の会話の画像付き行以外は null（404 へ倒す）。
export const deleteConversationImage = async (
  db: V2Db,
  opts: D1TurnStoreOptions,
  conversationId: string,
  messageId: string,
): Promise<string | null> => {
  await assertConversationOwner(db, opts, conversationId);
  const [row] = await db
    .select({
      imageKey: v2MessageTable.imageKey,
      legacyImageKey: messageTable.imageKey,
    })
    .from(v2MessageTable)
    .leftJoin(messageTable, eq(messageTable.id, v2MessageTable.id))
    .where(
      and(eq(v2MessageTable.id, messageId), eq(v2MessageTable.conversationId, conversationId)),
    );
  const imageKey = row ? (row.imageKey ?? row.legacyImageKey) : null;
  if (!row || !imageKey) return null;
  // chunk は画像行には普通無いが、FK で残ると行が消せんので先に掃除する。
  await db.batch([
    db.delete(v2ChunkTable).where(eq(v2ChunkTable.messageId, messageId)),
    db.delete(v2MessageTable).where(eq(v2MessageTable.id, messageId)),
  ]);
  return imageKey;
};

/**
 * v2_* テーブルに保存する TurnStore。
 * saveTurn は 1 回の D1 batch（トランザクション）で書くので、途中失敗で半端な行は残らん。
 * 同じ (conversationId, turn) を二度保存したら置き換える（既存の message/chunk/ledger/generation を
 * 消してから入れる）。
 * persist はストリーム完了後の最終ノードで、利用者は chunk を既に見とる。再実行（checkpoint からの
 * 再開・SSE 切断後の再送）で unique index に当たって turn 全体を失敗させるより、DB を最後に
 * 表示された内容へ揃える方が履歴の一貫性を保てる。
 *
 * ローカル D1 への migration: `pnpm db:migrate:local`。
 * 本番 D1 への migration は wrangler login 済みの Mac で `pnpm db:migrate:remote`
 * （= `wrangler d1 migrations apply adult-ai-db --remote`）。
 */
// generation/chunk/dropped の行 insert は saveTurn の通常経路と枝経路で共通。
// 生成行は消さない方針なので、同一 generationId の再保存は重複として捨てる。
const insertGenerationRows = (
  db: V2Db,
  generations: GenerationEvent[],
  input: { conversationId: string; turn: number },
  now: number,
) =>
  generations.map((generation) =>
    db
      .insert(v2GenerationTable)
      .values({
        id: generation.generationId,
        conversationId: input.conversationId,
        turn: input.turn,
        model: generation.model,
        provider: toNull(generation.provider),
        upstreamId: toNull(generation.upstreamId),
        promptVersion: generation.promptVersion,
        systemPrompt: generation.systemPrompt,
        requestJson: JSON.stringify(generation.request),
        rawOutput: generation.rawOutput,
        usageJson: generation.usage ? JSON.stringify(generation.usage) : null,
        latencyMs: generation.latencyMs,
        status: generation.status,
        error: generation.error ?? null,
        attemptsJson: generation.attempts ? JSON.stringify(generation.attempts) : null,
        timeoutMs: generation.timeoutMs ?? null,
        // 層ごとの使用字数（RIT-71）。request_json の形は変えんので別列に入れる。
        contextUsageJson: generation.contextUsage ? JSON.stringify(generation.contextUsage) : null,
        // 記憶検索の終わり方（RIT-84）。検索を走らせんかった保存は NULL。
        memoryRetrieval: generation.memoryRetrieval ?? null,
        createdAt: now,
      })
      .onConflictDoNothing({ target: v2GenerationTable.id }),
  );

// その生成で指示文へ入った記憶（RIT-84）。生成行と同じ batch で書くので、
// 「使った記憶」の記録は必ず generation の行と一緒に在る。
const insertGenerationMemoryRows = (db: V2Db, generations: GenerationEvent[]) =>
  generations.flatMap((generation) =>
    generationMemoryStatements(db, generation.generationId, generation.usedMemories ?? []),
  );

const insertChunkRows = (
  db: V2Db,
  chunks: ChunkEvent[],
  messageId: string,
  sendTimes: number[],
  now: number,
) =>
  chunks.map((chunkEvent, index) =>
    db.insert(v2ChunkTable).values({
      id: crypto.randomUUID(),
      messageId,
      seq: chunkEvent.seq,
      text: chunkEvent.text,
      judgeJson: JSON.stringify(chunkEvent.judge),
      attempt: chunkEvent.attempt,
      sendAt: sendTimes[index],
      createdAt: now,
    }),
  );

const insertDroppedRows = (db: V2Db, dropped: DroppedEvent[], messageId: string, now: number) =>
  dropped.map((droppedEvent) =>
    db.insert(v2ChunkTable).values({
      id: crypto.randomUUID(),
      messageId,
      seq: droppedEvent.seq,
      text: droppedEvent.text ?? "",
      judgeJson: JSON.stringify(droppedEvent.judge ?? { ok: false, reasons: droppedEvent.reasons }),
      attempt: droppedEvent.attempt,
      dropped: 1,
      createdAt: now,
    }),
  );

// 生成が知らない識別子や別ストーリーの伏線を踏まんよう、会話へ結ばれた
// ストーリーの伏線だけへ絞る。engine 側でも候補へ絞るが、保存層でも漏らさん。
const validForeshadowUnlocks = async (db: V2Db, input: SaveTurnInput): Promise<string[]> => {
  const requested = [...new Set(input.foreshadowUnlocks ?? [])].filter((id) => id.length > 0);
  if (requested.length === 0) return [];
  const [conversation] = await db
    .select({ storyId: v2ConversationTable.storyId })
    .from(v2ConversationTable)
    .where(eq(v2ConversationTable.id, input.conversationId));
  if (!conversation?.storyId) return [];
  const rows = await db
    .select({ id: v2ForeshadowTable.id })
    .from(v2ForeshadowTable)
    .where(
      and(
        eq(v2ForeshadowTable.storyId, conversation.storyId),
        inArray(v2ForeshadowTable.id, requested),
      ),
    );
  const valid = new Set(rows.map((row) => row.id));
  return requested.filter((id) => valid.has(id));
};

// 解放の記録は (conversation, foreshadow) が主キーなので、枝替えや再送で同じ id が
// 来ても重複させん。engine が候補へ絞った id だけを受け取る前提。
const insertForeshadowUnlockRows = (db: V2Db, input: SaveTurnInput, now: number) =>
  (input.foreshadowUnlocks ?? []).map((foreshadowId) =>
    db
      .insert(v2ForeshadowUnlockTable)
      .values({
        conversationId: input.conversationId,
        foreshadowId,
        unlockedTurn: input.turn,
        unlockedBy: "model",
        createdAt: now,
      })
      .onConflictDoNothing(),
  );

// 同じ turn の user/assistant それぞれで、既存系列の最大 branch_no を返す（RIT-202）。
const sameTurnBranchMaxes = async (db: V2Db, sameTurn: SQL | undefined) => {
  const maxBranchOf = (role: "user" | "assistant") =>
    db
      .select({ maxBranch: sql<number>`coalesce(max(${v2MessageTable.branchNo}), -1)` })
      .from(v2MessageTable)
      .where(and(sameTurn, eq(v2MessageTable.role, role)))
      .then((rows) => rows[0]?.maxBranch ?? -1);
  return Promise.all([maxBranchOf("user"), maxBranchOf("assistant")]);
};

// RIT-202 再生成: assistant 行だけ新しい枝として保存。user 行・memory 出処・
// 同ターンの削除系は触らん。台帳だけ最新生成へ入れ直す。
const saveAssistantBranchTurn = async (args: {
  db: V2Db;
  input: Parameters<TurnStore["saveTurn"]>[0];
  assistantMessageId: string;
  assistantText: string;
  chunks: ChunkEvent[];
  dropped: DroppedEvent[];
  generations: GenerationEvent[];
  sendTimes: number[];
  lastGeneration: GenerationEvent | undefined;
  now: number;
  nextBranchNo: number;
}) => {
  const {
    db,
    input,
    assistantMessageId,
    assistantText,
    chunks,
    dropped,
    generations,
    sendTimes,
    lastGeneration,
    now,
    nextBranchNo,
  } = args;
  const sameTurn = and(
    eq(v2MessageTable.conversationId, input.conversationId),
    eq(v2MessageTable.turn, input.turn),
  );
  const assistantGroup = and(sameTurn, eq(v2MessageTable.role, "assistant"));
  await db.batch([
    db.update(v2MessageTable).set({ active: 0 }).where(assistantGroup),
    db.insert(v2MessageTable).values({
      id: assistantMessageId,
      conversationId: input.conversationId,
      turn: input.turn,
      role: "assistant",
      content: assistantText,
      action: extractTag(assistantText, "action"),
      dialogue: extractTag(assistantText, "dialogue"),
      inner: extractTag(assistantText, "inner"),
      generationId: toNull(lastGeneration?.generationId),
      provider: toNull(lastGeneration?.provider),
      upstreamId: toNull(lastGeneration?.upstreamId),
      branchNo: nextBranchNo,
      active: 1,
      createdAt: now,
    }),
    ...insertGenerationRows(db, generations, input, now),
    ...insertChunkRows(db, chunks, assistantMessageId, sendTimes, now),
    ...insertDroppedRows(db, dropped, assistantMessageId, now),
    ...insertForeshadowUnlockRows(db, input, now),
    db
      .delete(v2LedgerTable)
      .where(
        and(
          eq(v2LedgerTable.conversationId, input.conversationId),
          eq(v2LedgerTable.turn, input.turn),
        ),
      ),
    db.insert(v2LedgerTable).values({
      conversationId: input.conversationId,
      turn: input.turn,
      ledgerJson: JSON.stringify(input.ledger),
      createdAt: now,
    }),
    // 新しい枝の生成が使った記憶を同じバッチで入れる（generation_id 側が正本、RIT-84）。
    ...insertGenerationMemoryRows(db, generations),
    // RIT-72 FR-7: このターンの枝替わりで、それ以降を覆う要約は元と合わんので無効にする。
    invalidateSummariesFromStatement(db, input.conversationId, input.turn),
  ]);
  return { chunkSendAt: sendTimes };
};

// 通常経路の保存: 会話行を起こし、同ターンの表示中行を置き換えて
// user/assistant/chunk/ledger/generation・記憶仕事・記憶の使用記録を 1 バッチで書く。
const saveTurnMainLine = async (args: {
  db: V2Db;
  opts: D1TurnStoreOptions;
  input: Parameters<TurnStore["saveTurn"]>[0];
  now: number;
  chunks: ChunkEvent[];
  sendTimes: number[];
  dropped: DroppedEvent[];
  generations: GenerationEvent[];
  assistantText: string;
  userMessageId: string;
  assistantMessageId: string;
  sameTurnActive: SQL | undefined;
  threadId: string;
  lastGeneration: GenerationEvent | undefined;
  userBranchMax: number;
  assistantBranchMax: number;
}) => {
  const {
    db,
    opts,
    input,
    now,
    chunks,
    sendTimes,
    dropped,
    generations,
    assistantText,
    userMessageId,
    assistantMessageId,
    sameTurnActive,
    threadId,
    lastGeneration,
    userBranchMax,
    assistantBranchMax,
  } = args;
  // この置き換えで消える記憶の主題。物理削除の後に主題ごと並べ直すので、
  // 消えた記憶が一番新しかった主題では次に新しい行が有効に戻る（RIT-86 FR-6）。
  const replacedSubjects = (
    await db
      .selectDistinct({ subject: v2MemoryTable.subject })
      .from(v2MemoryTable)
      .innerJoin(v2MemorySourceTable, eq(v2MemorySourceTable.memoryId, v2MemoryTable.id))
      .innerJoin(v2MessageTable, eq(v2MessageTable.id, v2MemorySourceTable.sourceMessageId))
      .where(and(sameTurnActive, ne(v2MemoryTable.subject, "")))
  ).map((row) => row.subject);
  await db.batch([
    db
      .insert(v2ConversationTable)
      .values({
        id: input.conversationId,
        userId: opts.userId,
        characterId: opts.characterId,
        threadId,
        promptVersion: opts.promptVersion,
        characterVersionId: toNull(opts.characterVersionId),
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: v2ConversationTable.id,
        set: { updatedAt: now, threadId },
      }),
    db.delete(v2MemoryTable).where(
      inArray(
        v2MemoryTable.id,
        db
          .select({ id: v2MemorySourceTable.memoryId })
          .from(v2MemorySourceTable)
          .where(
            inArray(
              v2MemorySourceTable.sourceMessageId,
              db.select({ id: v2MessageTable.id }).from(v2MessageTable).where(sameTurnActive),
            ),
          ),
      ),
    ),
    // 置き換え: 同じ turn の表示中行を chunk → message → ledger → generation の順（FK の子から）で消す。
    // 眠らせた枝（active=0）は記憶出処と生成記録ごと残す（RIT-202）。
    db
      .delete(v2ChunkTable)
      .where(
        inArray(
          v2ChunkTable.messageId,
          db.select({ id: v2MessageTable.id }).from(v2MessageTable).where(sameTurnActive),
        ),
      ),
    db.delete(v2MessageTable).where(sameTurnActive),
    db
      .delete(v2LedgerTable)
      .where(
        and(
          eq(v2LedgerTable.conversationId, input.conversationId),
          eq(v2LedgerTable.turn, input.turn),
        ),
      ),
    // 生成記録は消さない。失敗・枝替え・再送のどの経路でも実コールの出処として残す
    // （上流の利用料の突き合わせは行単位なので、置き換えで消すと過少計上になる）。
    ...insertGenerationRows(db, generations, input, now),
    db.insert(v2MessageTable).values({
      id: userMessageId,
      conversationId: input.conversationId,
      turn: input.turn,
      role: "user",
      content: input.userText,
      branchNo: userBranchMax + 1,
      createdAt: now,
    }),
    db.insert(v2MessageTable).values({
      id: assistantMessageId,
      conversationId: input.conversationId,
      turn: input.turn,
      role: "assistant",
      content: assistantText,
      action: extractTag(assistantText, "action"),
      dialogue: extractTag(assistantText, "dialogue"),
      inner: extractTag(assistantText, "inner"),
      generationId: toNull(lastGeneration?.generationId),
      provider: toNull(lastGeneration?.provider),
      upstreamId: toNull(lastGeneration?.upstreamId),
      branchNo: assistantBranchMax + 1,
      createdAt: now,
    }),
    // D1 は 1 文あたりのバインド変数が 100 個までなので、chunk は 1 行 1 文で入れる。
    // 予定時刻は塊列から一括計算して行ごとに割り当てる（RIT-67）。
    ...insertChunkRows(db, chunks, assistantMessageId, sendTimes, now),
    // 判定で落ちて配らんかった塊も、理由つきで残す（RIT-70）。sendAt は無し。
    ...insertDroppedRows(db, dropped, assistantMessageId, now),
    ...insertForeshadowUnlockRows(db, input, now),
    db.insert(v2LedgerTable).values({
      conversationId: input.conversationId,
      turn: input.turn,
      ledgerJson: JSON.stringify(input.ledger),
      createdAt: now,
    }),
    ...(opts.extractMemory &&
    assistantText.trim() &&
    (!lastGeneration || lastGeneration.status !== "error")
      ? [
          db.insert(v2MemoryJobTable).values({
            id: userMessageId,
            sourceMessageId: userMessageId,
            conversationId: input.conversationId,
            userId: opts.userId,
            characterId: opts.characterId,
            sourceTurn: input.turn,
            createdAt: now,
            updatedAt: now,
          }),
        ]
      : []),
    // このターンの生成が使った記憶（RIT-84）。生成行と同じバッチで入れる。
    ...insertGenerationMemoryRows(db, generations),
    // RIT-72 FR-7: このターン以降を覆う要約は置き換え後の元と合わんので無効にする。
    invalidateSummariesFromStatement(db, input.conversationId, input.turn),
    // 消えた記憶の主題を並べ直す（RIT-86）。この batch の記憶削除・発言置き換えが
    // 全部終わった後の状態で決まるよう、文は最後に置く。
    ...recomputeSupersessionStatements(db, input.conversationId, replacedSubjects),
  ]);
  return { chunkSendAt: sendTimes };
};

const selectMessageWindow = (
  db: V2Db,
  opts: D1TurnStoreOptions,
  conversationId: string,
  limit: number,
) =>
  db
    .select({
      turn: v2MessageTable.turn,
      role: v2MessageTable.role,
      content: v2MessageTable.content,
    })
    .from(v2MessageTable)
    .where(
      and(
        eq(v2MessageTable.conversationId, conversationId),
        eq(v2MessageTable.active, 1),
        opts.beforeTurn === undefined ? undefined : lt(v2MessageTable.turn, opts.beforeTurn),
        deadTurnExclusionSql({ conversationId, beforeTurn: opts.beforeTurn }),
      ),
    )
    // userFirst の式を ORDER BY へ入れると全行 sort になる。実列の role は asc で
    // assistant が先になり、逆順に拾う最新窓が従来の末尾 slice と同じ行を選ぶ。
    .orderBy(desc(v2MessageTable.turn), asc(v2MessageTable.role))
    .limit(limit);

const selectAllActiveMessages = (db: V2Db, opts: D1TurnStoreOptions, conversationId: string) =>
  db
    .select({
      turn: v2MessageTable.turn,
      role: v2MessageTable.role,
      content: v2MessageTable.content,
    })
    .from(v2MessageTable)
    .where(
      and(
        eq(v2MessageTable.conversationId, conversationId),
        eq(v2MessageTable.active, 1),
        opts.beforeTurn === undefined ? undefined : lt(v2MessageTable.turn, opts.beforeTurn),
      ),
    )
    .orderBy(asc(v2MessageTable.turn), userFirst);

const emptyTurnLoad = (): TurnStoreLoaded => ({
  history: [],
  ledger: emptyLedger(),
  turn: 1,
});

const readWindowTurnState = async (
  db: V2Db,
  opts: D1TurnStoreOptions,
  conversationId: string,
): Promise<ConversationTurnState | null> => {
  if (opts.historyMessageLimit === undefined) return null;
  return readConversationTurnState(db, opts, conversationId);
};

const selectMessagesForLoad = (
  db: V2Db,
  opts: D1TurnStoreOptions,
  conversationId: string,
  turnState: ConversationTurnState | null,
) => {
  if (!turnState) return selectAllActiveMessages(db, opts, conversationId);
  return selectMessageWindow(db, opts, conversationId, opts.historyMessageLimit ?? 0);
};

const orderMessagesForHistory = <T extends StoredTurnRow>(
  rows: T[],
  turnState: ConversationTurnState | null,
): T[] => {
  if (!turnState) return rows;
  return [...rows].sort(compareStoredTurnRows);
};

const nextTurnOf = (turnState: ConversationTurnState | null, split: { nextTurn: number }): number =>
  turnState?.turn ?? split.nextTurn;

const selectRecentLedgerRows = (db: V2Db, opts: D1TurnStoreOptions, conversationId: string) =>
  db
    .select({ turn: v2LedgerTable.turn, ledgerJson: v2LedgerTable.ledgerJson })
    .from(v2LedgerTable)
    .where(
      and(
        eq(v2LedgerTable.conversationId, conversationId),
        opts.beforeTurn === undefined ? undefined : lt(v2LedgerTable.turn, opts.beforeTurn),
      ),
    )
    .orderBy(desc(v2LedgerTable.turn))
    // 先頭が壊れとった時に一個前へ遡れるよう直近3件まで取る（それでも駄目なら初期台帳）。
    .limit(3);

const resolveLedgerRows = async (
  db: V2Db,
  conversationId: string,
  ledgerRows: { turn: number; ledgerJson: string }[],
  lastLiveTurn: number,
): Promise<{ turn: number; ledgerJson: string }[]> => {
  const latest = ledgerRows[0];
  if (!latest || latest.turn <= lastLiveTurn) return ledgerRows;
  return db
    .select({ turn: v2LedgerTable.turn, ledgerJson: v2LedgerTable.ledgerJson })
    .from(v2LedgerTable)
    .where(
      and(eq(v2LedgerTable.conversationId, conversationId), lte(v2LedgerTable.turn, lastLiveTurn)),
    )
    .orderBy(desc(v2LedgerTable.turn))
    .limit(3);
};

// 件数 0 の窓では本文行を1行も読めず、split だけでは末尾の生きたターンを失う。
// 台帳は履歴が空でも生成へ残すので、失敗ターンの metadata だけを遡って末尾を決める。
// 通常は最初の候補で止まり、本文は JS へ読み出さない。連続した失敗ターンが多い旧データだけ遡る。
const readLastLiveTurnForEmptyWindow = async (
  db: V2Db,
  conversationId: string,
  turnState: ConversationTurnState,
): Promise<number> => {
  let candidate = turnState.turn - 1;
  while (candidate >= 1) {
    const rows = await db
      .select({
        role: v2MessageTable.role,
        emptyAssistant:
          sql<number>`case when ${v2MessageTable.role} = 'assistant' and trim(${v2MessageTable.content}, ${sql.raw(JS_TRIM_CODEPOINTS)}) = '' then 1 else 0 end`.mapWith(
            Number,
          ),
      })
      .from(v2MessageTable)
      .where(
        and(
          eq(v2MessageTable.conversationId, conversationId),
          eq(v2MessageTable.active, 1),
          eq(v2MessageTable.turn, candidate),
        ),
      )
      .limit(2);
    if (rows.length > 0) {
      const assistants = rows.filter((row) => row.role === "assistant");
      const isDead =
        rows.some((row) => row.role === "user") &&
        assistants.length > 0 &&
        assistants.every((row) => row.emptyAssistant === 1);
      if (!isDead) return candidate;
    }
    candidate -= 1;
  }
  return 0;
};

const lastLiveTurnForLedgerOf = async (
  db: V2Db,
  opts: D1TurnStoreOptions,
  conversationId: string,
  turnState: ConversationTurnState | null,
  split: { lastLiveTurn: number },
): Promise<number> => {
  if (!turnState || opts.historyMessageLimit !== 0) return split.lastLiveTurn;
  return readLastLiveTurnForEmptyWindow(db, conversationId, turnState);
};

const resultTurnOf = (opts: D1TurnStoreOptions, nextTurn: number): number =>
  opts.beforeTurn ?? nextTurn;

export const createD1TurnStore = (db: V2Db, opts: D1TurnStoreOptions): TurnStore => ({
  load: async (conversationId) => {
    // 窓つきの読込は、本文を返す行と次の番号の判定を分ける。全履歴の集計は読まず、
    // 番号は末尾の active 行だけ、本文は窓に入る行だけを読む。
    const turnState = await readWindowTurnState(db, opts, conversationId);
    if (turnState && !turnState.exists) return emptyTurnLoad();
    if (!turnState) await assertConversationOwner(db, opts, conversationId);
    const [conversationRows, fetchedMessageRows, ledgerRows] = await db.batch([
      db
        .select({ id: v2ConversationTable.id })
        .from(v2ConversationTable)
        .where(eq(v2ConversationTable.id, conversationId)),
      selectMessagesForLoad(db, opts, conversationId, turnState),
      selectRecentLedgerRows(db, opts, conversationId),
    ]);
    const messageRows = orderMessagesForHistory(fetchedMessageRows, turnState);
    if (conversationRows.length === 0) return emptyTurnLoad();
    const split = splitDeadTurns(messageRows);
    // 窓では死んだターンを SQL 側で外すので、読んだ行の末尾が lastLiveTurn。
    // 次の番号だけは窓の外にある末尾の失敗ターンも見る必要があるため専用の状態を使う。
    const nextTurn = nextTurnOf(turnState, split);
    const history = split.live.map((row): HistoryMessage => ({
      role: row.role,
      content: row.content,
      turn: row.turn,
    }));
    const lastLiveTurnForLedger = await lastLiveTurnForLedgerOf(
      db,
      opts,
      conversationId,
      turnState,
      split,
    );
    const ledgerRowsResolved = await resolveLedgerRows(
      db,
      conversationId,
      ledgerRows,
      lastLiveTurnForLedger,
    );
    const ledger = pickLedger(ledgerRowsResolved, conversationId);
    // beforeTurn は呼び出し側（ChatRoom の job）が演じる番号を決めた後の読込。窓の中の末尾が
    // 失敗ターンでも番号を下げると、job と別の turn へ保存してしまう。
    return {
      history,
      ledger,
      turn: resultTurnOf(opts, nextTurn),
    };
  },

  saveTurn: async (input) => {
    await assertConversationOwner(db, opts, input.conversationId);
    const now = Date.now();
    const chunks = input.events.filter(isChunkEvent).sort((a, b) => a.seq - b.seq);
    const sendTimes = chunkSendTimes(
      chunks.map((chunk) => chunk.text),
      now,
    );
    const dropped = input.events.filter(isDroppedEvent);
    const generations = input.events.filter(isGenerationEvent);
    const assistantText = assistantTextOf(chunks);
    const userMessageId = crypto.randomUUID();
    const assistantMessageId = crypto.randomUUID();
    const sameTurn = and(
      eq(v2MessageTable.conversationId, input.conversationId),
      eq(v2MessageTable.turn, input.turn),
    );
    const threadId = input.threadId ?? input.conversationId;
    // 生成が複数回あっても assistant 行が指すのは最後の 1 件（本文を作った生成）。
    const lastGeneration = generations.at(-1);

    // RIT-202: 再送・戻り後の新規送信では、眠らせた枝（active=0）とその記憶出処を
    // 残したまま、表示中の行（active=1）だけを置き換える。新しい行は既存系列の
    // 続き番号にするので、戻る/進むで前の世界へ帰れる。
    const sameTurnActive = and(sameTurn, eq(v2MessageTable.active, 1));
    const [userBranchMax, assistantBranchMax] = await sameTurnBranchMaxes(db, sameTurn);
    const checkedInput = {
      ...input,
      foreshadowUnlocks: await validForeshadowUnlocks(db, input),
    };

    // RIT-202 再生成: assistant 行だけ新しい枝として保存。user 行・memory 出処・
    // 同ターンの削除系は触らん。台帳だけ最新生成へ入れ直す。
    if (opts.branch) {
      return saveAssistantBranchTurn({
        db,
        input: checkedInput,
        assistantMessageId,
        assistantText,
        chunks,
        dropped,
        generations,
        sendTimes,
        lastGeneration,
        now,
        nextBranchNo: assistantBranchMax + 1,
      });
    }

    return saveTurnMainLine({
      db,
      opts,
      input: checkedInput,
      now,
      chunks,
      sendTimes,
      dropped,
      generations,
      assistantText,
      userMessageId,
      assistantMessageId,
      sameTurnActive,
      threadId,
      lastGeneration,
      userBranchMax,
      assistantBranchMax,
    });
  },
});

export type TruncateResult =
  | { truncated: true; messageId: string; removedMemories: { id: string; content: string }[] }
  | { truncated: false; removedMemories: { id: string; content: string }[] };

// 「止める」で保存済みの返事を画面に出た塊まで切り詰める（RIT-65）。
// keepThroughSeq より後の塊を消し、message の本文・action/dialogue/inner を残った塊から組み直す。
// 1 塊も出ていなければ最初の 1 塊だけ残す。出どころがそのターンの記憶とそのベクトル、
// そのターンの v2_ledger を消し、記憶 job を pending に戻す（配送は wake で回り直す）。
// generation 行と raw 出力は、残った本文がどう作られたかの記録なので消さん。
export const truncateAssistantReply = async (
  db: V2Db,
  opts: D1TurnStoreOptions,
  input: { conversationId: string; turn: number; keepThroughSeq: number | null },
): Promise<TruncateResult> => {
  await assertConversationOwner(db, opts, input.conversationId);
  const [assistant] = await db
    .select({ id: v2MessageTable.id })
    .from(v2MessageTable)
    .where(
      and(
        eq(v2MessageTable.conversationId, input.conversationId),
        eq(v2MessageTable.turn, input.turn),
        eq(v2MessageTable.role, "assistant"),
        eq(v2MessageTable.active, 1),
      ),
    );
  if (!assistant) return { truncated: false, removedMemories: [] };
  const chunks = await db
    .select({ id: v2ChunkTable.id, seq: v2ChunkTable.seq, text: v2ChunkTable.text })
    .from(v2ChunkTable)
    .where(and(eq(v2ChunkTable.messageId, assistant.id), eq(v2ChunkTable.dropped, 0)))
    .orderBy(asc(v2ChunkTable.seq));
  if (chunks.length === 0) return { truncated: false, removedMemories: [] };
  // 1 塊も画面に出ていない時（keepThroughSeq が null か最初の seq 未満）は、先頭の塊を残す。
  const boundary = Math.max(input.keepThroughSeq ?? chunks[0].seq, chunks[0].seq);
  const kept = chunks.filter((chunk) => chunk.seq <= boundary);
  const cut = chunks.filter((chunk) => chunk.seq > boundary);
  if (cut.length === 0) return { truncated: false, removedMemories: [] };

  const newContent = kept.map((chunk) => chunk.text).join("\n\n");
  // 発言と返事の両方を出どころにする記憶を拾う（job は発言を出どころにするが、
  // 抽出器は返事側も出どころにしうる）。
  const sourceMessages = await db
    .select({ id: v2MessageTable.id })
    .from(v2MessageTable)
    .where(
      and(
        eq(v2MessageTable.conversationId, input.conversationId),
        eq(v2MessageTable.turn, input.turn),
        eq(v2MessageTable.active, 1),
      ),
    );
  const sourceIds = sourceMessages.map((message) => message.id);
  const memorySources =
    sourceIds.length === 0
      ? []
      : await db
          .select({ memoryId: v2MemorySourceTable.memoryId })
          .from(v2MemorySourceTable)
          .where(inArray(v2MemorySourceTable.sourceMessageId, sourceIds));
  const memoryIds = [...new Set(memorySources.map((source) => source.memoryId))];
  const removedMemories =
    memoryIds.length === 0
      ? []
      : await db
          .select({ id: v2MemoryTable.id, content: v2MemoryTable.content })
          .from(v2MemoryTable)
          .where(inArray(v2MemoryTable.id, memoryIds));

  const now = Date.now();
  await db.batch([
    db
      .delete(v2ChunkTable)
      .where(
        and(
          eq(v2ChunkTable.messageId, assistant.id),
          gt(v2ChunkTable.seq, boundary),
          eq(v2ChunkTable.dropped, 0),
        ),
      ),
    // source は FK cascade 宣言があるが、D1 の foreign_keys 既定では効かない可能性があるため明示削除する。
    ...(memoryIds.length > 0
      ? [
          db.delete(v2MemorySourceTable).where(inArray(v2MemorySourceTable.memoryId, memoryIds)),
          db.delete(v2MemoryTable).where(inArray(v2MemoryTable.id, memoryIds)),
        ]
      : []),
    db
      .update(v2MessageTable)
      .set({
        content: newContent,
        action: extractTag(newContent, "action"),
        dialogue: extractTag(newContent, "dialogue"),
        inner: extractTag(newContent, "inner"),
      })
      .where(eq(v2MessageTable.id, assistant.id)),
    db
      .delete(v2LedgerTable)
      .where(
        and(
          eq(v2LedgerTable.conversationId, input.conversationId),
          eq(v2LedgerTable.turn, input.turn),
        ),
      ),
    // そのターンの記憶 job は配送の仕切り直し。止めた後に古い記憶が載らんよう pending に戻す。
    db
      .update(v2MemoryJobTable)
      .set({ state: "pending", publishAttempts: 0, errorCode: null, updatedAt: now })
      .where(
        and(
          eq(v2MemoryJobTable.conversationId, input.conversationId),
          eq(v2MemoryJobTable.sourceTurn, input.turn),
        ),
      ),
  ]);
  return { truncated: true, messageId: assistant.id, removedMemories };
};
