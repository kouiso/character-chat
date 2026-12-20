// createD1TurnStore をローカル D1（Miniflare、root の pnpm db:migrate:local と同じ store）で回す。
// v2_conversation.character_id は character(id) への FK（PRAGMA foreign_keys=1）なので、
// seed 済みの character を 1 件借りる。作った行は afterAll で消す。
import { and, asc, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { characterTable } from "../../../src/schema/character";

import { createDb } from "./client";

import { truncateFromTurn } from "./branch-store";
import { CHUNK_MS_PER_CHAR } from "./chunk-schedule";
import { removeMemories } from "./memory-crud-store";
import { loadLastTurnUsedMemoryIds } from "./memory-use-store";
import { openLocalD1, type LocalD1 } from "./test/local-d1";
import {
  ConversationAccessError,
  createD1TurnStore,
  DISPLAY_HISTORY_PAGE_TURNS,
  ensureConversationVersion,
  loadLatestLedger,
  readD1StoredTurn,
  readConversationTurnState,
  readPreviousConversationMessages,
  readPreviousConversationTail,
  readDisplayHistory,
  readDisplayHistoryPage,
  truncateAssistantReply,
  updateGenerationProvider,
  updateLatestLedger,
  updateLatestLedgerPhase,
  type TurnEvent,
  type TurnStore,
} from "./turn-store";
import {
  v2ChunkTable,
  v2ConversationTable,
  v2ForeshadowTable,
  v2ForeshadowUnlockTable,
  v2GenerationMemoryTable,
  v2GenerationTable,
  v2LedgerTable,
  v2MemoryJobTable,
  v2MemorySourceTable,
  v2MemoryTable,
  v2MessageTable,
  v2StoryTable,
} from "./v2-schema";

import type { JudgeResult } from "@v2/judge";
import type { SceneLedger } from "@v2/prompt";

const OK_JUDGE: JudgeResult = {
  ok: true,
  reasons: [],
  warnings: [],
  checks: {
    ngram: { ok: true, ratio: 0, matchedPhrases: [], exactRepeat: false },
    nearDuplicate: { ok: true, matches: [] },
    voice: { ok: true, endingsMismatch: false },
    format: { ok: true },
    empty: { ok: true },
  },
};

const ledgerAt = (turn: number): SceneLedger => ({
  phase: "conversation",
  location: null,
  time: null,
  present: [],
  clothing: {},
  position: null,
  lastEvents: [`turn ${turn}`],
  items: {},
});

const generationEvent = (
  turn: number,
  overrides: Partial<Extract<TurnEvent, { type: "generation" }>> = {},
): Extract<TurnEvent, { type: "generation" }> => ({
  type: "generation",
  generationId: crypto.randomUUID(),
  model: "fake-list",
  promptVersion: "v0001",
  systemPrompt: "system",
  request: [{ role: "user", content: `user ${turn}` }],
  rawOutput: `raw ${turn}`,
  usage: { inputTokens: 1, outputTokens: 2, totalTokens: 3 },
  latencyMs: 5,
  status: "ok",
  attempts: [{ model: "fake-list", outcome: "ok" }],
  timeoutMs: 120_000,
  ...overrides,
});

const chunkEvents = (turn: number): TurnEvent[] => [
  generationEvent(turn),
  // seq を逆順で渡して、保存側が seq 順に並べ直すことも同時に見る。
  {
    type: "chunk",
    seq: 1,
    text: `<dialogue>台詞 ${turn}</dialogue>`,
    judge: OK_JUDGE,
    attempt: 1,
    preExtend: true,
  },
  {
    type: "chunk",
    seq: 0,
    text: `<action>動作 ${turn}</action>`,
    judge: OK_JUDGE,
    attempt: 2,
    preExtend: true,
  },
];

describe("createD1TurnStore", () => {
  let local: LocalD1;
  let characterId: string;
  let store: TurnStore;
  const storeOpts = (): { userId: string; characterId: string; promptVersion: string } => ({
    userId: "vitest",
    characterId,
    promptVersion: "v0001",
  });
  const createdConversationIds: string[] = [];

  const newConversationId = (): string => {
    const id = `test-${crypto.randomUUID()}`;
    createdConversationIds.push(id);
    return id;
  };

  beforeAll(async () => {
    local = await openLocalD1();
    const [character] = await local.db
      .select({ id: characterTable.id })
      .from(characterTable)
      .orderBy(asc(characterTable.displayOrder), asc(characterTable.createdAt))
      .limit(1);
    if (!character) {
      throw new Error("ローカル D1 に character が無い（pnpm db:migrate:local && pnpm db:seed）");
    }
    characterId = character.id;
    store = createD1TurnStore(local.db, {
      userId: "vitest",
      characterId,
      promptVersion: "v0001",
    });
  });

  afterAll(async () => {
    if (createdConversationIds.length > 0) {
      const messageIds = local.db
        .select({ id: v2MessageTable.id })
        .from(v2MessageTable)
        .where(inArray(v2MessageTable.conversationId, createdConversationIds));
      await local.db.batch([
        local.db
          .delete(v2MemorySourceTable)
          .where(
            inArray(
              v2MemorySourceTable.memoryId,
              local.db
                .select({ id: v2MemoryTable.id })
                .from(v2MemoryTable)
                .where(inArray(v2MemoryTable.conversationId, createdConversationIds)),
            ),
          ),
        local.db
          .delete(v2MemoryJobTable)
          .where(inArray(v2MemoryJobTable.conversationId, createdConversationIds)),
        local.db
          .delete(v2MemoryTable)
          .where(inArray(v2MemoryTable.conversationId, createdConversationIds)),
        local.db.delete(v2ChunkTable).where(inArray(v2ChunkTable.messageId, messageIds)),
        local.db
          .delete(v2MessageTable)
          .where(inArray(v2MessageTable.conversationId, createdConversationIds)),
        local.db
          .delete(v2LedgerTable)
          .where(inArray(v2LedgerTable.conversationId, createdConversationIds)),
        local.db
          .delete(v2GenerationTable)
          .where(inArray(v2GenerationTable.conversationId, createdConversationIds)),
        local.db
          .delete(v2ConversationTable)
          .where(inArray(v2ConversationTable.id, createdConversationIds)),
      ]);
    }
    await local.dispose();
  });

  it("即時 lookup で引けんかった provider は後から generation 行へ追記できる（RIT-100）", async () => {
    const conversationId = newConversationId();
    const generationId = crypto.randomUUID();
    await store.saveTurn({
      conversationId,
      turn: 1,
      userText: "user 1",
      events: [
        {
          type: "generation",
          generationId,
          model: "fake-list",
          provider: "unknown",
          upstreamId: "gen-x",
          promptVersion: "v0001",
          systemPrompt: "system",
          request: [{ role: "user", content: "user 1" }],
          rawOutput: "raw 1",
          usage: { inputTokens: 1, outputTokens: 2, totalTokens: 3 },
          latencyMs: 5,
          status: "ok",
        },
        ...chunkEvents(1).slice(1),
      ],
      ledger: ledgerAt(1),
    });

    await updateGenerationProvider(local.db, generationId, "DeepInfra");

    const row = await local.db
      .select({ provider: v2GenerationTable.provider, upstreamId: v2GenerationTable.upstreamId })
      .from(v2GenerationTable)
      .where(eq(v2GenerationTable.id, generationId));
    expect(row[0]).toEqual({ provider: "DeepInfra", upstreamId: "gen-x" });
  });

  it("2 ターン保存すると history 4 件が turn→user→assistant の順で戻り、次の turn は 3", async () => {
    const conversationId = newConversationId();
    await store.saveTurn({
      conversationId,
      turn: 1,
      userText: "user 1",
      events: chunkEvents(1),
      ledger: ledgerAt(1),
    });
    await store.saveTurn({
      conversationId,
      turn: 2,
      userText: "user 2",
      events: chunkEvents(2),
      ledger: ledgerAt(2),
    });

    const loaded = await store.load(conversationId);
    // turn は窓の境目（oldestIncludedTurn）をターン番号で返すための内部情報（RIT-71）。
    expect(loaded.history).toEqual([
      { role: "user", content: "user 1", turn: 1 },
      {
        role: "assistant",
        content: "<action>動作 1</action>\n\n<dialogue>台詞 1</dialogue>",
        turn: 1,
      },
      { role: "user", content: "user 2", turn: 2 },
      {
        role: "assistant",
        content: "<action>動作 2</action>\n\n<dialogue>台詞 2</dialogue>",
        turn: 2,
      },
    ]);
    expect(loaded.ledger).toEqual(ledgerAt(2));
    // graph.ts の intake は load().turn をそのまま次の saveTurn の turn に使うので「次のターン番号」。
    expect(loaded.turn).toBe(3);

    const [conversation] = await local.db
      .select()
      .from(v2ConversationTable)
      .where(eq(v2ConversationTable.id, conversationId));
    expect(conversation).toMatchObject({
      userId: "vitest",
      characterId,
      threadId: conversationId,
      promptVersion: "v0001",
    });
    expect(conversation?.updatedAt).toBeGreaterThanOrEqual(conversation?.createdAt ?? Infinity);

    const assistantRows = await local.db
      .select()
      .from(v2MessageTable)
      .where(
        and(
          eq(v2MessageTable.conversationId, conversationId),
          eq(v2MessageTable.role, "assistant"),
        ),
      )
      .orderBy(asc(v2MessageTable.turn));
    expect(assistantRows.map((row) => [row.action, row.dialogue, row.inner])).toEqual([
      ["動作 1", "台詞 1", null],
      ["動作 2", "台詞 2", null],
    ]);

    const chunkRows = await local.db
      .select({
        seq: v2ChunkTable.seq,
        attempt: v2ChunkTable.attempt,
        judgeJson: v2ChunkTable.judgeJson,
      })
      .from(v2ChunkTable)
      .where(eq(v2ChunkTable.messageId, assistantRows[0].id))
      .orderBy(asc(v2ChunkTable.seq));
    expect(chunkRows).toEqual([
      { seq: 0, attempt: 2, judgeJson: JSON.stringify(OK_JUDGE) },
      { seq: 1, attempt: 1, judgeJson: JSON.stringify(OK_JUDGE) },
    ]);

    const generationRows = await local.db
      .select()
      .from(v2GenerationTable)
      .where(eq(v2GenerationTable.conversationId, conversationId))
      .orderBy(asc(v2GenerationTable.turn));
    expect(generationRows).toHaveLength(2);
    expect(generationRows.map((row) => row.id)).toEqual(
      assistantRows.map((row) => row.generationId),
    );
    expect(generationRows[0]).toMatchObject({
      model: "fake-list",
      promptVersion: "v0001",
      systemPrompt: "system",
      requestJson: JSON.stringify([{ role: "user", content: "user 1" }]),
      rawOutput: "raw 1",
      usageJson: JSON.stringify({ inputTokens: 1, outputTokens: 2, totalTokens: 3 }),
      latencyMs: 5,
      status: "ok",
      error: null,
      attemptsJson: JSON.stringify([{ model: "fake-list", outcome: "ok" }]),
      timeoutMs: 120_000,
    });
  });

  it("塊ごとの送る予定時刻が seq 順に一度で保存される（RIT-67）", async () => {
    const conversationId = newConversationId();
    await store.saveTurn({
      conversationId,
      turn: 1,
      userText: "user 1",
      events: chunkEvents(1),
      ledger: ledgerAt(1),
    });

    const [assistant] = await local.db
      .select({ id: v2MessageTable.id })
      .from(v2MessageTable)
      .where(
        and(
          eq(v2MessageTable.conversationId, conversationId),
          eq(v2MessageTable.role, "assistant"),
        ),
      );
    const chunkRows = await local.db
      .select({
        seq: v2ChunkTable.seq,
        sendAt: v2ChunkTable.sendAt,
        createdAt: v2ChunkTable.createdAt,
      })
      .from(v2ChunkTable)
      .where(eq(v2ChunkTable.messageId, assistant.id))
      .orderBy(asc(v2ChunkTable.seq));

    // 先頭の塊は保存時刻そのもの、2個目は先頭の見える字数に比例した間。
    // タグは画面に出んので字数に入らん（<action>動作 1</action> の見える字数は 4）。
    expect(chunkRows).toHaveLength(2);
    expect(chunkRows[0].sendAt).toBe(chunkRows[0].createdAt);
    expect(chunkRows[1].sendAt).toBe(chunkRows[0].createdAt + 4 * CHUNK_MS_PER_CHAR);
  });

  it("D-1: send_at は保存時刻＋間の合計で返り値 chunkSendAt と一致、落ちた塊は NULL（RIT-67）", async () => {
    const conversationId = newConversationId();
    const chunkOf = (seq: number, text: string): TurnEvent => ({
      type: "chunk",
      seq,
      text,
      judge: OK_JUDGE,
      attempt: 1,
      preExtend: true,
    });
    const saved = await store.saveTurn({
      conversationId,
      turn: 1,
      userText: "user 1",
      events: [
        // seq をばらして渡し、保存側が seq 順に並べ直すことも見る。
        chunkOf(2, "<dialogue>こっち向いて、ほら。</dialogue>"),
        chunkOf(0, "<action>小さく笑う。</action>"),
        chunkOf(1, "<dialogue>ねえねえ</dialogue>"),
        {
          type: "dropped",
          seq: 3,
          reasons: ["repetition"],
          attempt: 2,
          text: "<action>小さく笑う。</action>",
          judge: { ...OK_JUDGE, ok: false, reasons: ["repetition"] },
        },
      ],
      ledger: ledgerAt(1),
    });

    const [assistant] = await local.db
      .select({ id: v2MessageTable.id })
      .from(v2MessageTable)
      .where(
        and(
          eq(v2MessageTable.conversationId, conversationId),
          eq(v2MessageTable.role, "assistant"),
        ),
      );
    const chunkRows = await local.db
      .select({
        seq: v2ChunkTable.seq,
        sendAt: v2ChunkTable.sendAt,
        dropped: v2ChunkTable.dropped,
        createdAt: v2ChunkTable.createdAt,
      })
      .from(v2ChunkTable)
      .where(eq(v2ChunkTable.messageId, assistant.id))
      .orderBy(asc(v2ChunkTable.seq));

    // 見える字数 6・4・10 → 間は 0・120・80 → send_at は t・t+120・t+200（t=保存時刻）。
    const savedAt = chunkRows[0].createdAt;
    expect(chunkRows.map((row) => row.sendAt)).toEqual([
      savedAt,
      savedAt + 120,
      savedAt + 200,
      null,
    ]);
    // 返り値は配った塊の予定時刻だけ（落ちた seq 3 の分は含まん）。
    expect(saved.chunkSendAt).toEqual([savedAt, savedAt + 120, savedAt + 200]);
    expect(chunkRows.find((row) => row.dropped === 1)).toMatchObject({
      seq: 3,
      sendAt: null,
    });
  });

  it("判定で落ちた塊は本文に入らず、理由つきで dropped=1 の行が残る（RIT-70）", async () => {
    const conversationId = newConversationId();
    const droppedJudge: JudgeResult = {
      ...OK_JUDGE,
      ok: false,
      reasons: ["repetition"],
      checks: {
        ...OK_JUDGE.checks,
        ngram: { ok: false, ratio: 0.9, matchedPhrases: ["同じ文"], exactRepeat: true },
      },
    };
    await store.saveTurn({
      conversationId,
      turn: 1,
      userText: "user 1",
      events: [
        ...chunkEvents(1),
        {
          type: "dropped",
          seq: 2,
          reasons: ["repetition"],
          attempt: 3,
          text: "<action>同じ文</action>",
          judge: droppedJudge,
        },
      ],
      ledger: ledgerAt(1),
    });

    const [assistant] = await local.db
      .select({ id: v2MessageTable.id, content: v2MessageTable.content })
      .from(v2MessageTable)
      .where(
        and(
          eq(v2MessageTable.conversationId, conversationId),
          eq(v2MessageTable.role, "assistant"),
        ),
      );
    // 落ちた塊は配る本文に混ざらん。
    expect(assistant.content).not.toContain("同じ文");

    const chunkRows = await local.db
      .select({
        seq: v2ChunkTable.seq,
        text: v2ChunkTable.text,
        judgeJson: v2ChunkTable.judgeJson,
        attempt: v2ChunkTable.attempt,
        sendAt: v2ChunkTable.sendAt,
        dropped: v2ChunkTable.dropped,
      })
      .from(v2ChunkTable)
      .where(eq(v2ChunkTable.messageId, assistant.id))
      .orderBy(asc(v2ChunkTable.seq));

    expect(chunkRows).toHaveLength(3);
    expect(chunkRows.filter((row) => row.dropped === 0)).toHaveLength(2);
    const [droppedRow] = chunkRows.filter((row) => row.dropped === 1);
    expect(droppedRow).toMatchObject({
      seq: 2,
      text: "<action>同じ文</action>",
      attempt: 3,
      sendAt: null,
    });
    expect(JSON.parse(droppedRow.judgeJson)).toMatchObject({
      ok: false,
      reasons: ["repetition"],
    });
  });

  it("format・empty で落ちた塊も理由つきの dropped=1 行として残る（RIT-70）", async () => {
    const conversationId = newConversationId();
    const judgeOf = (reasons: string[], check: Partial<JudgeResult["checks"]>): JudgeResult => ({
      ...OK_JUDGE,
      ok: false,
      reasons: reasons as JudgeResult["reasons"],
      checks: { ...OK_JUDGE.checks, ...check },
    });
    await store.saveTurn({
      conversationId,
      turn: 1,
      userText: "user 1",
      events: [
        ...chunkEvents(1),
        {
          type: "dropped",
          seq: 2,
          reasons: ["format"],
          attempt: 2,
          text: "<dialogue>閉じられてへん段落",
          judge: judgeOf(["format"], {
            format: { ok: false, reason: "閉じられてへんタグが残っとる: dialogue" },
          }),
        },
        {
          type: "dropped",
          seq: 3,
          reasons: ["empty"],
          attempt: 2,
          text: "",
          judge: judgeOf(["empty"], { empty: { ok: false } }),
        },
      ],
      ledger: ledgerAt(1),
    });

    const [assistant] = await local.db
      .select({ id: v2MessageTable.id, content: v2MessageTable.content })
      .from(v2MessageTable)
      .where(
        and(
          eq(v2MessageTable.conversationId, conversationId),
          eq(v2MessageTable.role, "assistant"),
        ),
      );
    // 落ちた塊は配る本文に混ざらん。
    expect(assistant.content).not.toContain("閉じられてへん段落");

    const chunkRows = await local.db
      .select({
        seq: v2ChunkTable.seq,
        judgeJson: v2ChunkTable.judgeJson,
        dropped: v2ChunkTable.dropped,
      })
      .from(v2ChunkTable)
      .where(eq(v2ChunkTable.messageId, assistant.id))
      .orderBy(asc(v2ChunkTable.seq));

    const droppedRows = chunkRows.filter((row) => row.dropped === 1);
    expect(droppedRows).toHaveLength(2);
    expect(droppedRows.map((row) => row.seq)).toEqual([2, 3]);
    expect(JSON.parse(droppedRows[0].judgeJson)).toMatchObject({
      ok: false,
      reasons: ["format"],
    });
    expect(JSON.parse(droppedRows[1].judgeJson)).toMatchObject({
      ok: false,
      reasons: ["empty"],
    });
  });

  it("最新の台帳が壊れとっても一個前の台帳へ遡って会話は止まらん（RIT-118）", async () => {
    const conversationId = newConversationId();
    await store.saveTurn({
      conversationId,
      turn: 1,
      userText: "user 1",
      events: chunkEvents(1),
      ledger: ledgerAt(1),
    });
    await store.saveTurn({
      conversationId,
      turn: 2,
      userText: "user 2",
      events: chunkEvents(2),
      ledger: ledgerAt(2),
    });
    await local.db
      .update(v2LedgerTable)
      .set({ ledgerJson: "{not json" })
      .where(and(eq(v2LedgerTable.conversationId, conversationId), eq(v2LedgerTable.turn, 2)));

    const loaded = await store.load(conversationId);
    expect(loaded.ledger).toEqual(ledgerAt(1));
    expect(loaded.turn).toBe(3);
  });

  it("台帳が全滅しても初期台帳で会話を止めん", async () => {
    const conversationId = newConversationId();
    await store.saveTurn({
      conversationId,
      turn: 1,
      userText: "user 1",
      events: chunkEvents(1),
      ledger: ledgerAt(1),
    });
    await local.db
      .update(v2LedgerTable)
      .set({ ledgerJson: "garbage" })
      .where(eq(v2LedgerTable.conversationId, conversationId));

    const loaded = await store.load(conversationId);
    expect(loaded.ledger.lastEvents).toEqual([]);
    expect(loaded.turn).toBe(2);
  });

  it("手で直した台帳が次の load に載る（RIT-118）", async () => {
    const conversationId = newConversationId();
    await store.saveTurn({
      conversationId,
      turn: 1,
      userText: "user 1",
      events: chunkEvents(1),
      ledger: ledgerAt(1),
    });
    await store.saveTurn({
      conversationId,
      turn: 2,
      userText: "user 2",
      events: chunkEvents(2),
      ledger: ledgerAt(2),
    });

    const fixed = { ...ledgerAt(2), location: "台所", position: "立ったまま" };
    const updated = await updateLatestLedger(local.db, storeOpts(), conversationId, fixed);
    expect(updated).toBe(2);

    const loaded = await store.load(conversationId);
    expect(loaded.ledger).toEqual(fixed);
    expect(loaded.turn).toBe(3);
  });

  it("phase だけの更新は他の項目を残したまま最新行へ効く（RIT-202 板 Mood）", async () => {
    const conversationId = newConversationId();
    await store.saveTurn({
      conversationId,
      turn: 1,
      userText: "user 1",
      events: chunkEvents(1),
      ledger: ledgerAt(1),
    });
    await store.saveTurn({
      conversationId,
      turn: 2,
      userText: "user 2",
      events: chunkEvents(2),
      ledger: ledgerAt(2),
    });

    const updated = await updateLatestLedgerPhase(
      local.db,
      storeOpts(),
      conversationId,
      "intimate",
    );
    expect(updated).toBe(2);

    const loaded = await store.load(conversationId);
    // phase だけが新しく、場面・持ち物など残りは turn 2 の台帳のまま。
    expect(loaded.ledger).toEqual({ ...ledgerAt(2), phase: "intimate" });
    expect(loaded.turn).toBe(3);
  });

  it("会話の初回作成で storyId を保存し、結ばない会話は null のままにする", async () => {
    const storyId = `story-${Date.now()}`;
    await local.db.insert(v2StoryTable).values({
      id: storyId,
      userId: "vitest",
      characterId,
      title: "試験",
      worldview: "",
      createdAt: 1,
      updatedAt: 1,
    });
    const linked = newConversationId();
    await ensureConversationVersion(local.db, {
      conversationId: linked,
      userId: "vitest",
      characterId,
      promptVersion: "v0001",
      versionId: `ver-${linked}`,
      storyId,
    });
    const unlinked = newConversationId();
    await ensureConversationVersion(local.db, {
      conversationId: unlinked,
      userId: "vitest",
      characterId,
      promptVersion: "v0001",
      versionId: `ver-${unlinked}`,
    });
    const rows = await local.db
      .select({ id: v2ConversationTable.id, storyId: v2ConversationTable.storyId })
      .from(v2ConversationTable)
      .where(inArray(v2ConversationTable.id, [linked, unlinked]));
    expect(Object.fromEntries(rows.map((row) => [row.id, row.storyId]))).toEqual({
      [linked]: storyId,
      [unlinked]: null,
    });
  });

  it("開き口の場面と関係を会話へ残し、無ければ NULL のままにする", async () => {
    const withOpening = newConversationId();
    await ensureConversationVersion(local.db, {
      conversationId: withOpening,
      userId: "vitest",
      characterId,
      promptVersion: "v0001",
      versionId: `ver-${withOpening}`,
      openingScene: "朝・駅前のベンチ",
      openingRelation: "初対面",
    });
    const plain = newConversationId();
    await ensureConversationVersion(local.db, {
      conversationId: plain,
      userId: "vitest",
      characterId,
      promptVersion: "v0001",
      versionId: `ver-${plain}`,
    });
    const rows = await local.db
      .select({
        id: v2ConversationTable.id,
        openingScene: v2ConversationTable.openingScene,
        openingRelation: v2ConversationTable.openingRelation,
      })
      .from(v2ConversationTable)
      .where(inArray(v2ConversationTable.id, [withOpening, plain]));
    expect(
      Object.fromEntries(rows.map((row) => [row.id, [row.openingScene, row.openingRelation]])),
    ).toEqual({
      [withOpening]: ["朝・駅前のベンチ", "初対面"],
      [plain]: [null, null],
    });
  });

  it("前の会話と最後の文を読む。自分より前に作られ文のある会話だけが対象", async () => {
    const base = Date.now();
    // ほかの試験の会話と混ざらんよう userId は固有に（読み口は user+character で絞る）
    const userId = `vitest-cont-${crypto.randomUUID()}`;
    const mk = async (id: string, createdAt: number) => {
      await ensureConversationVersion(local.db, {
        conversationId: id,
        userId,
        characterId,
        promptVersion: "v0001",
        versionId: `ver-${id}`,
      });
      await local.db
        .update(v2ConversationTable)
        .set({ createdAt })
        .where(eq(v2ConversationTable.id, id));
    };
    const putMessage = async (convId: string, turn: number, content: string) => {
      await local.db.insert(v2MessageTable).values({
        id: `msg-${convId}-${turn}`,
        conversationId: convId,
        turn,
        role: "assistant",
        content,
        branchNo: 0,
        active: 1,
        createdAt: base + turn,
      });
    };
    const prev = newConversationId();
    const empty = newConversationId();
    const current = newConversationId();
    await mk(prev, base - 2000);
    await mk(empty, base - 1000);
    await mk(current, base);
    await putMessage(prev, 1, "起きてる？鍵、開けとくね");
    await putMessage(prev, 2, "最後の文");

    expect(await readPreviousConversationTail(local.db, current)).toEqual({
      conversationId: prev,
      preview: "最後の文",
    });
    // 文の無い会話だけが前にある時は null（空の会話は対象外）
    expect(await readPreviousConversationTail(local.db, empty)).toEqual({
      conversationId: prev,
      preview: "最後の文",
    });
    // 前に何も無い一番古い会話は null
    expect(await readPreviousConversationTail(local.db, prev)).toBeNull();
  });

  it("前の会話の最近の文を古い順で読む。生成の文脈用（板 TalkFirst ゆうべのつづき）", async () => {
    const base = Date.now();
    const userId = `vitest-contmsgs-${crypto.randomUUID()}`;
    const mk = async (id: string, createdAt: number) => {
      await ensureConversationVersion(local.db, {
        conversationId: id,
        userId,
        characterId,
        promptVersion: "v0001",
        versionId: `ver-${id}`,
      });
      await local.db
        .update(v2ConversationTable)
        .set({ createdAt })
        .where(eq(v2ConversationTable.id, id));
    };
    const prev = newConversationId();
    const current = newConversationId();
    await mk(prev, base - 2000);
    await mk(current, base);
    for (const [turn, role, content] of [
      [1, "user", "おつかれ"],
      [1, "assistant", "ありがとう"],
      [2, "user", "もう寝る"],
      [2, "assistant", "おやすみ"],
    ] as const) {
      await local.db.insert(v2MessageTable).values({
        id: `msgm-${prev}-${turn}-${role}`,
        conversationId: prev,
        turn,
        role,
        content,
        branchNo: 0,
        active: 1,
        createdAt: base + turn * 10 + (role === "assistant" ? 1 : 0),
      });
    }

    expect(await readPreviousConversationMessages(local.db, current, 3)).toEqual([
      { role: "assistant", content: "ありがとう" },
      { role: "user", content: "もう寝る" },
      { role: "assistant", content: "おやすみ" },
    ]);
    // 前の会話が無い時は null
    expect(await readPreviousConversationMessages(local.db, prev, 3)).toBeNull();
  });

  it("saveTurn は有効な伏線の解放だけを本文と同じ batch で記録し、再送で重複させない", async () => {
    const storyId = `story-unlock-${crypto.randomUUID()}`;
    const otherStoryId = `story-unlock-other-${crypto.randomUUID()}`;
    const foreshadowId = crypto.randomUUID();
    const otherForeshadowId = crypto.randomUUID();
    const conversationId = newConversationId();
    await local.db.insert(v2StoryTable).values([
      {
        id: storyId,
        userId: "vitest",
        characterId,
        title: "試験",
        worldview: "",
        createdAt: 1,
        updatedAt: 1,
      },
      {
        id: otherStoryId,
        userId: "vitest",
        characterId,
        title: "別の試験",
        worldview: "",
        createdAt: 1,
        updatedAt: 1,
      },
    ]);
    await local.db.insert(v2ForeshadowTable).values([
      {
        id: foreshadowId,
        storyId,
        hint: "匂わせ",
        condition: "条件",
        reveal: "明かす内容",
        ord: 0,
        createdAt: 1,
        updatedAt: 1,
      },
      {
        id: otherForeshadowId,
        storyId: otherStoryId,
        hint: "別の匂わせ",
        condition: "別の条件",
        reveal: "別の内容",
        ord: 0,
        createdAt: 1,
        updatedAt: 1,
      },
    ]);
    await ensureConversationVersion(local.db, {
      conversationId,
      userId: "vitest",
      characterId,
      promptVersion: "v0001",
      versionId: `ver-${conversationId}`,
      storyId,
    });
    const events = chunkEvents(1);
    const input = {
      conversationId,
      turn: 1,
      userText: "user 1",
      events,
      ledger: ledgerAt(1),
      foreshadowUnlocks: [foreshadowId, otherForeshadowId, crypto.randomUUID()],
    };
    await store.saveTurn(input);
    // 同じターンの保存をやり直しても、表示行の置き換えで解放だけ増えない。
    await store.saveTurn(input);
    const rows = await local.db
      .select()
      .from(v2ForeshadowUnlockTable)
      .where(eq(v2ForeshadowUnlockTable.conversationId, conversationId));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      conversationId,
      foreshadowId,
      unlockedTurn: 1,
      unlockedBy: "model",
    });
  });

  it("会話作成時にストーリーが無ければ落とさず story_id を null にする", async () => {
    const conversationId = newConversationId();
    await ensureConversationVersion(local.db, {
      conversationId,
      userId: "vitest",
      characterId,
      promptVersion: "v0001",
      versionId: `ver-${conversationId}`,
      storyId: `missing-${crypto.randomUUID()}`,
    });
    const [row] = await local.db
      .select({ id: v2ConversationTable.id, storyId: v2ConversationTable.storyId })
      .from(v2ConversationTable)
      .where(eq(v2ConversationTable.id, conversationId));
    expect(row).toEqual({ id: conversationId, storyId: null });
  });

  it.each([
    ["他人のストーリー", { userId: "other-user", storyCharacterId: null }],
    ["別キャラのストーリー", { userId: "vitest", storyCharacterId: "other-character" }],
  ])("会話作成で%sなら story_id は null にする", async (_label, input) => {
    const storyId = `story-boundary-${crypto.randomUUID()}`;
    await local.db.insert(v2StoryTable).values({
      id: storyId,
      userId: input.userId,
      characterId: input.storyCharacterId ?? characterId,
      title: "境界試験",
      worldview: "",
      createdAt: 1,
      updatedAt: 1,
    });
    const conversationId = newConversationId();

    await ensureConversationVersion(local.db, {
      conversationId,
      userId: "vitest",
      characterId,
      promptVersion: "v0001",
      versionId: `ver-${conversationId}`,
      storyId,
    });

    const [row] = await local.db
      .select({ id: v2ConversationTable.id, storyId: v2ConversationTable.storyId })
      .from(v2ConversationTable)
      .where(eq(v2ConversationTable.id, conversationId));
    expect(row).toEqual({ id: conversationId, storyId: null });
  });

  it("結んだストーリーを消しても会話行が残り story_id は null へ戻る", async () => {
    const storyId = `story-delete-${crypto.randomUUID()}`;
    await local.db.insert(v2StoryTable).values({
      id: storyId,
      userId: "vitest",
      characterId,
      title: "削除試験",
      worldview: "",
      createdAt: 1,
      updatedAt: 1,
    });
    const conversationId = newConversationId();
    await ensureConversationVersion(local.db, {
      conversationId,
      userId: "vitest",
      characterId,
      promptVersion: "v0001",
      versionId: `ver-${conversationId}`,
      storyId,
    });

    await local.db.delete(v2StoryTable).where(eq(v2StoryTable.id, storyId));

    const [row] = await local.db
      .select({ id: v2ConversationTable.id, storyId: v2ConversationTable.storyId })
      .from(v2ConversationTable)
      .where(eq(v2ConversationTable.id, conversationId));
    expect(row).toEqual({ id: conversationId, storyId: null });
  });

  it("台帳行が無い会話の phase 更新は null", async () => {
    const conversationId = newConversationId();
    await ensureConversationVersion(local.db, {
      conversationId,
      userId: "vitest",
      characterId,
      promptVersion: "v0001",
      versionId: `ver-${conversationId}`,
    });
    const updated = await updateLatestLedgerPhase(
      local.db,
      storeOpts(),
      conversationId,
      "intimate",
    );
    expect(updated).toBeNull();
  });

  it("台帳行が無い会話の手直しは null（対話未開始）", async () => {
    const conversationId = newConversationId();
    await ensureConversationVersion(local.db, {
      conversationId,
      userId: "vitest",
      characterId,
      promptVersion: "v0001",
      versionId: `ver-${conversationId}`,
    });
    const updated = await updateLatestLedger(local.db, storeOpts(), conversationId, ledgerAt(1));
    expect(updated).toBeNull();
  });

  it("loadLatestLedger: 最新の有効台帳を返し、行が無ければ null（手直し画面用）", async () => {
    const conversationId = newConversationId();
    await store.saveTurn({
      conversationId,
      turn: 1,
      userText: "user 1",
      events: chunkEvents(1),
      ledger: ledgerAt(1),
    });
    expect(await loadLatestLedger(local.db, storeOpts(), conversationId)).toEqual(ledgerAt(1));

    const empty = newConversationId();
    await ensureConversationVersion(local.db, {
      conversationId: empty,
      userId: "vitest",
      characterId,
      promptVersion: "v0001",
      versionId: `ver-${empty}`,
    });
    expect(await loadLatestLedger(local.db, storeOpts(), empty)).toBeNull();
  });

  it("v0001 時代の items の無い台帳行も読める（後方互換）", async () => {
    const conversationId = newConversationId();
    await store.saveTurn({
      conversationId,
      turn: 1,
      userText: "user 1",
      events: chunkEvents(1),
      ledger: ledgerAt(1),
    });
    // v0001 形式（items 無し）で上書き保存しても、読み側は items を空として返す。
    const legacy = ledgerAt(1) as Partial<SceneLedger>;
    delete legacy.items;
    await local.db
      .update(v2LedgerTable)
      .set({ ledgerJson: JSON.stringify(legacy) })
      .where(eq(v2LedgerTable.conversationId, conversationId));

    const loaded = await loadLatestLedger(local.db, storeOpts(), conversationId);
    expect(loaded).toEqual({ ...ledgerAt(1), items: {} });
  });

  it("saveTurn は既存会話の pinned character version を上書きしない", async () => {
    const conversationId = newConversationId();
    await ensureConversationVersion(local.db, {
      conversationId,
      userId: "vitest",
      characterId,
      promptVersion: "v0001",
      versionId: "pinned-version",
    });
    await store.saveTurn({
      conversationId,
      turn: 1,
      userText: "会話を続ける。",
      events: chunkEvents(1),
      ledger: ledgerAt(1),
    });
    const [conversation] = await local.db
      .select({ characterVersionId: v2ConversationTable.characterVersionId })
      .from(v2ConversationTable)
      .where(eq(v2ConversationTable.id, conversationId));
    expect(conversation.characterVersionId).toBe("pinned-version");
  });

  it("未知の conversationId は空履歴・初期 ledger・turn 1", async () => {
    const loaded = await store.load(`unknown-${crypto.randomUUID()}`);
    expect(loaded).toEqual({
      history: [],
      ledger: {
        phase: "conversation",
        location: null,
        time: null,
        present: [],
        clothing: {},
        position: null,
        lastEvents: [],
        items: {},
      },
      turn: 1,
    });
  });

  it("同じ turn を二度保存すると unique index に当たらず置き換わる", async () => {
    const conversationId = newConversationId();
    await store.saveTurn({
      conversationId,
      turn: 1,
      userText: "first",
      events: chunkEvents(1),
      ledger: ledgerAt(1),
    });
    const [before] = await local.db
      .select({ createdAt: v2ConversationTable.createdAt })
      .from(v2ConversationTable)
      .where(eq(v2ConversationTable.id, conversationId));

    await store.saveTurn({
      conversationId,
      turn: 1,
      userText: "second",
      events: [
        chunkEvents(1)[0],
        { type: "chunk", seq: 0, text: "平文だけ", judge: OK_JUDGE, attempt: 1, preExtend: true },
      ],
      ledger: { ...ledgerAt(1), location: "部屋" },
    });

    const loaded = await store.load(conversationId);
    expect(loaded.history).toEqual([
      { role: "user", content: "second", turn: 1 },
      { role: "assistant", content: "平文だけ", turn: 1 },
    ]);
    expect(loaded.ledger.location).toBe("部屋");
    expect(loaded.turn).toBe(2);

    const messages = await local.db
      .select()
      .from(v2MessageTable)
      .where(eq(v2MessageTable.conversationId, conversationId));
    expect(messages).toHaveLength(2);
    const assistant = messages.find((row) => row.role === "assistant");
    // タグ構造が無い本文は action/dialogue/inner を null にする。
    expect([assistant?.action, assistant?.dialogue, assistant?.inner]).toEqual([null, null, null]);
    const chunkRows = await local.db
      .select({ text: v2ChunkTable.text })
      .from(v2ChunkTable)
      .where(
        inArray(
          v2ChunkTable.messageId,
          messages.map((row) => row.id),
        ),
      );
    expect(chunkRows).toEqual([{ text: "平文だけ" }]);
    const ledgerRows = await local.db
      .select({ turn: v2LedgerTable.turn })
      .from(v2LedgerTable)
      .where(eq(v2LedgerTable.conversationId, conversationId));
    expect(ledgerRows).toEqual([{ turn: 1 }]);
    const generationRows = await local.db
      .select({ id: v2GenerationTable.id })
      .from(v2GenerationTable)
      .where(eq(v2GenerationTable.conversationId, conversationId));
    // 生成記録は実コールの出処として消さん（RIT-202）。置き換え前の分も残るので 2 行。
    expect(generationRows).toHaveLength(2);

    // upsert: created_at は初回のまま、updated_at だけ進む。
    const [after] = await local.db
      .select({
        createdAt: v2ConversationTable.createdAt,
        updatedAt: v2ConversationTable.updatedAt,
      })
      .from(v2ConversationTable)
      .where(eq(v2ConversationTable.id, conversationId));
    expect(after?.createdAt).toBe(before?.createdAt);
    expect(after?.updatedAt).toBeGreaterThanOrEqual(after?.createdAt ?? Infinity);
  });

  // RIT-202: 「ここから戻る」は行を眠らせるだけ。戻った先へ新しく送ったら、
  // 眠った旧列を消さんまま新しい枝として積む（戻る/進むで旧列へ帰れる）。
  it("戻った先への再送は旧枝を消さず、新しい枝番号で積む", async () => {
    const conversationId = newConversationId();
    for (const turn of [1, 2]) {
      await store.saveTurn({
        conversationId,
        turn,
        userText: `user ${turn}`,
        events: chunkEvents(turn),
        ledger: ledgerAt(turn),
      });
    }
    await truncateFromTurn(local.db, conversationId, 2);
    const rewound = await store.load(conversationId);
    expect(rewound.turn).toBe(2);

    await store.saveTurn({
      conversationId,
      turn: 2,
      userText: "別の分岐の質問",
      events: chunkEvents(2),
      ledger: { ...ledgerAt(2), location: "別の部屋" },
    });

    const loaded = await store.load(conversationId);
    expect(loaded.history.map((message) => message.content)).toEqual([
      "user 1",
      "<action>動作 1</action>\n\n<dialogue>台詞 1</dialogue>",
      "別の分岐の質問",
      "<action>動作 2</action>\n\n<dialogue>台詞 2</dialogue>",
    ]);
    // 眠った turn 2 の旧行は残っとる（2行）＋新しい枝（2行）＋ turn 1 の2行。
    const messages = await local.db
      .select()
      .from(v2MessageTable)
      .where(eq(v2MessageTable.conversationId, conversationId));
    expect(messages).toHaveLength(6);
    const turn2 = messages.filter((row) => row.turn === 2);
    expect(turn2.filter((row) => row.active === 1)).toHaveLength(2);
    expect(turn2.filter((row) => row.active === 0)).toHaveLength(2);
    expect(turn2.find((row) => row.role === "user" && row.active === 1)?.branchNo).toBe(1);
    expect(turn2.find((row) => row.role === "assistant" && row.active === 1)?.branchNo).toBe(1);
    // 旧枝の chunk も残る（記憶出処・生成記録と同じく消さん設計）。
    const sleepingAssistant = turn2.find((row) => row.role === "assistant" && row.active === 0);
    const sleepingChunks = await local.db
      .select({ id: v2ChunkTable.id })
      .from(v2ChunkTable)
      .where(eq(v2ChunkTable.messageId, sleepingAssistant!.id));
    expect(sleepingChunks).toHaveLength(2);
  });

  it("branch=true の saveTurn は assistant だけ新しい枝へ積み、user 行は触らん", async () => {
    const conversationId = newConversationId();
    await store.saveTurn({
      conversationId,
      turn: 1,
      userText: "user 1",
      events: chunkEvents(1),
      ledger: ledgerAt(1),
    });
    const branchStore = createD1TurnStore(local.db, {
      userId: "vitest",
      characterId,
      promptVersion: "v0001",
      branch: true,
    });
    await branchStore.saveTurn({
      conversationId,
      turn: 1,
      userText: "user 1",
      events: [
        chunkEvents(1)[0],
        {
          type: "chunk",
          seq: 0,
          text: "別の返答",
          judge: OK_JUDGE,
          attempt: 1,
          preExtend: true,
        },
      ],
      ledger: { ...ledgerAt(1), location: "枝の部屋" },
    });

    const loaded = await store.load(conversationId);
    expect(loaded.history.map((message) => message.content)).toEqual(["user 1", "別の返答"]);
    const messages = await local.db
      .select()
      .from(v2MessageTable)
      .where(eq(v2MessageTable.conversationId, conversationId));
    expect(messages).toHaveLength(3);
    const assistants = messages.filter((row) => row.role === "assistant");
    expect(assistants).toHaveLength(2);
    expect(assistants.filter((row) => row.active === 1)).toHaveLength(1);
    // 台帳は最新生成で入れ直すので、枝の台帳が load で見える。
    expect(loaded.ledger.location).toBe("枝の部屋");
  });

  it("連続（複数の吹き出し）の返事をやり直しても assistant は1行ずつで、巻き戻しで丸ごと消える（#360）", async () => {
    const conversationId = newConversationId();
    const bubbles = (label: string): Extract<TurnEvent, { type: "chunk" }>[] =>
      [
        `<action>${label}の動作</action>`,
        ...[1, 2, 3].map((n) => `<dialogue>${label}${n}</dialogue>`),
      ].map((text, seq) => ({
        type: "chunk",
        seq,
        text,
        judge: OK_JUDGE,
        attempt: 1,
        preExtend: true,
      }));
    const initialBubbles = bubbles("初回");
    const regeneratedBubbles = bubbles("再生成");
    const expectedContent = regeneratedBubbles.map((event) => event.text).join("\n\n");
    await store.saveTurn({
      conversationId,
      turn: 1,
      userText: "user 1",
      events: [generationEvent(1), ...initialBubbles],
      ledger: ledgerAt(1),
    });
    const branchStore = createD1TurnStore(local.db, { ...storeOpts(), branch: true });
    await branchStore.saveTurn({
      conversationId,
      turn: 1,
      userText: "user 1",
      events: [generationEvent(1), ...regeneratedBubbles],
      ledger: ledgerAt(1),
    });

    const messages = await local.db
      .select()
      .from(v2MessageTable)
      .where(eq(v2MessageTable.conversationId, conversationId));
    const assistants = messages.filter((row) => row.role === "assistant");
    // 4つの塊は枝ごとに1つの assistant 行へ入り、やり直しで増えるのは枝の数だけ。
    expect(assistants).toHaveLength(2);
    expect(assistants.filter((row) => row.active === 1)).toHaveLength(1);
    const active = assistants.find((row) => row.active === 1);
    expect(active?.content).toBe(expectedContent);
    const chunks = await local.db
      .select()
      .from(v2ChunkTable)
      .where(eq(v2ChunkTable.messageId, active?.id ?? ""))
      .orderBy(asc(v2ChunkTable.seq));
    expect(chunks.map((row) => row.text)).toEqual(regeneratedBubbles.map((event) => event.text));

    // 次ターンへ渡る履歴では、やり直した返事も1メッセージ。
    const loaded = await store.load(conversationId);
    const assistantHistory = loaded.history.filter((message) => message.role === "assistant");
    expect(assistantHistory).toHaveLength(1);
    expect(assistantHistory[0]?.content).toBe(expectedContent);

    await truncateFromTurn(local.db, conversationId, 1);
    const afterTruncate = await store.load(conversationId);
    expect(afterTruncate.history).toEqual([]);
  });

  it("存在せん character_id なら batch 全体が拒否され、どのテーブルにも行が残らん", async () => {
    const conversationId = newConversationId();
    const broken = createD1TurnStore(local.db, {
      userId: "vitest",
      characterId: `missing-${crypto.randomUUID()}`,
      promptVersion: "v0001",
    });
    await expect(
      broken.saveTurn({
        conversationId,
        turn: 1,
        userText: "x",
        events: chunkEvents(1),
        ledger: ledgerAt(1),
      }),
    ).rejects.toThrow();

    const [conversations, messages, ledgers, generations] = await local.db.batch([
      local.db.select().from(v2ConversationTable).where(eq(v2ConversationTable.id, conversationId)),
      local.db
        .select()
        .from(v2MessageTable)
        .where(eq(v2MessageTable.conversationId, conversationId)),
      local.db.select().from(v2LedgerTable).where(eq(v2LedgerTable.conversationId, conversationId)),
      local.db
        .select()
        .from(v2GenerationTable)
        .where(eq(v2GenerationTable.conversationId, conversationId)),
    ]);
    expect([conversations, messages, ledgers, generations].map((rows) => rows.length)).toEqual([
      0, 0, 0, 0,
    ]);
  });

  it("別ユーザー・別キャラから同じ会話を読み書きできない", async () => {
    const conversationId = newConversationId();
    const input = {
      conversationId,
      turn: 1,
      userText: "original",
      events: chunkEvents(1),
      ledger: ledgerAt(1),
    };
    await store.saveTurn(input);
    for (const scope of [
      { userId: "other", characterId },
      { userId: "vitest", characterId: "other-character" },
    ]) {
      const other = createD1TurnStore(local.db, { ...scope, promptVersion: "v0001" });
      await expect(other.load(conversationId)).rejects.toThrow("会話が見つかりません");
      await expect(other.saveTurn({ ...input, userText: "changed" })).rejects.toThrow(
        "会話が見つかりません",
      );
    }
    expect((await store.load(conversationId)).history[0].content).toBe("original");
  });

  it("再試行するターン自身を入力履歴に混ぜない", async () => {
    const conversationId = newConversationId();
    for (const turn of [1, 2]) {
      await store.saveTurn({
        conversationId,
        turn,
        userText: `user ${turn}`,
        events: chunkEvents(turn),
        ledger: ledgerAt(turn),
      });
    }
    const retryStore = createD1TurnStore(local.db, {
      userId: "vitest",
      characterId,
      promptVersion: "v0001",
      beforeTurn: 2,
    });
    const before = await retryStore.load(conversationId);
    expect(before.history).toHaveLength(2);
    expect(before.turn).toBe(2);
    expect(before.ledger).toEqual(ledgerAt(1));
    expect((await store.load(conversationId)).history).toHaveLength(4);
  });
  // engine の persist は本文ゼロの失敗でも saveTurn する（締切で 1 字も来ん・全塊が判定で落ちた）。
  const deadTurnEvents = (turn: number, chunkText: string | null): TurnEvent[] => [
    {
      type: "generation",
      generationId: crypto.randomUUID(),
      model: "fake-list",
      promptVersion: "v0001",
      systemPrompt: "system",
      request: [{ role: "user", content: `user ${turn}` }],
      rawOutput: "",
      usage: null,
      latencyMs: 5,
      status: "aborted",
      truncated: "deadline",
    },
    ...(chunkText === null
      ? []
      : [
          {
            type: "chunk" as const,
            seq: 0,
            text: chunkText,
            judge: OK_JUDGE,
            attempt: 1,
            preExtend: true,
          },
        ]),
  ];

  it.each([
    ["空", null],
    ["空白だけ", " \n\t "],
  ])(
    "末尾ターンの応答が%sなら未保存として扱い、次の保存で同じ turn を置き換える",
    async (_label, chunkText) => {
      const conversationId = newConversationId();
      await store.saveTurn({
        conversationId,
        turn: 1,
        userText: "user 1",
        events: chunkEvents(1),
        ledger: ledgerAt(1),
      });
      await store.saveTurn({
        conversationId,
        turn: 2,
        userText: "失敗した質問",
        events: deadTurnEvents(2, chunkText),
        ledger: ledgerAt(2),
      });

      const afterFailure = await store.load(conversationId);
      expect(afterFailure.history).toEqual([
        { role: "user", content: "user 1", turn: 1 },
        {
          role: "assistant",
          content: "<action>動作 1</action>\n\n<dialogue>台詞 1</dialogue>",
          turn: 1,
        },
      ]);
      expect(afterFailure.turn).toBe(2);
      // 失敗ターンの ledger_update 結果を次の生成へ持ち越さん。
      expect(afterFailure.ledger).toEqual(ledgerAt(1));

      await store.saveTurn({
        conversationId,
        turn: afterFailure.turn,
        userText: "送り直した質問",
        events: chunkEvents(2),
        ledger: ledgerAt(2),
      });
      const resent = await store.load(conversationId);
      expect(resent.history.map((message) => message.content)).toEqual([
        "user 1",
        "<action>動作 1</action>\n\n<dialogue>台詞 1</dialogue>",
        "送り直した質問",
        "<action>動作 2</action>\n\n<dialogue>台詞 2</dialogue>",
      ]);
      expect(resent.turn).toBe(3);
    },
  );

  it("最初のターンが本文ゼロなら空履歴・初期 ledger・turn 1 に戻る", async () => {
    const conversationId = newConversationId();
    await store.saveTurn({
      conversationId,
      turn: 1,
      userText: "失敗した最初の質問",
      events: deadTurnEvents(1, null),
      ledger: ledgerAt(1),
    });
    const loaded = await store.load(conversationId);
    expect(loaded.history).toEqual([]);
    expect(loaded.turn).toBe(1);
    expect(loaded.ledger.lastEvents).toEqual([]);
  });

  // 修正前の画面は失敗後に次の番号へ進んだので、本文ゼロのターンが続けて残っとる会話がある。
  it("本文ゼロのターンが続いても、通常の読込と再試行用の読込が同じ turn と履歴を返す", async () => {
    const conversationId = newConversationId();
    await store.saveTurn({
      conversationId,
      turn: 1,
      userText: "user 1",
      events: chunkEvents(1),
      ledger: ledgerAt(1),
    });
    for (const turn of [2, 3]) {
      await store.saveTurn({
        conversationId,
        turn,
        userText: `失敗した質問 ${turn}`,
        events: deadTurnEvents(turn, null),
        ledger: ledgerAt(turn),
      });
    }
    const liveHistory = [
      { role: "user", content: "user 1", turn: 1 },
      {
        role: "assistant",
        content: "<action>動作 1</action>\n\n<dialogue>台詞 1</dialogue>",
        turn: 1,
      },
    ];

    const loaded = await store.load(conversationId);
    expect(loaded.history).toEqual(liveHistory);
    expect(loaded.turn).toBe(3);
    expect(loaded.ledger).toEqual(ledgerAt(1));

    // ChatRoom は loaded.turn を job.turn に固定し、engine はその番号を beforeTurn にして読む。
    const retryStore = createD1TurnStore(local.db, {
      userId: "vitest",
      characterId,
      promptVersion: "v0001",
      beforeTurn: loaded.turn,
    });
    const retried = await retryStore.load(conversationId);
    expect(retried.history).toEqual(liveHistory);
    expect(retried.turn).toBe(loaded.turn);
    expect(retried.ledger).toEqual(ledgerAt(1));

    await store.saveTurn({
      conversationId,
      turn: retried.turn,
      userText: "送り直した質問",
      events: chunkEvents(3),
      ledger: ledgerAt(3),
    });
    const resent = await store.load(conversationId);
    expect(resent.history.map((message) => message.content)).toEqual([
      "user 1",
      "<action>動作 1</action>\n\n<dialogue>台詞 1</dialogue>",
      "送り直した質問",
      "<action>動作 3</action>\n\n<dialogue>台詞 3</dialogue>",
    ]);
    expect(resent.turn).toBe(4);
    expect(resent.ledger).toEqual(ledgerAt(3));
  });

  // 画面の履歴と次の番号を別々の読込から作ると、失敗ターンが画面に残ったまま次の送信で上書きされる。
  it("表示用の履歴は load と同じ失敗ターンを外し、同じ次の番号を返す", async () => {
    const conversationId = newConversationId();
    await store.saveTurn({
      conversationId,
      turn: 1,
      userText: "user 1",
      events: chunkEvents(1),
      ledger: ledgerAt(1),
    });
    for (const turn of [2, 3]) {
      await store.saveTurn({
        conversationId,
        turn,
        userText: `失敗した質問 ${turn}`,
        events: deadTurnEvents(turn, turn === 2 ? null : " "),
        ledger: ledgerAt(turn),
      });
    }
    const loaded = await store.load(conversationId);
    const display = await readDisplayHistory(
      local.db,
      { userId: "vitest", characterId, promptVersion: "v0001" },
      conversationId,
    );
    expect(display.turn).toBe(loaded.turn);
    expect(display.history.map(({ role, content }) => ({ role, content }))).toEqual(
      loaded.history.map(({ role, content }) => ({ role, content })),
    );
    expect(display.history.map((row) => row.content)).not.toContain("失敗した質問 3");
  });

  it("生成へ渡す表示履歴は画像だけのターンが続いても直前の本文まで読む", async () => {
    const conversationId = newConversationId();
    await store.saveTurn({
      conversationId,
      turn: 1,
      userText: "桜並木で何を見た？",
      events: chunkEvents(1),
      ledger: ledgerAt(1),
    });
    const now = Date.now();
    const imageRows = Array.from({ length: 11 }, (_, index) => index + 2).map((turn) => ({
      id: crypto.randomUUID(),
      conversationId,
      turn,
      role: "assistant" as const,
      content: "（画像を生成した）",
      imageKey: `image-${turn}`,
      createdAt: now + turn,
    }));
    await local.db.insert(v2MessageTable).values(imageRows);

    const display = await readDisplayHistory(
      local.db,
      { userId: "vitest", characterId, promptVersion: "v0001" },
      conversationId,
    );

    expect(display.history.some((row) => row.turn === 1 && row.content.includes("台詞 1"))).toBe(
      true,
    );
    expect(display.history.some((row) => row.turn === 12 && row.imageKey === "image-12")).toBe(
      true,
    );
  });

  it("表示用の履歴は初回に直近10ターンだけを返し、さかのぼり用の境界を返す", async () => {
    const conversationId = newConversationId();
    for (let turn = 1; turn <= 12; turn += 1) {
      await store.saveTurn({
        conversationId,
        turn,
        userText: `user ${turn}`,
        events: chunkEvents(turn),
        ledger: ledgerAt(turn),
      });
    }

    const display = await readDisplayHistoryPage(
      local.db,
      { userId: "vitest", characterId, promptVersion: "v0001" },
      conversationId,
    );

    expect([...new Set(display.history.map((row) => row.turn))]).toEqual([
      3, 4, 5, 6, 7, 8, 9, 10, 11, 12,
    ]);
    expect(display.turn).toBe(13);
    expect(display.hasMore).toBe(true);
    expect(display.nextBeforeTurn).toBe(3);
  });

  it("表示用の履歴は beforeTurn より古い分だけを次のページとして返す", async () => {
    const conversationId = newConversationId();
    for (let turn = 1; turn <= 12; turn += 1) {
      await store.saveTurn({
        conversationId,
        turn,
        userText: `user ${turn}`,
        events: chunkEvents(turn),
        ledger: ledgerAt(turn),
      });
    }

    const display = await readDisplayHistoryPage(
      local.db,
      { userId: "vitest", characterId, promptVersion: "v0001" },
      conversationId,
      { beforeTurn: 3 },
    );

    expect([...new Set(display.history.map((row) => row.turn))]).toEqual([1, 2]);
    expect(display.turn).toBe(13);
    expect(display.hasMore).toBe(false);
    expect(display.nextBeforeTurn).toBeNull();
  });

  it("表示用の履歴は fromTurn 以降だけを返信後の読み直しに使える", async () => {
    const conversationId = newConversationId();
    for (let turn = 1; turn <= 12; turn += 1) {
      await store.saveTurn({
        conversationId,
        turn,
        userText: `user ${turn}`,
        events: chunkEvents(turn),
        ledger: ledgerAt(turn),
      });
    }

    const display = await readDisplayHistoryPage(
      local.db,
      { userId: "vitest", characterId, promptVersion: "v0001" },
      conversationId,
      { fromTurn: 12 },
    );

    expect([...new Set(display.history.map((row) => row.turn))]).toEqual([12]);
    expect(display.turn).toBe(13);
  });

  it("画面履歴の初回読み込みは 10 ターンと 200 ターンで読み取り行数がほぼ同じ", async () => {
    const seedConversation = async (turns: number): Promise<string> => {
      const conversationId = newConversationId();
      await ensureConversationVersion(local.db, {
        conversationId,
        userId: "vitest",
        characterId,
        promptVersion: "v0001",
        versionId: `ver-${conversationId}`,
      });
      const now = Date.now();
      const messageRows = Array.from({ length: turns }, (_, index) => index + 1).flatMap((turn) => [
        {
          id: crypto.randomUUID(),
          conversationId,
          turn,
          role: "user" as const,
          content: `user ${turn}`,
          createdAt: now + turn * 2,
        },
        {
          id: crypto.randomUUID(),
          conversationId,
          turn,
          role: "assistant" as const,
          content: `assistant ${turn}`,
          createdAt: now + turn * 2 + 1,
        },
      ]);
      for (let index = 0; index < messageRows.length; index += 6) {
        await local.db.insert(v2MessageTable).values(messageRows.slice(index, index + 6));
      }
      return conversationId;
    };
    const countMessageRowsRead = async (conversationId: string): Promise<number> => {
      let rowsRead = 0;
      const spiedD1 = new Proxy(local.d1, {
        get(target, property) {
          if (property === "prepare") {
            return (query: string) => {
              const watch = (statement: D1PreparedStatement): D1PreparedStatement =>
                new Proxy(statement, {
                  get(statementTarget, statementProperty) {
                    const value = Reflect.get(statementTarget, statementProperty, statementTarget);
                    if (statementProperty === "bind" && typeof value === "function") {
                      return (...bindings: unknown[]) =>
                        watch(value.apply(statementTarget, bindings));
                    }
                    if (
                      (statementProperty === "all" || statementProperty === "raw") &&
                      typeof value === "function"
                    ) {
                      return async (...args: unknown[]) => {
                        const result = await value.apply(statementTarget, args);
                        if (query.includes("v2_message")) {
                          const rows = Array.isArray(result) ? result : result.results;
                          rowsRead += rows?.length ?? 0;
                        }
                        return result;
                      };
                    }
                    return typeof value === "function" ? value.bind(statementTarget) : value;
                  },
                });
              return watch(target.prepare(query));
            };
          }
          const value = Reflect.get(target, property, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });

      const display = await readDisplayHistoryPage(createDb(spiedD1), storeOpts(), conversationId);
      expect(display.history).toHaveLength(DISPLAY_HISTORY_PAGE_TURNS * 2);
      return rowsRead;
    };

    const shortConversationId = await seedConversation(10);
    const longConversationId = await seedConversation(200);
    const shortRowsRead = await countMessageRowsRead(shortConversationId);
    const longRowsRead = await countMessageRowsRead(longConversationId);

    expect(longRowsRead - shortRowsRead).toBeLessThanOrEqual(1);
  });

  it("表示履歴の初回読み込みはターン集約を上限付きで読み、本文は選んだターンだけ読む", async () => {
    const conversationId = newConversationId();
    await ensureConversationVersion(local.db, {
      conversationId,
      userId: "vitest",
      characterId,
      promptVersion: "v0001",
      versionId: `ver-${conversationId}`,
    });
    const now = Date.now();
    const messageRows = Array.from({ length: 12 }, (_, index) => index + 1).flatMap((turn) => [
      {
        id: crypto.randomUUID(),
        conversationId,
        turn,
        role: "user" as const,
        content: `user ${turn}`,
        createdAt: now + turn * 2,
      },
      {
        id: crypto.randomUUID(),
        conversationId,
        turn,
        role: "assistant" as const,
        content: `assistant ${turn}`,
        createdAt: now + turn * 2 + 1,
      },
    ]);
    for (let index = 0; index < messageRows.length; index += 6) {
      await local.db.insert(v2MessageTable).values(messageRows.slice(index, index + 6));
    }

    const queries: string[] = [];
    const spiedD1 = new Proxy(local.d1, {
      get(target, property) {
        if (property === "prepare") {
          return (query: string) => {
            queries.push(query);
            return target.prepare(query);
          };
        }
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });

    const display = await readDisplayHistoryPage(createDb(spiedD1), storeOpts(), conversationId);
    expect([...new Set(display.history.map((row) => row.turn))]).toEqual([
      3, 4, 5, 6, 7, 8, 9, 10, 11, 12,
    ]);

    const normalized = queries.map((query) => query.toLowerCase());
    const aggregateQuery = normalized.find(
      (query) => query.includes("v2_message") && query.includes("group by"),
    );
    expect(aggregateQuery).toBeDefined();
    expect(aggregateQuery).toContain("limit");
    const historyRowQuery = normalized.find(
      (query) => query.includes("v2_message") && query.includes("left join"),
    );
    expect(historyRowQuery).toBeDefined();
    expect(historyRowQuery).toMatch(/\bin \(/);
  });

  it("次の番号と存在確認は専用の問い合わせで返し、本文を取り出さない", async () => {
    const conversationId = newConversationId();
    for (const turn of [1, 2, 3, 4]) {
      await store.saveTurn({
        conversationId,
        turn,
        userText: `user ${turn}`,
        events: chunkEvents(turn),
        ledger: ledgerAt(turn),
      });
    }
    await store.saveTurn({
      conversationId,
      turn: 5,
      userText: "失敗した質問",
      events: deadTurnEvents(5, " \n\t "),
      ledger: ledgerAt(5),
    });

    const queries: string[] = [];
    const messageRowsRead: number[] = [];
    const spiedD1 = new Proxy(local.d1, {
      get(target, property) {
        if (property === "prepare") {
          return (query: string) => {
            queries.push(query);
            const watch = (statement: D1PreparedStatement): D1PreparedStatement =>
              new Proxy(statement, {
                get(statementTarget, statementProperty) {
                  const value = Reflect.get(statementTarget, statementProperty, statementTarget);
                  if (statementProperty === "bind" && typeof value === "function") {
                    return (...bindings: unknown[]) =>
                      watch(value.apply(statementTarget, bindings));
                  }
                  if (
                    (statementProperty === "all" || statementProperty === "raw") &&
                    typeof value === "function"
                  ) {
                    return async (...args: unknown[]) => {
                      const result = await value.apply(statementTarget, args);
                      if (query.includes("v2_message")) {
                        const rows = Array.isArray(result) ? result : result.results;
                        messageRowsRead.push(rows?.length ?? 0);
                      }
                      return result;
                    };
                  }
                  return typeof value === "function" ? value.bind(statementTarget) : value;
                },
              });
            return watch(target.prepare(query));
          };
        }
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const state = await readConversationTurnState(createDb(spiedD1), storeOpts(), conversationId);
    expect(state).toEqual({ exists: true, turn: 5 });

    const messageQuery = queries.find((query) => query.includes("v2_message"));
    expect(messageQuery).toBeDefined();
    expect(messageQuery).toContain("trim");
    expect(messageQuery?.match(/\bcontent\b/gi)).toHaveLength(1);
    expect(messageRowsRead).not.toEqual([]);
    expect(Math.max(...messageRowsRead)).toBeLessThanOrEqual(2);
  });

  it("専用の問い合わせは未作成の会話を exists false / turn 1 で返す", async () => {
    await expect(
      readConversationTurnState(local.db, storeOpts(), `missing-${crypto.randomUUID()}`),
    ).resolves.toEqual({ exists: false, turn: 1 });
  });

  it("エンジンへ渡す履歴は指定した窓の件数で頭打ちになり、死んだ末尾ターンを数えない", async () => {
    const conversationId = newConversationId();
    for (const turn of [1, 2, 3, 4, 5, 6, 7, 8]) {
      await store.saveTurn({
        conversationId,
        turn,
        userText: `user ${turn}`,
        events: chunkEvents(turn),
        ledger: ledgerAt(turn),
      });
    }
    await store.saveTurn({
      conversationId,
      turn: 9,
      userText: "失敗した質問",
      events: deadTurnEvents(9, " "),
      ledger: ledgerAt(9),
    });
    const unlimited = await store.load(conversationId);

    const queries: string[] = [];
    const contentReads: number[] = [];
    const spiedD1 = new Proxy(local.d1, {
      get(target, property) {
        if (property === "prepare") {
          return (query: string) => {
            queries.push(query);
            const watch = (statement: D1PreparedStatement): D1PreparedStatement =>
              new Proxy(statement, {
                get(statementTarget, statementProperty) {
                  const value = Reflect.get(statementTarget, statementProperty, statementTarget);
                  if (statementProperty === "bind" && typeof value === "function") {
                    return (...bindings: unknown[]) =>
                      watch(value.apply(statementTarget, bindings));
                  }
                  if (
                    (statementProperty === "all" || statementProperty === "raw") &&
                    typeof value === "function"
                  ) {
                    return async (...args: unknown[]) => {
                      const result = await value.apply(statementTarget, args);
                      if (query.includes("v2_message") && query.includes("content")) {
                        const rows = Array.isArray(result) ? result : result.results;
                        contentReads.push(rows?.length ?? 0);
                      }
                      return result;
                    };
                  }
                  return typeof value === "function" ? value.bind(statementTarget) : value;
                },
              });
            return watch(target.prepare(query));
          };
        }
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const limitedStore = createD1TurnStore(createDb(spiedD1), {
      ...storeOpts(),
      historyMessageLimit: 5,
    });
    const limited = await limitedStore.load(conversationId);

    expect(limited.history).toEqual(unlimited.history.slice(-5));
    expect("historyMessageCount" in limited).toBe(false);
    expect(limited.turn).toBe(unlimited.turn);
    expect(limited.ledger).toEqual(unlimited.ledger);
    const messageQuery = queries.find(
      (query) =>
        query.includes("v2_message") && query.includes("content") && query.includes("not exists"),
    );
    // 混合順の専用 index を使わないと、SQLite は turn 内の役割順を整えるため全行を
    // 一時並べ替えへ入れる。計画に TEMP B-TREE が残らないことをここで固定する。
    expect(messageQuery).toContain('"role" asc');
    expect(messageQuery).toBeDefined();
    const parameterCount = messageQuery?.match(/\?/g)?.length ?? 0;
    const plan = await local.d1
      .prepare(`EXPLAIN QUERY PLAN ${messageQuery}`)
      .bind(...new Array(parameterCount).fill(1))
      .all<{ detail: string }>();
    expect(plan.results.some((row) => row.detail.includes("USE TEMP B-TREE"))).toBe(false);
    expect(plan.results.some((row) => row.detail.includes("v2_message_window_idx"))).toBe(true);
    expect(contentReads).not.toEqual([0]);
    expect(Math.max(...contentReads)).toBeLessThanOrEqual(5);
  });

  it("履歴件数が 0 でも、台帳は直近の生きたターンのまま返す", async () => {
    const conversationId = newConversationId();
    await store.saveTurn({
      conversationId,
      turn: 1,
      userText: "user 1",
      events: chunkEvents(1),
      ledger: ledgerAt(1),
    });
    const emptyWindowStore = createD1TurnStore(local.db, {
      ...storeOpts(),
      historyMessageLimit: 0,
    });

    const liveOnly = await emptyWindowStore.load(conversationId);
    expect(liveOnly.history).toEqual([]);
    expect(liveOnly.turn).toBe(2);
    expect(liveOnly.ledger).toEqual(ledgerAt(1));

    for (const turn of [2, 3]) {
      await store.saveTurn({
        conversationId,
        turn,
        userText: `失敗した質問 ${turn}`,
        events: deadTurnEvents(turn, null),
        ledger: ledgerAt(turn),
      });
    }
    const afterFailure = await emptyWindowStore.load(conversationId);
    expect(afterFailure.history).toEqual([]);
    expect(afterFailure.turn).toBe(3);
    expect(afterFailure.ledger).toEqual(ledgerAt(1));
  });

  it("再生成用の読込も beforeTurn の中で同じ窓だけを返す", async () => {
    const conversationId = newConversationId();
    for (const turn of [1, 2, 3, 4]) {
      await store.saveTurn({
        conversationId,
        turn,
        userText: `user ${turn}`,
        events: chunkEvents(turn),
        ledger: ledgerAt(turn),
      });
    }
    const unlimitedRetry = createD1TurnStore(local.db, { ...storeOpts(), beforeTurn: 3 });
    const limitedRetry = createD1TurnStore(local.db, {
      ...storeOpts(),
      beforeTurn: 3,
      historyMessageLimit: 3,
    });

    const unlimited = await unlimitedRetry.load(conversationId);
    const limited = await limitedRetry.load(conversationId);
    expect(limited.history).toEqual(unlimited.history.slice(-3));
    expect(limited.turn).toBe(unlimited.turn);
    expect(limited.ledger).toEqual(unlimited.ledger);
  });

  it("専用の問い合わせは別のキャラや利用者の会話を拒否する", async () => {
    const conversationId = newConversationId();
    await store.saveTurn({
      conversationId,
      turn: 1,
      userText: "user 1",
      events: chunkEvents(1),
      ledger: ledgerAt(1),
    });
    await expect(
      readConversationTurnState(
        local.db,
        { ...storeOpts(), characterId: `other-${characterId}` },
        conversationId,
      ),
    ).rejects.toBeInstanceOf(ConversationAccessError);
    await expect(
      readConversationTurnState(local.db, { ...storeOpts(), userId: "other-user" }, conversationId),
    ).rejects.toBeInstanceOf(ConversationAccessError);
  });

  it("末尾ターンの応答が 1 字でもあれば保存済みとして残す", async () => {
    const conversationId = newConversationId();
    await store.saveTurn({
      conversationId,
      turn: 1,
      userText: "短い返事の質問",
      events: deadTurnEvents(1, "…"),
      ledger: ledgerAt(1),
    });
    const loaded = await store.load(conversationId);
    expect(loaded.history).toEqual([
      { role: "user", content: "短い返事の質問", turn: 1 },
      { role: "assistant", content: "…", turn: 1 },
    ]);
    expect(loaded.turn).toBe(2);
    expect(loaded.ledger).toEqual(ledgerAt(1));
  });

  it("連続する既存発言があっても復旧対象をターン番号で特定する", async () => {
    const conversationId = newConversationId();
    await store.saveTurn({
      conversationId,
      turn: 7,
      userText: "再開した質問",
      events: chunkEvents(7),
      ledger: ledgerAt(7),
    });
    await local.db.insert(v2MessageTable).values({
      id: crypto.randomUUID(),
      conversationId,
      turn: 0,
      role: "assistant",
      content: "以前の挨拶",
      createdAt: 1,
    });
    const messages = await readD1StoredTurn(
      local.db,
      {
        userId: "vitest",
        characterId,
        promptVersion: "v0001",
      },
      conversationId,
      7,
    );
    expect(messages).toHaveLength(2);
    expect(messages.find((message) => message.role === "user")?.content).toBe("再開した質問");
    expect(messages.some((message) => message.content === "以前の挨拶")).toBe(false);
    await expect(
      readD1StoredTurn(
        local.db,
        {
          userId: "other",
          characterId,
          promptVersion: "v0001",
        },
        conversationId,
        7,
      ),
    ).rejects.toThrow("会話が見つかりません");
  });

  // 「止める」（RIT-65）で保存済みの返事を画面に出た塊まで切り詰める。
  // 3 塊の返事を用意し、keepThroughSeq の境で残る塊と消える塊を確かめる。
  const threeChunkEvents = (): TurnEvent[] => [
    {
      type: "generation",
      generationId: crypto.randomUUID(),
      model: "fake-list",
      promptVersion: "v0001",
      systemPrompt: "system",
      request: [{ role: "user", content: "user 1" }],
      rawOutput: "raw 1",
      usage: null,
      latencyMs: 5,
      status: "ok",
    },
    {
      type: "chunk",
      seq: 0,
      text: "<action>近づく</action>",
      judge: OK_JUDGE,
      attempt: 1,
      preExtend: true,
    },
    {
      type: "chunk",
      seq: 1,
      text: "<dialogue>こっち</dialogue>",
      judge: OK_JUDGE,
      attempt: 1,
      preExtend: true,
    },
    {
      type: "chunk",
      seq: 2,
      text: "<inner>まだ言えない</inner>",
      judge: OK_JUDGE,
      attempt: 1,
      preExtend: true,
    },
  ];

  const savedTurn = async (): Promise<string> => {
    const conversationId = newConversationId();
    await store.saveTurn({
      conversationId,
      turn: 1,
      userText: "止める前の質問",
      events: threeChunkEvents(),
      ledger: ledgerAt(1),
    });
    return conversationId;
  };

  const assistantRow = async (conversationId: string) => {
    const [row] = await local.db
      .select()
      .from(v2MessageTable)
      .where(
        and(
          eq(v2MessageTable.conversationId, conversationId),
          eq(v2MessageTable.role, "assistant"),
          eq(v2MessageTable.active, 1),
        ),
      );
    return row;
  };

  const chunkTexts = async (messageId: string) => {
    const rows = await local.db
      .select({ seq: v2ChunkTable.seq, text: v2ChunkTable.text })
      .from(v2ChunkTable)
      .where(and(eq(v2ChunkTable.messageId, messageId), eq(v2ChunkTable.dropped, 0)))
      .orderBy(asc(v2ChunkTable.seq));
    return rows.map((row) => row.text);
  };

  it("T-4: keepThroughSeq までの塊だけ残して本文を組み直し、そのターンの台帳を消す", async () => {
    const conversationId = newConversationId();
    // 判定で落ちた塊（dropped=1）は配る本文に混ざらん記録。切り詰めても消さん。
    const droppedJudge: JudgeResult = {
      ...OK_JUDGE,
      ok: false,
      reasons: ["repetition"],
      checks: {
        ...OK_JUDGE.checks,
        ngram: { ok: false, ratio: 0.9, matchedPhrases: ["同じ文"], exactRepeat: true },
      },
    };
    await store.saveTurn({
      conversationId,
      turn: 1,
      userText: "止める前の質問",
      events: [
        ...threeChunkEvents(),
        {
          type: "dropped",
          seq: 3,
          reasons: ["repetition"],
          attempt: 1,
          text: "<dialogue>同じ文</dialogue>",
          judge: droppedJudge,
        },
      ],
      ledger: ledgerAt(1),
    });
    const before = await assistantRow(conversationId);

    const result = await truncateAssistantReply(local.db, storeOpts(), {
      conversationId,
      turn: 1,
      keepThroughSeq: 1,
    });

    expect(result.truncated).toBe(true);
    const after = await assistantRow(conversationId);
    expect(after.id).toBe(before.id);
    expect(after.content).toBe("<action>近づく</action>\n\n<dialogue>こっち</dialogue>");
    expect([after.action, after.dialogue, after.inner]).toEqual(["近づく", "こっち", null]);
    expect(await chunkTexts(after.id)).toEqual([
      "<action>近づく</action>",
      "<dialogue>こっち</dialogue>",
    ]);
    // dropped=1 の行は生成の記録として残る。
    const droppedRows = await local.db
      .select({ seq: v2ChunkTable.seq })
      .from(v2ChunkTable)
      .where(and(eq(v2ChunkTable.messageId, after.id), eq(v2ChunkTable.dropped, 1)));
    expect(droppedRows).toEqual([{ seq: 3 }]);
    // 台帳は止めた位置を境に信じられんので消す。生成記録は出処として残す。
    const ledgers = await local.db
      .select()
      .from(v2LedgerTable)
      .where(eq(v2LedgerTable.conversationId, conversationId));
    expect(ledgers).toHaveLength(0);
    const generations = await local.db
      .select()
      .from(v2GenerationTable)
      .where(eq(v2GenerationTable.conversationId, conversationId));
    expect(generations).toHaveLength(1);
  });

  it.each([[null], [-1]])(
    "T-5: 1 塊も画面に出ていなければ（keepThroughSeq=%s）先頭の 1 塊だけ残す",
    async (keepThroughSeq) => {
      const conversationId = await savedTurn();

      const result = await truncateAssistantReply(local.db, storeOpts(), {
        conversationId,
        turn: 1,
        keepThroughSeq,
      });

      expect(result.truncated).toBe(true);
      const after = await assistantRow(conversationId);
      expect(after.content).toBe("<action>近づく</action>");
      expect(await chunkTexts(after.id)).toEqual(["<action>近づく</action>"]);
    },
  );

  it("T-5: 全部の塊が画面に出ていれば切らん（truncated=false）。返事の無いターンも同じ", async () => {
    const conversationId = await savedTurn();

    const full = await truncateAssistantReply(local.db, storeOpts(), {
      conversationId,
      turn: 1,
      keepThroughSeq: 2,
    });
    expect(full.truncated).toBe(false);
    const after = await assistantRow(conversationId);
    expect(await chunkTexts(after.id)).toHaveLength(3);

    const missing = await truncateAssistantReply(local.db, storeOpts(), {
      conversationId,
      turn: 9,
      keepThroughSeq: 0,
    });
    expect(missing).toEqual({ truncated: false, removedMemories: [] });
  });

  it("T-6: そのターンが出どころの記憶とベクトル消去対象を返し、記憶 job は pending に戻す", async () => {
    const conversationId = await savedTurn();
    const assistant = await assistantRow(conversationId);
    const user = (
      await local.db
        .select()
        .from(v2MessageTable)
        .where(
          and(
            eq(v2MessageTable.conversationId, conversationId),
            eq(v2MessageTable.role, "user"),
            eq(v2MessageTable.active, 1),
          ),
        )
    )[0];
    const now = Date.now();
    await local.db.insert(v2MemoryTable).values({
      id: "mem-truncate-1",
      conversationId,
      kind: "fact",
      content: "止めたターンの記憶",
      sourceTurn: 1,
      createdAt: now,
    });
    await local.db.insert(v2MemorySourceTable).values({
      memoryId: "mem-truncate-1",
      sourceMessageId: assistant.id,
      sourceContentHash: "hash",
      importance: 1,
    });
    await local.db.insert(v2MemoryJobTable).values({
      id: "job-truncate-1",
      conversationId,
      userId: "vitest",
      characterId,
      sourceMessageId: user.id,
      sourceTurn: 1,
      state: "completed",
      publishAttempts: 2,
      errorCode: "done",
      createdAt: now,
      updatedAt: now,
    });

    // 別のターンを出どころにする記憶・配送・台帳は残さなあかん。
    await store.saveTurn({
      conversationId,
      turn: 2,
      userText: "次の質問",
      events: threeChunkEvents(),
      ledger: ledgerAt(2),
    });
    const [assistant2] = await local.db
      .select()
      .from(v2MessageTable)
      .where(
        and(
          eq(v2MessageTable.conversationId, conversationId),
          eq(v2MessageTable.turn, 2),
          eq(v2MessageTable.role, "assistant"),
          eq(v2MessageTable.active, 1),
        ),
      );
    await local.db.insert(v2MemoryTable).values({
      id: "mem-truncate-2",
      conversationId,
      kind: "fact",
      content: "次のターンの記憶",
      sourceTurn: 2,
      createdAt: now,
    });
    await local.db.insert(v2MemorySourceTable).values({
      memoryId: "mem-truncate-2",
      sourceMessageId: assistant2.id,
      sourceContentHash: "hash2",
      importance: 1,
    });
    const [user2] = await local.db
      .select()
      .from(v2MessageTable)
      .where(
        and(
          eq(v2MessageTable.conversationId, conversationId),
          eq(v2MessageTable.turn, 2),
          eq(v2MessageTable.role, "user"),
        ),
      );
    await local.db.insert(v2MemoryJobTable).values({
      id: "job-truncate-2",
      conversationId,
      userId: "vitest",
      characterId,
      sourceMessageId: user2.id,
      sourceTurn: 2,
      state: "completed",
      publishAttempts: 1,
      errorCode: null,
      createdAt: now,
      updatedAt: now,
    });

    const result = await truncateAssistantReply(local.db, storeOpts(), {
      conversationId,
      turn: 1,
      keepThroughSeq: 0,
    });

    expect(result.truncated).toBe(true);
    // 返した removedMemories の id で呼び出し側がベクトル消しを回す。
    expect(result.removedMemories).toEqual([
      { id: "mem-truncate-1", content: "止めたターンの記憶" },
    ]);
    const memories = await local.db
      .select()
      .from(v2MemoryTable)
      .where(inArray(v2MemoryTable.id, ["mem-truncate-1", "mem-truncate-2"]));
    expect(memories.map((row) => row.id)).toEqual(["mem-truncate-2"]);
    const sources = await local.db
      .select()
      .from(v2MemorySourceTable)
      .where(inArray(v2MemorySourceTable.memoryId, ["mem-truncate-1", "mem-truncate-2"]));
    expect(sources.map((row) => row.memoryId)).toEqual(["mem-truncate-2"]);
    const jobs = await local.db
      .select()
      .from(v2MemoryJobTable)
      .where(inArray(v2MemoryJobTable.id, ["job-truncate-1", "job-truncate-2"]))
      .orderBy(asc(v2MemoryJobTable.id));
    expect(jobs[0]).toMatchObject({ state: "pending", publishAttempts: 0, errorCode: null });
    // 別のターンの配送は済んだまま（仕切り直しは止めたターンだけ）。
    expect(jobs[1]).toMatchObject({ state: "completed", publishAttempts: 1 });
    const ledgerTurns = await local.db
      .select({ turn: v2LedgerTable.turn })
      .from(v2LedgerTable)
      .where(eq(v2LedgerTable.conversationId, conversationId));
    expect(ledgerTurns.map((row) => row.turn)).toEqual([2]);
  });

  it("T-6: 別ユーザーの会話は所有の確かめで断る（ConversationAccessError）", async () => {
    const conversationId = await savedTurn();
    await expect(
      truncateAssistantReply(
        local.db,
        { userId: "other", characterId, promptVersion: "v0001" },
        { conversationId, turn: 1, keepThroughSeq: 0 },
      ),
    ).rejects.toBeInstanceOf(ConversationAccessError);
    // 触っとらんので塊も本文もそのまま。
    const after = await assistantRow(conversationId);
    expect(await chunkTexts(after.id)).toHaveLength(3);
  });

  // RIT-84: 指示文へ実際に入った記憶を「使った記憶」として残す仕組み。
  // generation イベントが usedMemories（入った順・via 付き）と memoryRetrieval を運び、
  // saveTurn が返事・生成と同じバッチで v2_generation_memory / memory_retrieval へ書く。
  const seedMemory = async (conversationId: string, id: string, content: string) => {
    const [user] = await local.db
      .select()
      .from(v2MessageTable)
      .where(
        and(
          eq(v2MessageTable.conversationId, conversationId),
          eq(v2MessageTable.role, "user"),
          eq(v2MessageTable.active, 1),
        ),
      );
    const now = Date.now();
    await local.db.batch([
      local.db.insert(v2MemoryTable).values({
        id,
        conversationId,
        kind: "fact",
        content,
        sourceTurn: 1,
        createdAt: now,
      }),
      local.db.insert(v2MemorySourceTable).values({
        memoryId: id,
        sourceMessageId: user.id,
        sourceContentHash: `hash-${id}`,
        importance: 1,
      }),
    ]);
  };

  const generationMemoryRows = (generationId: string) =>
    local.db
      .select()
      .from(v2GenerationMemoryTable)
      .where(eq(v2GenerationMemoryTable.generationId, generationId))
      .orderBy(asc(v2GenerationMemoryTable.rank));

  it("使った記憶は生成・返事と同じバッチで rank・via・印つきで残る（RIT-84）", async () => {
    const conversationId = newConversationId();
    await store.saveTurn({
      conversationId,
      turn: 1,
      userText: "紅茶が好きと言った",
      events: chunkEvents(1),
      ledger: ledgerAt(1),
    });
    await seedMemory(conversationId, "mem-used-1", "紅茶が好き");
    await seedMemory(conversationId, "mem-used-2", "猫を飼っている");

    const generationId = crypto.randomUUID();
    await store.saveTurn({
      conversationId,
      turn: 2,
      userText: "好きな飲み物は？",
      events: [
        generationEvent(2, {
          generationId,
          // 指示文へ入った順（固定が先）
          usedMemories: [
            { id: "mem-used-1", via: "pinned" },
            { id: "mem-used-2", via: "search" },
          ],
          memoryRetrieval: "ok",
        }),
        ...chunkEvents(2).slice(1),
      ],
      ledger: ledgerAt(2),
    });

    // generation 行へ検索の終わり方の印が入る
    const [generation] = await local.db
      .select({ memoryRetrieval: v2GenerationTable.memoryRetrieval })
      .from(v2GenerationTable)
      .where(eq(v2GenerationTable.id, generationId));
    expect(generation.memoryRetrieval).toBe("ok");
    // 使った記憶は rank=0 から入った順・経由つきで残る
    expect(await generationMemoryRows(generationId)).toEqual([
      {
        generationId,
        memoryId: "mem-used-1",
        rank: 0,
        via: "pinned",
      },
      {
        generationId,
        memoryId: "mem-used-2",
        rank: 1,
        via: "search",
      },
    ]);
    // 「さっきの返事で使った」は一番新しい成功生成の行を読む
    expect(await loadLastTurnUsedMemoryIds(local.db, conversationId)).toEqual(
      new Set(["mem-used-1", "mem-used-2"]),
    );

    // 記憶を消すと使用記録も一緒に消える（RIT-94）
    await removeMemories(local.db, ["mem-used-1"]);
    expect(await generationMemoryRows(generationId)).toEqual([
      {
        generationId,
        memoryId: "mem-used-2",
        rank: 1,
        via: "search",
      },
    ]);
    expect(await loadLastTurnUsedMemoryIds(local.db, conversationId)).toEqual(
      new Set(["mem-used-2"]),
    );
  });

  it("枝替えの返事は新しい生成 id へ使った記憶を書く（RIT-82・RIT-84）", async () => {
    const conversationId = newConversationId();
    await store.saveTurn({
      conversationId,
      turn: 1,
      userText: "紅茶が好きと言った",
      events: chunkEvents(1),
      ledger: ledgerAt(1),
    });
    await seedMemory(conversationId, "mem-branch-1", "紅茶が好き");
    const firstGenerationId = crypto.randomUUID();
    await store.saveTurn({
      conversationId,
      turn: 2,
      userText: "好きな飲み物は？",
      events: [
        generationEvent(2, {
          generationId: firstGenerationId,
          usedMemories: [{ id: "mem-branch-1", via: "search" }],
          memoryRetrieval: "ok",
        }),
        ...chunkEvents(2).slice(1),
      ],
      ledger: ledgerAt(2),
    });

    const branchStore = createD1TurnStore(local.db, {
      userId: "vitest",
      characterId,
      promptVersion: "v0001",
      branch: true,
    });
    const branchGenerationId = crypto.randomUUID();
    await branchStore.saveTurn({
      conversationId,
      turn: 2,
      userText: "好きな飲み物は？",
      events: [
        generationEvent(2, {
          generationId: branchGenerationId,
          usedMemories: [{ id: "mem-branch-1", via: "pinned" }],
          memoryRetrieval: "pinned_only",
        }),
        {
          type: "chunk",
          seq: 0,
          text: "別の返答",
          judge: OK_JUDGE,
          attempt: 1,
          preExtend: true,
        },
      ],
      ledger: ledgerAt(2),
    });

    // 旧枝の生成の使用記録は残し、新しい生成は自分の記録を持つ
    expect(await generationMemoryRows(firstGenerationId)).toEqual([
      { generationId: firstGenerationId, memoryId: "mem-branch-1", rank: 0, via: "search" },
    ]);
    expect(await generationMemoryRows(branchGenerationId)).toEqual([
      { generationId: branchGenerationId, memoryId: "mem-branch-1", rank: 0, via: "pinned" },
    ]);
    const [branchGeneration] = await local.db
      .select({ memoryRetrieval: v2GenerationTable.memoryRetrieval })
      .from(v2GenerationTable)
      .where(eq(v2GenerationTable.id, branchGenerationId));
    expect(branchGeneration.memoryRetrieval).toBe("pinned_only");
    // バッジの出どころは新しい方の生成
    expect(await loadLastTurnUsedMemoryIds(local.db, conversationId)).toEqual(
      new Set(["mem-branch-1"]),
    );
  });
});
