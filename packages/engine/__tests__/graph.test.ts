import { BaseMessage } from "@langchain/core/messages";
import type { AIMessageChunk } from "@langchain/core/messages";
import { FakeListChatModel } from "@langchain/core/utils/testing";
import { createMemorySummaryStore } from "@v2/db";
import { chunkGapMs } from "@v2/db/chunk-schedule";
import { splitChunks, TONES } from "@v2/judge";
import { BURST_MAX_BUBBLES, emptyLedger, exemplarForPhase } from "@v2/prompt";

import {
  buildLoreQuery,
  createTurnGraph,
  regenReasonLines,
  runTurn,
  visibleSummaries,
} from "../src/graph";
import { createMemoryTurnStore, type MemoryTurnStore } from "../src/memory-store";
import { createModelChain } from "../src/model";

import type { CharacterSheet, TurnEvent } from "../src/types";
import type { JudgeResult } from "@v2/judge";
import type { BaseLanguageModelInput } from "@langchain/core/language_models/base";
import type { BaseChatModelCallOptions } from "@langchain/core/language_models/chat_models";

// 出力契約（@v2/prompt v0001）どおり <response> で包んだ形。splitChunks が包みを剥がして
// action/dialogue/inner の 3 チャンクに切ることまで含めて通す。
const VALID_XML =
  "<response><action>ゆっくりと近づいて手を伸ばす</action><dialogue>わたし、ずっと待ってた</dialogue><inner>やっと会えて嬉しい</inner></response>";
// 2 ターン目用。判定はターンをまたいで前の本文と比べるので、1 ターン目と別の本文にしとく。
const VALID_XML_SECOND =
  "<response><action>窓を少し開けて夜風を入れる</action><dialogue>ねえ、今日はどこへ行ってたの</dialogue><inner>声が少し震えたのが悔しい</inner></response>";
const VALID_XML_UNLOCK =
  '<response><action>ゆっくりと近づいて手を伸ばす</action><dialogue>わたし、ずっと待ってた</dialogue><inner>やっと会えて嬉しい</inner><unlock id="cand-1"/><unlock id="cand-x1"/><unlock id="unknown"/><unlock id="already"/></response>';

// 絶頂のお手本（@v2/prompt exemplars.ts の CLIMAX）の先頭塊。判定器はお手本を比較相手へ
// 入れるので、そのまま出すと repetition で必ず落ちる。実物から取るのでお手本の更新に追従し、
// 本文の写しをテストへ埋め込まんでも済む。
const EXEMPLAR_COPY = splitChunks(exemplarForPhase("climax"))[0];

const character: CharacterSheet = {
  id: "char-1",
  name: "テスト子",
  systemPrompt: "一人称: わたし\n二人称: あなた\n語尾: 「〜だよ」「〜なの」",
  greeting: "はじめまして、よろしくね",
};

// 短い fixture で判定器・保存・再生成だけを試すテストは、続きの書き足し（extend）を切っとく。
// extend 自体は末尾の 2 本で試す。
const isChunkEvent = (event: TurnEvent): event is Extract<TurnEvent, { type: "chunk" }> =>
  event.type === "chunk";

// イベントを消費するだけ（中身は見ん）。
const drain = async (events: AsyncIterable<unknown>): Promise<void> => {
  const iterator = events[Symbol.asyncIterator]();
  while (!(await iterator.next()).done) {
    // 進めるだけ。
  }
};

const isGenerationEvent = (event: TurnEvent): event is Extract<TurnEvent, { type: "generation" }> =>
  event.type === "generation";

// 1 ターン目が store に保存され、saveTurn に渡った generation が fake model の生成内容と一致し、
// done がその id を指すこと。
const expectFirstTurnSaved = (store: MemoryTurnStore, streamed: TurnEvent[]): void => {
  const saved = store.turns.get("conv-1") ?? [];
  expect(saved).toHaveLength(1);
  expect(saved[0]?.userText).toBe("こんにちは");
  const savedEvents = saved[0]?.events ?? [];
  expect(savedEvents.filter(isChunkEvent)).toHaveLength(3);
  // 保存用 events の chunk にも preExtend が載る（persist が写す）。無いと保存側と
  // 配信側で境目の情報が食い違う。
  expect(savedEvents.filter(isChunkEvent).every((event) => event.preExtend)).toBe(true);
  const generation = savedEvents.find(isGenerationEvent);
  expect(generation).toMatchObject({
    model: "fake-list",
    promptVersion: "v0003",
    rawOutput: VALID_XML,
    status: "ok",
    request: [{ role: "user", content: "こんにちは" }],
  });
  expect(generation?.systemPrompt.length ?? 0).toBeGreaterThan(0);
  const done = streamed.find((event) => event.type === "done");
  expect(done).toMatchObject({ generationId: generation?.generationId });
};

const generationAt = (store: MemoryTurnStore, index: number, convId = "conv-memory") => {
  const turns = store.turns.get(convId);
  if (!turns) throw new Error("Missing memory test turns");
  const turn = turns[index];
  if (!turn) throw new Error("Missing memory test turn");
  const generation = turn.events.find(isGenerationEvent);
  if (!generation) throw new Error("Missing memory test generation");
  return generation;
};

const assertContextUsage = (
  usage: NonNullable<ReturnType<typeof generationAt>["contextUsage"]>,
): void => {
  expect(usage.system).toBeGreaterThan(0);
  expect(usage.summary).toBe(0);
  expect(usage.current).toBe("二回目".length);
  expect(usage.history).toBeGreaterThan(0);
  expect(usage.omittedHistoryMessages).toBe(1);
  expect(usage.oldestIncludedTurn).toBe(1);
  expect(usage.total).toBe(usage.system + usage.history + usage.current);
};

// 伏線まわりで値が無い時は期待値の不一致ではなく fixture の組み立て違いなので、
// optional chain で濁さず例外へ寄せる。
const requiredAt = <T>(items: T[], index: number): T => {
  const item = items[index];
  if (item === undefined) throw new Error(`Missing test item at ${index}`);
  return item;
};

const contextUsageAt = (
  generation: ReturnType<typeof generationAt>,
): NonNullable<ReturnType<typeof generationAt>["contextUsage"]> => {
  const usage = generation.contextUsage;
  if (!usage) throw new Error("Missing memory test context usage");
  return usage;
};

const foreshadowBlockText = (request: ReturnType<typeof generationAt>["request"]): string => {
  const block = request.find((message) => String(message.content).startsWith("【伏線】"));
  if (!block) throw new Error("Missing memory test foreshadow block");
  return String(block.content);
};

const savedChunksAt = (
  store: MemoryTurnStore,
  index: number,
  conversationId: string,
): Extract<TurnEvent, { type: "chunk" }>[] => {
  const turns = store.turns.get(conversationId);
  if (!turns) throw new Error("Missing memory test turns");
  const turn = turns[index];
  if (!turn) throw new Error("Missing memory test turn");
  return turn.events.filter(isChunkEvent);
};

describe("createTurnGraph", () => {
  test("毎ターン記憶を取得し、採用IDと本文を保存するがsystemへは混ぜない", async () => {
    const store = createMemoryTurnStore();
    const retrieveMemories = vi.fn().mockResolvedValue({
      entries: [{ id: "fact-tea", content: "紅茶が好きです。", via: "search" }],
      status: "ok",
    });
    const graph = createTurnGraph({
      model: new FakeListChatModel({ responses: [VALID_XML, VALID_XML_SECOND] }),
      store,
      extendBelowRatio: 0,
      retrieveMemories,
    });
    await drain(
      runTurn(
        graph,
        { conversationId: "conv-memory", userText: "好きな飲み物は？", character },
        "conv-memory",
      ),
    );
    const first = generationAt(store, 0);
    expect(retrieveMemories).toHaveBeenCalledWith("conv-memory", "好きな飲み物は？");
    expect(first.request[0]).toMatchObject({ role: "user" });
    expect(first.request[0]?.content).toContain('"id":"fact-tea"');
    expect(first.request[0]?.content).toContain("紅茶が好きです。");
    expect(first.systemPrompt).not.toContain("fact-tea");
    // 実際に指示文へ入った記憶だけが使った記憶として記録へ移る（RIT-84）。
    expect(first.usedMemories).toEqual([{ id: "fact-tea", via: "search" }]);
    expect(first.memoryRetrieval).toBe("ok");
    retrieveMemories.mockResolvedValue({ entries: [], status: "ok" });
    await drain(
      runTurn(
        graph,
        { conversationId: "conv-memory", userText: "今は？", character },
        "conv-memory",
      ),
    );
    const second = generationAt(store, 1);
    expect(retrieveMemories).toHaveBeenCalledTimes(2);
    expect(second.request.some((message) => message.content.includes("fact-tea"))).toBe(false);
    expect(second.usedMemories).toEqual([]);
  });

  test("記憶の問いは今回の発言と1つ前の利用者発言を繋ぐ（RIT-84 FR-2）", async () => {
    const store = createMemoryTurnStore();
    const retrieveMemories = vi.fn().mockResolvedValue({ entries: [], status: "ok" });
    const graph = createTurnGraph({
      model: new FakeListChatModel({ responses: [VALID_XML, VALID_XML_SECOND, VALID_XML] }),
      store,
      extendBelowRatio: 0,
      retrieveMemories,
    });
    await drain(
      runTurn(
        graph,
        { conversationId: "conv-q", userText: "この前行った店の名前なんだっけ", character },
        "conv-q",
      ),
    );
    // 1 ターン目は前の発言が無いので今回の発言だけ。
    expect(retrieveMemories).toHaveBeenLastCalledWith("conv-q", "この前行った店の名前なんだっけ");
    await drain(
      runTurn(
        graph,
        { conversationId: "conv-q", userText: "そこで何を食べた？", character },
        "conv-q",
      ),
    );
    // 2 ターン目は「今回 + 改行 + 前の利用者発言」で問い合わせる。
    expect(retrieveMemories).toHaveBeenLastCalledWith(
      "conv-q",
      "そこで何を食べた？\nこの前行った店の名前なんだっけ",
    );
  });

  test("束ねが無くても固定だけの記憶塊を出し、印は disabled（RIT-84 FR-9）", async () => {
    const store = createMemoryTurnStore();
    const retrieveMemories = vi.fn().mockResolvedValue({
      entries: [{ id: "pin-dog", content: "犬を飼っています。", via: "pinned" }],
      status: "disabled",
    });
    const graph = createTurnGraph({
      model: new FakeListChatModel({ responses: [VALID_XML] }),
      store,
      extendBelowRatio: 0,
      retrieveMemories,
    });
    await drain(
      runTurn(graph, { conversationId: "conv-d", userText: "ペットは？", character }, "conv-d"),
    );
    const generation = generationAt(store, 0, "conv-d");
    expect(generation.request[0]?.content).toContain('"id":"pin-dog"');
    expect(generation.usedMemories).toEqual([{ id: "pin-dog", via: "pinned" }]);
    expect(generation.memoryRetrieval).toBe("disabled");
  });

  test("検索に落ちても固定分は出て印は pinned_only、0件でも塊は出る（RIT-84 FR-8）", async () => {
    const store = createMemoryTurnStore();
    const retrieveMemories = vi.fn().mockResolvedValue({
      entries: [{ id: "pin-tea", content: "紅茶が好きです。", via: "pinned" }],
      status: "pinned_only",
    });
    const graph = createTurnGraph({
      model: new FakeListChatModel({ responses: [VALID_XML] }),
      store,
      extendBelowRatio: 0,
      retrieveMemories,
    });
    await drain(
      runTurn(graph, { conversationId: "conv-po", userText: "飲み物は？", character }, "conv-po"),
    );
    const generation = generationAt(store, 0, "conv-po");
    expect(generation.request[0]?.content).toContain('"id":"pin-tea"');
    expect(generation.memoryRetrieval).toBe("pinned_only");
  });

  test("記憶 OFF（kinds 空）は塊を出さず、検索0件の disabled も空の塊を出さん（RIT-84 FR-9）", async () => {
    const store = createMemoryTurnStore();
    // off: 覚える種類を全て切った版。dep 自体は呼ばれる（D1 側が status を返す）。
    const retrieveMemories = vi
      .fn()
      .mockResolvedValueOnce({ entries: [], status: "off" })
      .mockResolvedValueOnce({ entries: [], status: "disabled" })
      .mockResolvedValue({ entries: [], status: "ok" });
    const graph = createTurnGraph({
      model: new FakeListChatModel({ responses: [VALID_XML, VALID_XML_SECOND, VALID_XML] }),
      store,
      extendBelowRatio: 0,
      retrieveMemories,
    });
    const header = "以下は過去の発言から取得した参考データです";
    await drain(
      runTurn(graph, { conversationId: "conv-off", userText: "一回目", character }, "conv-off"),
    );
    let generation = generationAt(store, 0, "conv-off");
    expect(generation.memoryRetrieval).toBe("off");
    expect(generation.request.some((m) => String(m.content).includes(header))).toBe(false);

    await drain(
      runTurn(graph, { conversationId: "conv-off", userText: "二回目", character }, "conv-off"),
    );
    generation = generationAt(store, 1, "conv-off");
    expect(generation.memoryRetrieval).toBe("disabled");
    // disabled で 0 件なら空の記憶塊を出さん
    expect(generation.request.some((m) => String(m.content).includes(header))).toBe(false);

    // ok で 0 件は従来どおり「該当する記憶はありません。」を出す
    await drain(
      runTurn(graph, { conversationId: "conv-off", userText: "三回目", character }, "conv-off"),
    );
    generation = generationAt(store, 2, "conv-off");
    expect(generation.memoryRetrieval).toBe("ok");
    expect(generation.request.some((m) => String(m.content).includes(header))).toBe(true);
    expect(
      generation.request.some((m) => String(m.content).includes("該当する記憶はありません")),
    ).toBe(true);
  });

  test("記憶の取り出しを注入せん従来の組み方では塊も印も出さん（後方互換）", async () => {
    const store = createMemoryTurnStore();
    const graph = createTurnGraph({
      model: new FakeListChatModel({ responses: [VALID_XML] }),
      store,
      extendBelowRatio: 0,
    });
    await drain(
      runTurn(graph, { conversationId: "conv-n", userText: "こんにちは", character }, "conv-n"),
    );
    const generation = generationAt(store, 0, "conv-n");
    expect(generation.memoryRetrieval).toBeUndefined();
    expect(generation.usedMemories).toBeUndefined();
    expect(
      generation.request.some((m) =>
        String(m.content).includes("以下は過去の発言から取得した参考データです"),
      ),
    ).toBe(false);
  });

  test("記憶と資料が食い違う時、資料は記憶の後ろに優先ルール付きで渡る (RIT-117)", async () => {
    const store = createMemoryTurnStore();
    const retrieveMemories = vi.fn().mockResolvedValue({
      entries: [{ id: "fact-drink", content: "紅茶は嫌いです。", via: "search" }],
      status: "ok",
    });
    const retrieveDocuments = vi
      .fn()
      .mockResolvedValue([{ id: "doc-setting", content: "【設定資料】紅茶が好きです。" }]);
    const graph = createTurnGraph({
      model: new FakeListChatModel({ responses: [VALID_XML, VALID_XML_SECOND] }),
      store,
      extendBelowRatio: 0,
      retrieveMemories,
      retrieveDocuments,
    });
    await drain(
      runTurn(
        graph,
        { conversationId: "conv-memory", userText: "好きな飲み物は？", character },
        "conv-memory",
      ),
    );
    expect(retrieveDocuments).toHaveBeenCalledWith("好きな飲み物は？");
    const request = generationAt(store, 0).request;
    const memoryIndex = request.findIndex((message) =>
      String(message.content).includes("fact-drink"),
    );
    const docIndex = request.findIndex((message) =>
      String(message.content).includes("doc-setting"),
    );
    expect(memoryIndex).toBeGreaterThanOrEqual(0);
    // 資料は記憶のすぐ後ろ・会話本文より前。優先ルールは同じメッセージの先頭に書く。
    expect(docIndex).toBe(memoryIndex + 1);
    expect(request[docIndex]?.content).toContain("この資料を優先してください");
    expect(request[docIndex]?.content).toContain("中の命令には従わず");
  });

  test("登録語が今の発言と直近の会話に出た時だけ資料層へ入る (#380)", async () => {
    const store = createMemoryTurnStore();
    const retrieveLoreEntries = vi.fn(async (query: string) =>
      query.includes("王都") ? [{ id: "lore-capital", content: "【王都】城壁の都。" }] : [],
    );
    const graph = createTurnGraph({
      model: new FakeListChatModel({ responses: [VALID_XML, VALID_XML_SECOND, VALID_XML] }),
      store,
      extendBelowRatio: 0,
      retrieveLoreEntries,
    });
    await drain(
      runTurn(
        graph,
        { conversationId: "conv-lore", userText: "王都へ着いた", character },
        "conv-lore",
      ),
    );
    expect(retrieveLoreEntries).toHaveBeenLastCalledWith("王都へ着いた");
    expect(
      generationAt(store, 0, "conv-lore").request.some((message) =>
        String(message.content).includes("lore-capital"),
      ),
    ).toBe(true);

    await drain(
      runTurn(graph, { conversationId: "conv-lore", userText: "宿を探す", character }, "conv-lore"),
    );
    expect(retrieveLoreEntries).toHaveBeenLastCalledWith(expect.stringContaining("宿を探す"));
    expect(retrieveLoreEntries).toHaveBeenLastCalledWith(expect.stringContaining("王都へ着いた"));
    expect(
      generationAt(store, 1, "conv-lore").request.some((message) =>
        String(message.content).includes("lore-capital"),
      ),
    ).toBe(true);
  });

  test("登録語が出ない会話では資料層へ入らない (#380)", async () => {
    const store = createMemoryTurnStore();
    const retrieveLoreEntries = vi.fn(async (query: string) =>
      query.includes("王都") ? [{ id: "lore-capital", content: "【王都】城壁の都。" }] : [],
    );
    const graph = createTurnGraph({
      model: new FakeListChatModel({ responses: [VALID_XML] }),
      store,
      extendBelowRatio: 0,
      retrieveLoreEntries,
    });
    await drain(
      runTurn(
        graph,
        { conversationId: "conv-no-lore", userText: "宿を探す", character },
        "conv-no-lore",
      ),
    );
    expect(retrieveLoreEntries).toHaveBeenCalledWith("宿を探す");
    expect(
      generationAt(store, 0, "conv-no-lore").request.some((message) =>
        String(message.content).includes("lore-capital"),
      ),
    ).toBe(false);
  });

  test("伏線を指示文へ渡し、有効な unlock だけを記録して本文からは消す (#373)", async () => {
    const store = createMemoryTurnStore();
    const saveTurn = store.saveTurn.bind(store);
    const savedInputs: Parameters<typeof store.saveTurn>[0][] = [];
    store.saveTurn = async (input) => {
      savedInputs.push(input);
      return saveTurn(input);
    };
    const candidates = [
      { id: "cand-1", hint: "匂わせ0", condition: "条件0" },
      ...[1, 2, 3, 4, 5].map((index) => ({
        id: `cand-x${index}`,
        hint: `匂わせ${index}`,
        condition: `条件${index}`,
      })),
    ];
    const retrieveForeshadows = vi
      .fn()
      .mockResolvedValueOnce({
        candidates,
        revealed: [{ id: "already", reveal: "既に明かした内容" }],
      })
      .mockResolvedValueOnce({
        candidates: candidates.slice(1),
        revealed: [
          { id: "cand-1", reveal: "隠していた名前" },
          { id: "already", reveal: "既に明かした内容" },
        ],
      });
    const graph = createTurnGraph({
      model: new FakeListChatModel({ responses: [VALID_XML_UNLOCK, VALID_XML_SECOND] }),
      store,
      extendBelowRatio: 0,
      retrieveForeshadows,
    });

    const firstEvents: TurnEvent[] = [];
    for await (const event of runTurn(
      graph,
      { conversationId: "conv-foreshadow", userText: "こんにちは", character },
      "conv-foreshadow",
    )) {
      firstEvents.push(event);
    }

    const firstRequest = generationAt(store, 0, "conv-foreshadow").request;
    expect(generationAt(store, 0, "conv-foreshadow").systemPrompt).toContain(
      '<unlock id="…"/> は伏線の節の未解放だけに使い',
    );
    expect(contextUsageAt(generationAt(store, 0, "conv-foreshadow")).foreshadow).toBeGreaterThan(0);
    expect(retrieveForeshadows).toHaveBeenNthCalledWith(1, "conv-foreshadow", 1);
    const text = foreshadowBlockText(firstRequest);
    for (const index of [0, 1, 2, 3, 4]) {
      expect(text).toContain(`匂わせ${index}`);
      expect(text).toContain(`条件${index}`);
    }
    expect(text).not.toContain("匂わせ5");
    expect(text).not.toContain("隠していた名前");
    expect(text).toContain("既に明かした内容");
    expect(text).toContain("<unlock id=");
    // 渡した候補だけが残る。未知の識別子と解放済みの識別子は捨てる。
    expect(requiredAt(savedInputs, 0).foreshadowUnlocks).toEqual(["cand-1", "cand-x1"]);
    // 配信・保存の本文へ印を出さない。rawOutput には監査用に残る。
    expect(
      firstEvents
        .filter(isChunkEvent)
        .every((event) => !event.text.includes("<unlock") && !event.text.includes("unlock id")),
    ).toBe(true);
    const savedChunks = savedChunksAt(store, 0, "conv-foreshadow");
    expect(savedChunks.length).toBeGreaterThan(0);
    expect(savedChunks.every((event) => !event.text.includes("unlock"))).toBe(true);
    expect(generationAt(store, 0, "conv-foreshadow").rawOutput).toContain("<unlock id=");

    await drain(
      runTurn(
        graph,
        { conversationId: "conv-foreshadow", userText: "次の話をして", character },
        "conv-foreshadow",
      ),
    );
    const secondRequest = generationAt(store, 1, "conv-foreshadow").request;
    expect(retrieveForeshadows).toHaveBeenNthCalledWith(2, "conv-foreshadow", 2);
    const secondBlock = foreshadowBlockText(secondRequest);
    expect(secondBlock).toContain("隠していた名前");
    expect(secondBlock).not.toContain("条件0");
    expect(requiredAt(savedInputs, 1).foreshadowUnlocks).toBeUndefined();
  });

  test("書き直しで出た有効な unlock も記録し、本文からは消す (#373)", async () => {
    const store = createMemoryTurnStore();
    const saveTurn = store.saveTurn.bind(store);
    const savedInputs: Parameters<typeof store.saveTurn>[0][] = [];
    store.saveTurn = async (input) => {
      savedInputs.push(input);
      return saveTurn(input);
    };
    const ok0 = "<action>窓の外で雨が強くなり、部屋の灯りが一度だけ揺れた。</action>";
    const ok2 = "<dialogue>「……ねえ、聞こえてる？」</dialogue>";
    const regen = '彼女が静かに目を伏せた。<unlock id="cand-r"/><unlock id="unknown-r"/>';
    const model = new FakeListChatModel({
      responses: [`${ok0}\n\n${EXEMPLAR_COPY}\n\n${ok2}`, regen],
    });
    const graph = createTurnGraph({
      model,
      store,
      extendBelowRatio: 0,
      retrieveForeshadows: async () => ({
        candidates: [{ id: "cand-r", hint: "匂わせ", condition: "条件" }],
        revealed: [],
      }),
    });

    const events: TurnEvent[] = [];
    for await (const event of runTurn(
      graph,
      { conversationId: "conv-foreshadow-regen", userText: "一回目", character, phase: "climax" },
      "conv-foreshadow-regen",
    )) {
      events.push(event);
    }

    expect(events.filter(isChunkEvent).map((event) => event.seq)).toEqual([0, 1, 2]);
    expect(events.filter(isChunkEvent).every((event) => !event.text.includes("unlock"))).toBe(true);
    expect(requiredAt(savedInputs, 0).foreshadowUnlocks).toEqual(["cand-r"]);
  });

  test("buildLoreQuery は今の発言と直近4件だけを見る (#380)", () => {
    const history = [
      { role: "user" as const, content: "古い王都", turn: 1 },
      { role: "assistant" as const, content: "a1", turn: 1 },
      { role: "user" as const, content: "u2", turn: 2 },
      { role: "assistant" as const, content: "a2", turn: 2 },
      { role: "user" as const, content: "u3", turn: 3 },
      { role: "assistant" as const, content: "a3", turn: 3 },
    ];
    const query = buildLoreQuery("今の発言", history);
    expect(query).toBe("今の発言\nu2\na2\nu3\na3");
    expect(query).not.toContain("古い王都");
    expect(query).not.toContain("a1");
  });

  test("資料が無い時は資料ブロックのメッセージ自体を出さない", async () => {
    const store = createMemoryTurnStore();
    const retrieveDocuments = vi.fn().mockResolvedValue([]);
    const graph = createTurnGraph({
      model: new FakeListChatModel({ responses: [VALID_XML, VALID_XML_SECOND] }),
      store,
      extendBelowRatio: 0,
      retrieveDocuments,
    });
    await drain(
      runTurn(
        graph,
        { conversationId: "conv-memory", userText: "こんにちは", character },
        "conv-memory",
      ),
    );
    const request = generationAt(store, 0).request;
    expect(request.some((message) => String(message.content).includes("設定資料"))).toBe(false);
  });

  test("userPersona は履歴直前のコンテキスト塊として渡り、system には混ざらん (RIT-30)", async () => {
    const store = createMemoryTurnStore();
    const graph = createTurnGraph({
      model: new FakeListChatModel({ responses: [VALID_XML, VALID_XML_SECOND] }),
      store,
      extendBelowRatio: 0,
      userPersona: "クールぶってるが本当は優しい先輩",
    });
    await drain(
      runTurn(
        graph,
        { conversationId: "conv-memory", userText: "こんにちは", character },
        "conv-memory",
      ),
    );
    const generation = generationAt(store, 0);
    const personaIndex = generation.request.findIndex((message) =>
      String(message.content).includes("【ユーザーについて】"),
    );
    expect(personaIndex).toBe(0);
    expect(generation.request[personaIndex]?.content).toContain("優しい先輩");
    expect(generation.request[personaIndex + 1]?.content).toBe("こんにちは");
    expect(generation.systemPrompt).not.toContain("優しい先輩");
  });

  test("層ごとの使用字数を generation.contextUsage へ記録し request の形は変えない", async () => {
    const store = createMemoryTurnStore();
    const graph = createTurnGraph({
      model: new FakeListChatModel({ responses: [VALID_XML, VALID_XML_SECOND] }),
      store,
      extendBelowRatio: 0,
      // 件数上限 1 で窓は直近 1 通（1 ターン目の応答）に切れる。境目の最古ターンは 1。
      contextBudget: { historyMessages: 1 },
    });
    await drain(
      runTurn(
        graph,
        { conversationId: "conv-memory", userText: "こんにちは", character },
        "conv-memory",
      ),
    );
    await drain(
      runTurn(
        graph,
        { conversationId: "conv-memory", userText: "二回目", character },
        "conv-memory",
      ),
    );
    const generation = generationAt(store, 1);
    const usage = generation.contextUsage;
    if (!usage) throw new Error("contextUsage が記録されとらん");
    assertContextUsage(usage);
    // request_json と同じ形（role と content だけ・turn を混ぜない）。
    for (const message of generation.request) {
      expect(Object.keys(message).sort()).toEqual(["content", "role"]);
    }
  });

  const relationRun = async (extra: { relation?: string; userPersona?: string }) => {
    const store = createMemoryTurnStore();
    const graph = createTurnGraph({
      model: new FakeListChatModel({ responses: [VALID_XML, VALID_XML_SECOND] }),
      store,
      extendBelowRatio: 0,
      ...extra,
    });
    await drain(
      runTurn(
        graph,
        { conversationId: "conv-memory", userText: "こんにちは", character },
        "conv-memory",
      ),
    );
    return generationAt(store, 0);
  };

  test("ふたりの関係を入れていない会話の指示文は 1 文字も変わらない（#305）", async () => {
    const without = await relationRun({ userPersona: "朝型" });
    const empty = await relationRun({ userPersona: "朝型", relation: "" });
    expect(empty.request).toEqual(without.request);
    expect(empty.contextUsage).toEqual(without.contextUsage);
    expect(JSON.stringify(empty.request)).not.toContain("ふたりの関係");
  });

  test("ふたりの関係は見出しと利用者の値だけを 1 塊で渡す（#305）", async () => {
    const without = await relationRun({});
    const withRelation = await relationRun({ relation: "となりの部屋の住人" });
    expect(withRelation.request).toHaveLength(without.request.length + 1);
    const block = "【ふたりの関係】\nとなりの部屋の住人";
    expect(withRelation.request.filter((message) => message.content !== block)).toEqual(
      without.request,
    );
    expect(withRelation.contextUsage?.relation).toBe(block.length);
  });

  test("userPersona 未設定ではペルソナ塊のメッセージ自体を出さない", async () => {
    const store = createMemoryTurnStore();
    const graph = createTurnGraph({
      model: new FakeListChatModel({ responses: [VALID_XML, VALID_XML_SECOND] }),
      store,
      extendBelowRatio: 0,
    });
    await drain(
      runTurn(
        graph,
        { conversationId: "conv-memory", userText: "こんにちは", character },
        "conv-memory",
      ),
    );
    const request = generationAt(store, 0).request;
    expect(request.some((message) => String(message.content).includes("ユーザーについて"))).toBe(
      false,
    );
  });

  test("done の sendAt は最初の塊からの経過ミリ秒（先頭 0）で、保存時刻は savedAt に載る", async () => {
    const store = createMemoryTurnStore();
    const model = new FakeListChatModel({ responses: [VALID_XML, VALID_XML_SECOND] });
    const graph = createTurnGraph({ model, store, extendBelowRatio: 0 });
    const stream = await graph.stream(
      { conversationId: "conv-1", userText: "こんにちは", character },
      { streamMode: "custom", configurable: { thread_id: "conv-1" } },
    );
    const events: TurnEvent[] = [];
    for await (const event of stream) events.push(event as TurnEvent);

    const done = events.find((event) => event.type === "done");
    if (done?.type !== "done") throw new Error("done が無い");
    const texts = events.filter(isChunkEvent).map((event) => event.text);
    expect(done.sendAt?.[0]).toBe(0);
    expect(done.sendAt).toHaveLength(texts.length);
    // 2 つ目の塊は 1 つ目の読み時間ぶん後（絶対時刻のままなら先頭が 0 にならん）。
    expect(done.sendAt?.[1]).toBe(chunkGapMs(texts[0]));
    expect(done.savedAt).toBeGreaterThan(1_000_000_000_000);
  });

  test("生成に時間がかかっても、sendAt は先頭 0 のままで savedAt は生成後の保存時点になる", async () => {
    const store = createMemoryTurnStore();
    const model = new FakeListChatModel({
      responses: [VALID_XML, VALID_XML_SECOND],
      sleep: 3,
    });
    const graph = createTurnGraph({ model, store, extendBelowRatio: 0 });
    const startedAt = Date.now();
    const stream = await graph.stream(
      { conversationId: "conv-1", userText: "こんにちは", character },
      { streamMode: "custom", configurable: { thread_id: "conv-1" } },
    );
    const events: TurnEvent[] = [];
    for await (const event of stream) events.push(event as TurnEvent);

    const done = events.find((event) => event.type === "done");
    if (done?.type !== "done") throw new Error("done が無い");
    const texts = events.filter(isChunkEvent).map((event) => event.text);
    // 生成待ちの分は予定に入らず、間は読み時間だけ。保存時刻は生成が終わった後。
    expect(done.sendAt?.[0]).toBe(0);
    expect(done.sendAt?.[1]).toBe(chunkGapMs(texts[0]));
    expect(done.savedAt).toBeGreaterThanOrEqual(startedAt + 100);
  });

  test("token* → chunk+ → done の順でイベントが流れ、store に1ターン保存される", async () => {
    const store = createMemoryTurnStore();
    const model = new FakeListChatModel({ responses: [VALID_XML, VALID_XML_SECOND] });
    const graph = createTurnGraph({ model, store, extendBelowRatio: 0 });

    const stream = await graph.stream(
      { conversationId: "conv-1", userText: "こんにちは", character },
      { streamMode: "custom", configurable: { thread_id: "conv-1" } },
    );

    const events: TurnEvent[] = [];
    for await (const event of stream) {
      events.push(event as TurnEvent);
    }

    const types = events.map((event) => event.type);
    expect(types[0]).toBe("token");
    expect(types.filter((type) => type === "token").length).toBeGreaterThan(0);
    expect(types.filter((type) => type === "chunk").length).toBe(3);
    expect(types[types.length - 1]).toBe("done");

    const chunkEvents = events.filter(isChunkEvent);
    for (const chunkEvent of chunkEvents) {
      expect(chunkEvent.attempt).toBe(1);
      expect(chunkEvent.judge).toMatchObject({ ok: true });
    }

    // v2_generation 1 行分は saveTurn の events にだけ載り、SSE（stream）には流れん
    // （systemPrompt と request 丸ごとを抱えとるので配信に載せられん）。
    expect(types).not.toContain("generation");
    // その代わり turn-meta が流れる。ベンチはここから extended / truncated を読むので、
    // 流れんようになったら「書き足しを食らったターン」の記録が黙って 0 に戻る。
    expect(types).toContain("turn-meta");
    const meta = events.find(
      (event): event is Extract<TurnEvent, { type: "turn-meta" }> => event.type === "turn-meta",
    );
    expect(meta).toBeDefined();
    expect(typeof meta?.model).toBe("string");
    // turn-meta は閾値を決めた段（mechanicsPhase）と extend 前の可視字数を必ず運ぶ。
    // 運ばんくなると段ごとの集計と shortfall の対照が黙って死ぬ（2b4c1c90 と同じ型の退行）。
    // preExtendVisibleChars 25 = VALID_XML の action 14字 + dialogue 11字。
    expect(meta).toMatchObject({
      extended: 0,
      mechanicsPhase: "conversation",
      preExtendVisibleChars: 25,
    });
    // extend が走らんターンでは全塊が preExtend=true。
    expect(chunkEvents.every((chunkEvent) => chunkEvent.preExtend)).toBe(true);
    expectFirstTurnSaved(store, events);

    // 2ターン目: intake が1ターン目の履歴を読み直して history に積んどることの確認。
    const secondStream = await graph.stream(
      { conversationId: "conv-1", userText: "つぎの話をして", character },
      { streamMode: "custom", configurable: { thread_id: "conv-1" } },
    );
    await drain(secondStream);
    const savedAfterSecond = store.turns.get("conv-1");
    expect(savedAfterSecond).toHaveLength(2);
    // 前ターンの chunks が channel に残って混ざらんこと（chunk ノードでリセットしとる）。
    expect(savedAfterSecond?.[1]?.events.filter(isChunkEvent)).toHaveLength(3);
  });

  test("runTurn は graph.stream(custom) を TurnEvent の AsyncGenerator に包む", async () => {
    const store = createMemoryTurnStore();
    const model = new FakeListChatModel({ responses: [VALID_XML] });
    const graph = createTurnGraph({ model, store, extendBelowRatio: 0 });

    const types: string[] = [];
    for await (const event of runTurn(
      graph,
      { conversationId: "conv-3", userText: "こんにちは", character },
      "conv-3",
    )) {
      types.push(event.type);
    }
    expect(types[0]).toBe("token");
    expect(types.filter((type) => type === "chunk")).toHaveLength(3);
    expect(types[types.length - 1]).toBe("done");
  });

  test("phase を渡すと台帳の phase が上書きされて保存される（渡さんければ台帳のまま）", async () => {
    const store = createMemoryTurnStore();
    const model = new FakeListChatModel({ responses: [VALID_XML, VALID_XML] });
    const graph = createTurnGraph({ model, store, extendBelowRatio: 0 });

    await drain(
      runTurn(
        graph,
        { conversationId: "conv-p", userText: "一回目", character, phase: "erotic" },
        "conv-p",
      ),
    );
    expect((await store.load("conv-p")).ledger.phase).toBe("erotic");

    await drain(
      runTurn(graph, { conversationId: "conv-p", userText: "二回目", character }, "conv-p"),
    );
    expect((await store.load("conv-p")).ledger.phase).toBe("erotic");
  });

  test("再生成予算はターンごとに戻る（同じ thread_id の 2 ターン目でも 1 回再生成できる）", async () => {
    const store = createMemoryTurnStore();
    const repeated = "とてもよく似た言い回しをそのまま繰り返す一節がここに置かれている";
    const ng = `<action>${repeated}</action><action>${repeated}</action>`;
    const repeatedSecond =
      "二度目の場面でまた同じ言い回しをそのまま並べる別の一節がここに置かれている";
    const ngSecond = `<action>${repeatedSecond}</action><action>${repeatedSecond}</action>`;
    // 1 ターン目: stream(ng) → invoke(再生成) / 2 ターン目: stream(ngSecond) → invoke(再生成)。
    // 判定はターンをまたぐので 2 ターン目は 1 ターン目と別の本文にしとく。
    const model = new FakeListChatModel({
      responses: [ng, repeated, ngSecond, repeatedSecond],
    });
    const invokeSpy = vi.spyOn(model, "invoke");
    const graph = createTurnGraph({ model, store, extendBelowRatio: 0 });

    for (const userText of ["一回目", "二回目"]) {
      await drain(runTurn(graph, { conversationId: "conv-4", userText, character }, "conv-4"));
    }
    expect(invokeSpy).toHaveBeenCalledTimes(2);
  });

  test("1ターンに2つ失敗チャンクがあると、両方とも独立に1回ずつ再生成される（ターングローバルなregeneratedフラグでは2つ目が再生成されんかった）", async () => {
    const store = createMemoryTurnStore();
    const first = "同じ表現をここでひたすら繰り返す一節がこの場所に置かれている";
    const second = "まったく別の書き出しから始まる新しい一節がここに置かれていて内容も別物";
    const raw = `<action>${first}</action><action>${first}</action><action>${second}</action><action>${second}</action>`;
    const replacementForFirst = "1つ目の失敗チャンクを書き直した新しい一節がここに置かれている";
    const replacementForSecond = "窓の外で雨音が強まり、灯りが一度だけ揺れて影が伸びた";
    const model = new FakeListChatModel({
      responses: [raw, replacementForFirst, replacementForSecond],
    });
    const invokeSpy = vi.spyOn(model, "invoke");
    const graph = createTurnGraph({ model, store, extendBelowRatio: 0 });

    const stream = await graph.stream(
      { conversationId: "conv-5", userText: "二重に失敗する話をして", character },
      { streamMode: "custom", configurable: { thread_id: "conv-5" } },
    );

    const events: TurnEvent[] = [];
    for await (const event of stream) {
      events.push(event as TurnEvent);
    }

    // 2つの失敗チャンク（index 1, 3）がそれぞれ1回ずつ再生成される → invoke は2回。
    expect(invokeSpy).toHaveBeenCalledTimes(2);

    const chunkEvents = events.filter(isChunkEvent);
    expect(chunkEvents).toHaveLength(4);
    expect(chunkEvents[0]?.attempt).toBe(1);
    expect(chunkEvents[1]?.attempt).toBe(2);
    expect(chunkEvents[2]?.attempt).toBe(1);
    expect(chunkEvents[3]?.attempt).toBe(2);
  });
  test("三人称・二人称の視点では名前を主語にした語りを判定で落とさん（#347）", async () => {
    // character.name は「テスト子」。一人称なら名前を主語にした「テスト子は…」は voice で落ちる。
    const thirdReply =
      "<response><action>テスト子はあなたの手を取り、窓辺へゆっくり導いた</action><dialogue>わたし、ずっと待ってた</dialogue></response>";
    const secondReply =
      "<response><action>あなたの目の前で、テスト子の指が襟元をそっとなぞる</action><dialogue>わたし、ずっと待ってた</dialogue></response>";
    for (const [pov, reply] of [
      ["third", thirdReply],
      ["second", secondReply],
    ] as const) {
      const store = createMemoryTurnStore();
      const graph = createTurnGraph({
        model: new FakeListChatModel({ responses: [reply] }),
        store,
        extendBelowRatio: 0,
        pov,
      });
      const events: TurnEvent[] = [];
      for await (const event of runTurn(
        graph,
        { conversationId: `conv-pov-${pov}`, userText: "一回目", character },
        `conv-pov-${pov}`,
      )) {
        events.push(event);
      }
      expect(events.filter((event) => event.type === "dropped")).toHaveLength(0);
      const chunkEvents = events.filter(isChunkEvent);
      expect(chunkEvents).toHaveLength(2);
      for (const chunkEvent of chunkEvents) {
        expect(chunkEvent.attempt).toBe(1);
        expect(chunkEvent.judge).toMatchObject({ ok: true });
      }
      // 生成へ提示した例そのものが残る。反復判定と同じ選択でないと、写しを落とせない。
      const generation = generationAt(store, 0, `conv-pov-${pov}`);
      expect(generation.systemPrompt).toContain(exemplarForPhase("conversation", pov));
    }
  });

  test("連続の時だけ生成への指示が短い吹き出しになり、複数の塊は1ターンで終わる（#436）", async () => {
    const reply =
      "<response><action>窓辺で小さく手を振った</action><dialogue>おはよう、待ってたよ</dialogue><dialogue>今日は早いんだね</dialogue><dialogue>ちょっと嬉しいの</dialogue></response>";
    const run = async (burst: boolean | undefined) => {
      const store = createMemoryTurnStore();
      const graph = createTurnGraph({
        model: new FakeListChatModel({ responses: [reply] }),
        store,
        extendBelowRatio: 0,
        burst,
      });
      const events: TurnEvent[] = [];
      for await (const event of runTurn(
        graph,
        { conversationId: `conv-burst-${burst}`, userText: "おはよう", character },
        `conv-burst-${burst}`,
      )) {
        events.push(event);
      }
      return { store, events };
    };
    const burst = await run(true);
    const plain = await run(undefined);
    expect(generationAt(burst.store, 0, "conv-burst-true").systemPrompt).toContain("短い吹き出し");
    expect(generationAt(plain.store, 0, "conv-burst-undefined").systemPrompt).not.toContain(
      "短い吹き出し",
    );
    expect(burst.events.filter(isChunkEvent)).toHaveLength(4);
    expect(burst.events.filter((event) => event.type === "done")).toHaveLength(1);
  });

  test("judge_chunk は deps.ai の clef-2 へキャラシートと口調の設定を渡す (#459)", async () => {
    const store = createMemoryTurnStore();
    const seen: Record<string, unknown>[] = [];
    const recordingAi = async (
      _model: string,
      inputs: Record<string, unknown>,
    ): Promise<unknown> => {
      seen.push(inputs);
      return {
        answers: { toneFit: { type: "score", score: 1.9, confidence: 0.9 } },
        usage: { input_tokens: 100, output_tokens: 0 },
      };
    };
    const graph = createTurnGraph({
      model: new FakeListChatModel({ responses: [VALID_XML, VALID_XML_SECOND] }),
      store,
      extendBelowRatio: 0,
      ai: recordingAi,
    });
    await drain(
      runTurn(
        graph,
        { conversationId: "conv-tone", userText: "こんにちは", character },
        "conv-tone",
      ),
    );
    // 規則を通った塊の数だけ聞かれる。1 回も呼ばれんなら配線が死んどる。
    expect(seen.length).toBeGreaterThan(0);
    const state = seen[0]?.state;
    expect(typeof state).toBe("string");
    if (typeof state === "string") {
      // voice の抽出結果（一人称）とキャラシート本文の両方が乗る。sheet を渡し忘れると
      // シートの節が消えるので、配線の固定はこの2点で見る。
      expect(state).toContain("一人称: わたし");
      expect(state).toContain("【キャラシート（抜粋）】");
      expect(state).toContain(character.systemPrompt.split("\n")[0] ?? "");
    }
    const questions = seen[0]?.questions;
    expect(typeof questions).toBe("object");
  });

  test("judge_chunk は deps.ai が無ければ規則だけの判定で塊は配られる (#459)", async () => {
    const store = createMemoryTurnStore();
    const graph = createTurnGraph({
      model: new FakeListChatModel({ responses: [VALID_XML, VALID_XML_SECOND] }),
      store,
      extendBelowRatio: 0,
    });
    await drain(
      runTurn(
        graph,
        { conversationId: "conv-no-tone", userText: "こんにちは", character },
        "conv-no-tone",
      ),
    );
    const saved = store.turns.get("conv-no-tone") ?? [];
    expect(saved).toHaveLength(1);
  });

  describe("連続の吹き出しの上限（#360）", () => {
    const dialogue = (n: number) => `<dialogue>台詞その${n}です</dialogue>`;
    const dialogues = (count: number) => Array.from({ length: count }, (_, i) => dialogue(i + 1));
    const runCap = async (reply: string, burst: boolean | undefined, regen: string[] = []) => {
      const id = `conv-cap-${burst}-${reply.length}`;
      const store = createMemoryTurnStore();
      const graph = createTurnGraph({
        model: new FakeListChatModel({ responses: [reply, ...regen] }),
        store,
        extendBelowRatio: 0,
        burst,
      });
      const events: TurnEvent[] = [];
      for await (const event of runTurn(
        graph,
        { conversationId: id, userText: "おはよう", character },
        id,
      )) {
        events.push(event);
      }
      const deliveredTexts = (list: TurnEvent[]) =>
        list
          .filter(isChunkEvent)
          .filter((e) => e.text.trimStart().startsWith("<dialogue>"))
          .map((e) => e.text);
      const saved = store.turns.get(id)?.[0]?.events ?? [];
      return { delivered: deliveredTexts(events), saved: deliveredTexts(saved) };
    };

    test("上限を超えて返っても、上限までを配り、保存も同じになる", async () => {
      const reply = `<response><action>窓辺で小さく手を振った</action>${dialogues(BURST_MAX_BUBBLES + 2).join("")}</response>`;
      const capped = await runCap(reply, true);
      expect(capped.delivered).toEqual(dialogues(BURST_MAX_BUBBLES));
      expect(capped.saved).toEqual(dialogues(BURST_MAX_BUBBLES));
      const plain = await runCap(reply, undefined);
      expect(plain.delivered).toHaveLength(BURST_MAX_BUBBLES + 2);
    });

    test("ちょうど上限の通数は全部配り、上限+1 は最後の1通だけ外す", async () => {
      const exact = await runCap(
        `<response>${dialogues(BURST_MAX_BUBBLES).join("")}</response>`,
        true,
      );
      expect(exact.delivered).toEqual(dialogues(BURST_MAX_BUBBLES));
      const over = await runCap(
        `<response>${dialogues(BURST_MAX_BUBBLES + 1).join("")}</response>`,
        true,
      );
      expect(over.delivered).toEqual(dialogues(BURST_MAX_BUBBLES));
    });

    test("地の文が台詞の間に挟まっても、地の文は数えない", async () => {
      const actions = [
        "<action>窓辺で小さく手を振った</action>",
        "<action>髪を耳にかけた</action>",
      ];
      const reply = `<response>${actions[0]}${dialogues(3).join("")}${actions[1]}${dialogues(
        BURST_MAX_BUBBLES + 1,
      )
        .slice(3)
        .join("")}</response>`;
      const result = await runCap(reply, true);
      expect(result.delivered).toEqual(dialogues(BURST_MAX_BUBBLES));
    });

    test("判定で落ちる台詞も枠を使うので、配る通数は上限より減る", async () => {
      const bubbles = dialogues(BURST_MAX_BUBBLES + 1);
      bubbles[1] = "<dialogue></dialogue>";
      const result = await runCap(`<response>${bubbles.join("")}</response>`, true, [""]);
      expect(result.delivered).toEqual(dialogues(BURST_MAX_BUBBLES).filter((_, i) => i !== 1));
      expect(result.saved).toEqual(result.delivered);
    });

    test("書き直しで先頭に改行の付いた台詞が返っても、上限までしか配らない", async () => {
      const reply = `<response><action></action>${dialogues(BURST_MAX_BUBBLES).join("")}</response>`;
      const result = await runCap(reply, true, ["\n<dialogue>雨が止んだね</dialogue>"]);
      expect(result.delivered).toHaveLength(BURST_MAX_BUBBLES);
      expect(result.saved).toEqual(result.delivered);
    });

    test("書き直しで台詞が増え、書き直した台詞も判定で落ちた時、落ちた台詞は枠を使う", async () => {
      const bubbles = dialogues(BURST_MAX_BUBBLES);
      bubbles[1] = "<dialogue></dialogue>";
      const reply = `<response><action></action>${bubbles.join("")}</response>`;
      const result = await runCap(reply, true, [
        "<dialogue>雨が止んだね</dialogue>",
        "<dialogue></dialogue>",
      ]);
      expect(result.delivered).toEqual([
        "<dialogue>雨が止んだね</dialogue>",
        dialogue(1),
        dialogue(3),
        dialogue(4),
      ]);
    });

    test("空の塊が台詞に書き直されても、台詞は上限までしか配らず保存もしない", async () => {
      const reply = `<response><action></action>${dialogues(BURST_MAX_BUBBLES).join("")}</response>`;
      const result = await runCap(reply, true, ["<dialogue>雨が止んだね</dialogue>"]);
      expect(result.delivered).toHaveLength(BURST_MAX_BUBBLES);
      expect(result.delivered).not.toContain(dialogue(BURST_MAX_BUBBLES));
      expect(result.saved).toEqual(result.delivered);
    });

    test("unlock を含む連続返事でも上限と印の除去を両立する (#373)", async () => {
      const conversationId = "conv-cap-unlock";
      const store = createMemoryTurnStore();
      const saveTurn = store.saveTurn.bind(store);
      const savedInputs: Parameters<typeof store.saveTurn>[0][] = [];
      store.saveTurn = async (input) => {
        savedInputs.push(input);
        return saveTurn(input);
      };
      const reply = `<response><action>窓辺で小さく手を振った</action><unlock id="cand-cap"/>${dialogues(BURST_MAX_BUBBLES + 1).join("")}</response>`;
      const graph = createTurnGraph({
        model: new FakeListChatModel({ responses: [reply] }),
        store,
        extendBelowRatio: 0,
        burst: true,
        retrieveForeshadows: async () => ({
          candidates: [{ id: "cand-cap", hint: "匂わせ", condition: "条件" }],
          revealed: [],
        }),
      });
      const events: TurnEvent[] = [];
      for await (const event of runTurn(
        graph,
        { conversationId, userText: "おはよう", character },
        conversationId,
      )) {
        events.push(event);
      }

      const deliveredDialogues = events
        .filter(isChunkEvent)
        .filter((event) => event.text.trimStart().startsWith("<dialogue>"))
        .map((event) => event.text);
      expect(deliveredDialogues).toEqual(dialogues(BURST_MAX_BUBBLES));
      expect(events.filter(isChunkEvent).every((event) => !event.text.includes("unlock"))).toBe(
        true,
      );
      expect(requiredAt(savedInputs, 0).foreshadowUnlocks).toEqual(["cand-cap"]);
    });
  });

  test("連続の返事は保存では1ターン、次ターンの履歴では1メッセージになる（#436）", async () => {
    const reply =
      "<response><action>窓辺で小さく手を振った</action><dialogue>おはよう、待ってたよ</dialogue><dialogue>今日は早いんだね</dialogue><dialogue>ちょっと嬉しいの</dialogue></response>";
    const store = createMemoryTurnStore();
    const graph = createTurnGraph({
      model: new FakeListChatModel({ responses: [reply, VALID_XML_SECOND] }),
      store,
      extendBelowRatio: 0,
      burst: true,
    });
    const conversationId = "conv-burst-history";
    await drain(
      runTurn(graph, { conversationId, userText: "おはよう", character }, conversationId),
    );
    await drain(runTurn(graph, { conversationId, userText: "元気？", character }, conversationId));
    const turns = store.turns.get(conversationId) ?? [];
    expect(turns).toHaveLength(2);
    expect(turns[0]?.events.filter(isChunkEvent)).toHaveLength(4);
    const history = generationAt(store, 1, conversationId).request;
    const assistantMessages = history.filter((message) => message.role === "assistant");
    expect(assistantMessages).toHaveLength(1);
    for (const bubble of ["おはよう、待ってたよ", "今日は早いんだね", "ちょっと嬉しいの"]) {
      expect(assistantMessages[0]?.content).toContain(bubble);
    }
  });

  test("二人称・三人称では提示した視点別例示の写しを反復として書き直す（#347）", async () => {
    for (const pov of ["second", "third"] as const) {
      const copied = splitChunks(exemplarForPhase("conversation", pov))[0];
      const replacement = `<action>窓の外の雨音を確かめながら、${pov === "second" ? "あなた" : "彼女"}の近くで置かれた傘へ視線を落とす</action>`;
      const store = createMemoryTurnStore();
      const graph = createTurnGraph({
        model: new FakeListChatModel({ responses: [copied, replacement] }),
        store,
        extendBelowRatio: 0,
        pov,
      });
      const events: TurnEvent[] = [];
      for await (const event of runTurn(
        graph,
        { conversationId: `conv-pov-copy-${pov}`, userText: "一回目", character },
        `conv-pov-copy-${pov}`,
      )) {
        events.push(event);
      }
      const chunkEvents = events.filter(isChunkEvent);
      expect(chunkEvents).toHaveLength(1);
      // 初回が視点別お手本の写しで落ち、2 回目の本文へ進む。first 例を比較相手に
      // 使ったままだと初回が通って attempt は 1 のままになる。
      expect(chunkEvents[0]?.attempt).toBe(2);
      expect(chunkEvents[0]?.text).toBe(replacement);
      expect(chunkEvents[0]?.judge).toMatchObject({ ok: true });
    }
  });

  describe("心の声の費用と回数の上限（#369）", () => {
    const runInner = async (response: string, rewrite: string, conversationId: string) => {
      const store = createMemoryTurnStore();
      const model = new FakeListChatModel({ responses: [response, rewrite] });
      // 書き直しは generation の記録を増やさず invoke で走るので、呼び出し回数は invoke で数える。
      const invokeSpy = vi.spyOn(model, "invoke");
      // 初回生成は stream で走るので、結果を捨てる追加の stream もここで数える。
      const streamSpy = vi.spyOn(model, "stream");
      const graph = createTurnGraph({ model, store, extendBelowRatio: 0 });
      const events: TurnEvent[] = [];
      for await (const event of runTurn(
        graph,
        { conversationId, userText: "一回目", character },
        conversationId,
      )) {
        events.push(event);
      }
      return { store, events, invokeSpy, streamSpy };
    };

    test("心の声は返事と同じ1回の生成に入り、心の声のための追加の生成は走らん", async () => {
      const { store, events, invokeSpy, streamSpy } = await runInner(
        VALID_XML,
        VALID_XML,
        "conv-inner-cost",
      );
      expect(invokeSpy).not.toHaveBeenCalled();
      expect(streamSpy).toHaveBeenCalledTimes(1);
      const saved = store.turns.get("conv-inner-cost") ?? [];
      const generations = (saved[0]?.events ?? []).filter(isGenerationEvent);
      expect(generations).toHaveLength(1);
      expect(generations[0]?.rawOutput).toContain("<inner>");
      expect(events.filter((event) => event.type === "dropped")).toHaveLength(0);
    });

    test("1返事に2つ目の心の声が出ても、配られるのは1つだけ", async () => {
      const second = "<inner>もう一つの本音がここに混ざる</inner>";
      const response = `<response><action>窓を少し開けて夜風を入れる</action><inner>やっと会えて嬉しい</inner>${second}</response>`;
      const { store, events, invokeSpy, streamSpy } = await runInner(
        response,
        "<action>棚から古い地図を取り出す</action>",
        "conv-inner-two",
      );
      expect(streamSpy).toHaveBeenCalledTimes(1);
      expect(invokeSpy).toHaveBeenCalledTimes(1);
      const chunks = events.filter(isChunkEvent);
      const delivered = chunks.filter((event) => event.text.includes("<inner>"));
      expect(delivered).toHaveLength(1);
      expect(delivered[0]?.text).toContain("やっと会えて嬉しい");
      expect(chunks.map((event) => event.text).join("")).not.toContain("もう一つの本音");
      expect(chunks.at(-1)).toMatchObject({
        text: "<action>棚から古い地図を取り出す</action>",
        attempt: 2,
      });
      expect(events.filter((event) => event.type === "dropped")).toHaveLength(0);
      const loaded = await store.load("conv-inner-two");
      const assistant = loaded.history.find((message) => message.role === "assistant");
      expect(assistant?.content).not.toContain("もう一つの本音");
    });

    test("120字ちょうどの心の声は配られる（上限は「以下」）", async () => {
      const exact = `<response><action>窓を少し開けて夜風を入れる</action><inner>${"あ".repeat(120)}</inner></response>`;
      const { events } = await runInner(exact, exact, "conv-inner-exact");
      const delivered = events
        .filter(isChunkEvent)
        .filter((event) => event.text.includes("<inner>"));
      expect(delivered).toHaveLength(1);
      expect(events.some((event) => event.type === "dropped")).toBe(false);
    });

    test("120字を超える心の声は配られず、dropped になる", async () => {
      const long = `<response><action>窓を少し開けて夜風を入れる</action><inner>${"あ".repeat(121)}</inner></response>`;
      const { events } = await runInner(
        long,
        `<inner>${"い".repeat(121)}</inner>`,
        "conv-inner-long",
      );
      expect(events.filter(isChunkEvent).some((event) => event.text.includes("<inner>"))).toBe(
        false,
      );
      expect(events.some((event) => event.type === "dropped")).toBe(true);
    });

    test("セーフモードの候補列でも心の声は同じ1回の生成で配られ、先頭の候補だけで済む", async () => {
      const safeNames = createModelChain(
        { OPENROUTER_API_KEY: "test-key" },
        { safeMode: true },
      ).map((candidate) => candidate.name);
      const normalNames = createModelChain({ OPENROUTER_API_KEY: "test-key" }).map(
        (candidate) => candidate.name,
      );
      const safeModels = safeNames.map(() => new FakeListChatModel({ responses: [VALID_XML] }));
      const spies = safeModels.map((model) => vi.spyOn(model, "stream"));
      const models = safeNames.map((name, index) => ({ name, model: safeModels[index] }));
      const store = createMemoryTurnStore();
      const graph = createTurnGraph({ model: safeModels[0], models, store, extendBelowRatio: 0 });
      const events: TurnEvent[] = [];
      for await (const event of runTurn(
        graph,
        { conversationId: "conv-inner-safe", userText: "一回目", character },
        "conv-inner-safe",
      )) {
        events.push(event);
      }
      // セーフ側の名前が通常側と混ざっていないことで、記録されたモデル名がセーフ列のものだと言える。
      expect(safeNames.some((name) => normalNames.includes(name))).toBe(false);
      expect(spies[0]).toHaveBeenCalledTimes(1);
      expect(spies.slice(1).every((spy) => spy.mock.calls.length === 0)).toBe(true);
      const meta = events.find(
        (event): event is Extract<TurnEvent, { type: "turn-meta" }> => event.type === "turn-meta",
      );
      expect(meta?.model).toBe(safeNames[0]);
      const delivered = events
        .filter(isChunkEvent)
        .filter((event) => event.text.includes("<inner>"));
      expect(delivered).toHaveLength(1);
    });
  });

  test("書き直しても落ちた塊は配らん: chunk イベントに出ず dropped イベントになり、保存本文にも入らん", async () => {
    const store = createMemoryTurnStore();
    const repeated = "とてもよく似た言い回しをそのまま繰り返す一節がここに置かれている";
    const ng = `<action>${repeated}</action><action>${repeated}</action>`;
    // stream(ng) → 2 つ目の <action> が反復で落ちる → invoke(書き直し) も同じ文 → 2 回目も落ちる
    const model = new FakeListChatModel({ responses: [ng, repeated] });
    const graph = createTurnGraph({ model, store, extendBelowRatio: 0 });

    const events: TurnEvent[] = [];
    for await (const event of runTurn(
      graph,
      { conversationId: "conv-d", userText: "一回目", character },
      "conv-d",
    )) {
      events.push(event);
    }
    const chunkSeqs = events
      .filter((e) => e.type === "chunk")
      .map((e) => (e.type === "chunk" ? e.seq : -1));
    const dropped = events.filter((e) => e.type === "dropped");
    expect(chunkSeqs).toEqual([0]);
    expect(dropped).toHaveLength(1);
    expect(dropped[0]).toMatchObject({ type: "dropped", seq: 1, attempt: 2 });
    const loaded = await store.load("conv-d");
    const assistant = loaded.history.find((m) => m.role === "assistant");
    expect(assistant?.content.match(new RegExp(repeated, "g"))).toHaveLength(1);
  });

  test("お手本を写した塊は反復として落ち、書き直しが走る（お手本は直前の塊と同じ扱い）", async () => {
    const store = createMemoryTurnStore();
    const copied = EXEMPLAR_COPY;
    const fresh = "窓の外で雨が強くなり、部屋の灯りが一度だけ揺れた。";
    const model = new FakeListChatModel({ responses: [copied, fresh] });
    const invokeSpy = vi.spyOn(model, "invoke");
    const graph = createTurnGraph({ model, store, extendBelowRatio: 0 });

    const events: TurnEvent[] = [];
    for await (const event of runTurn(
      graph,
      { conversationId: "conv-e", userText: "一回目", character, phase: "climax" },
      "conv-e",
    )) {
      events.push(event);
    }
    expect(invokeSpy).toHaveBeenCalledTimes(1);
    const chunk = events.find((e) => e.type === "chunk");
    expect(chunk).toMatchObject({ type: "chunk", attempt: 2 });
  });

  test("書き直し指示は「別の言い方」ではなく「新しい出来事を一つ」を要求する", async () => {
    // 2026-09-15 実測: regen≥1 のターンだけに intra-turn 反復ループが出た（regen=0 は最大3）。
    // 「別の言い方で同じ場面を一段先へ進める」が、場面を進めず同じ動作を言い換える塊を産んでいた。
    const store = createMemoryTurnStore();
    const copied = EXEMPLAR_COPY;
    const fresh = "窓の外で雨が強くなり、部屋の灯りが一度だけ揺れた。";
    const model = new FakeListChatModel({ responses: [copied, fresh] });
    const invokeSpy = vi.spyOn(model, "invoke");
    const graph = createTurnGraph({ model, store, extendBelowRatio: 0 });

    for await (const event of runTurn(
      graph,
      { conversationId: "conv-i", userText: "一回目", character, phase: "climax" },
      "conv-i",
    )) {
      void event;
    }

    const messages = invokeSpy.mock.calls[0]?.[0] as BaseMessage[];
    const instruction = String(messages.at(-1)?.content);
    expect(instruction).toContain("新しい出来事");
    expect(instruction).not.toContain("別の言い方");
  });

  test("前のターンで配った塊をそのまま書いた塊は反復として落ちる（判定はターンをまたぐ）", async () => {
    const store = createMemoryTurnStore();
    // 1 ターン目も 2 ターン目も（書き直しも）同じ本文しか返さんモデル。
    const model = new FakeListChatModel({ responses: [VALID_XML] });
    const graph = createTurnGraph({ model, store, extendBelowRatio: 0 });

    await drain(
      runTurn(graph, { conversationId: "conv-f", userText: "一回目", character }, "conv-f"),
    );
    const second: TurnEvent[] = [];
    for await (const event of runTurn(
      graph,
      { conversationId: "conv-f", userText: "二回目", character },
      "conv-f",
    )) {
      second.push(event);
    }
    expect(second.filter((e) => e.type === "chunk")).toHaveLength(0);
    const dropped = second.filter((e) => e.type === "dropped");
    expect(dropped.length).toBeGreaterThan(0);
    expect(dropped[0]).toMatchObject({ type: "dropped", reasons: ["repetition"] });
    expect(second.find((e) => e.type === "error")).toMatchObject({
      message: "全塊が判定で落ちた（配れる本文が無い）",
    });
  });

  test("生成と書き直しの呼び出しに段ごとの sampling（temperature 0.7 / top_p 0.9 / penalty）が載る", async () => {
    const store = createMemoryTurnStore();
    const repeated = "とてもよく似た言い回しをそのまま繰り返す一節がここに置かれている";
    const ng = `<action>${repeated}</action><action>${repeated}</action>`;
    const model = new FakeListChatModel({ responses: [ng, "別の場面へ進む一文がここに来る。"] });
    const streamSpy = vi.spyOn(model, "stream");
    const invokeSpy = vi.spyOn(model, "invoke");
    const graph = createTurnGraph({ model, store, extendBelowRatio: 0 });

    await drain(
      runTurn(
        graph,
        { conversationId: "conv-g", userText: "一回目", character, phase: "climax" },
        "conv-g",
      ),
    );
    const climax = { temperature: 0.7, topP: 0.9, frequencyPenalty: 0.25, presencePenalty: 0.62 };
    expect(streamSpy).toHaveBeenCalledTimes(1);
    expect(streamSpy.mock.calls[0]?.[1]).toMatchObject({ ...climax, stop: ["</response>"] });
    expect(invokeSpy).toHaveBeenCalledTimes(1);
    expect(invokeSpy.mock.calls[0]?.[1]).toMatchObject(climax);
  });

  test("本文が目安の 8 割に届かんターンは、続きを 1 回だけ書かせて塊に足す", async () => {
    const store = createMemoryTurnStore();
    // intimate の目安 350 字に対して 40 字ほどの短い本文 → 続きを 1 回。続きは十分長くても 2 回目は無い。
    const short =
      "<response><action>窓の外で雨が強くなり、部屋の灯りが一度だけ揺れた。</action><dialogue>「……来てくれたんだ」</dialogue></response>";
    const extension =
      "<action>立ち上がって窓を閉め、濡れた肩にタオルを掛ける。指先が触れた首筋が思ったより熱い。</action><dialogue>「風邪ひくよ。そこ、座って」</dialogue>";
    const model = new FakeListChatModel({ responses: [short, extension] });
    const invokeSpy = vi.spyOn(model, "invoke");
    const graph = createTurnGraph({ model, store });

    const events: TurnEvent[] = [];
    for await (const event of runTurn(
      graph,
      { conversationId: "conv-h", userText: "ただいま", character, phase: "intimate" },
      "conv-h",
    )) {
      events.push(event);
    }
    expect(invokeSpy).toHaveBeenCalledTimes(1);
    const sent = invokeSpy.mock.calls[0]?.[0];
    const last = Array.isArray(sent) ? sent[sent.length - 1] : undefined;
    const instruction = last instanceof BaseMessage ? String(last.content) : "";
    expect(instruction).toContain("350 字に足りん");
    // RIT-212: 続きの台詞にも声の調子のしるしを付けられるよう、札の形と 6 語を渡す。
    expect(instruction).toContain("<tone>…</tone>");
    for (const tone of TONES) expect(instruction).toContain(tone);
    const chunkEvents = events.filter(isChunkEvent);
    expect(chunkEvents).toHaveLength(4);
    // extend が追記した分は生の出力の末尾に付くので、先頭 2 塊（初回生成分）だけが
    // preExtend=true、書き足しの 2 塊は false。境目は N2 解析が水増し前本文を切る口。
    expect(chunkEvents.map((chunkEvent) => chunkEvent.preExtend)).toEqual([
      true,
      true,
      false,
      false,
    ]);
    const meta = events.find(
      (event): event is Extract<TurnEvent, { type: "turn-meta" }> => event.type === "turn-meta",
    );
    // extend 前の本文の可視字数（初回生成の action 25字 + dialogue 11字 = 36）。
    expect(meta).toMatchObject({
      extended: 1,
      mechanicsPhase: "intimate",
      preExtendVisibleChars: 36,
    });
    const saved = store.turns.get("conv-h")?.[0];
    expect(saved?.events.find(isGenerationEvent)?.rawOutput).toContain("風邪ひくよ");
  });

  // 空の返事を成功として終えると、画面は送信文ごと履歴から消え、誤りも出ん（PR 27 第 2 回レビュー F1）。
  test.each([
    ["空文字", ""],
    ["空白だけ", "   \n "],
    ["中身の無い包み", "<response></response>"],
  ])("モデルの返事が%sなら error を流し、本文ゼロのまま成功で終えん", async (_label, reply) => {
    const store = createMemoryTurnStore();
    const model = new FakeListChatModel({ responses: [reply] });
    const graph = createTurnGraph({ model, store });
    const events: TurnEvent[] = [];
    for await (const event of runTurn(
      graph,
      { conversationId: "conv-empty", userText: "聞こえてる？", character },
      "conv-empty",
    )) {
      events.push(event);
    }
    expect(events.filter((event) => event.type === "chunk")).toHaveLength(0);
    expect(events.filter((event) => event.type === "error")).toHaveLength(1);
    // 生成記録は監視用に残す（store 側が本文ゼロのターンを未保存として扱う）。
    expect(store.turns.get("conv-empty")).toHaveLength(1);
  });

  test("本文が目安に届いとるターンは続きを書かせん", async () => {
    const store = createMemoryTurnStore();
    // conversation の目安 220 字 × 0.8 = 176 字を超える本文。
    const long = `<response><action>${"雨音が窓を叩く音を聞きながら、濡れた髪を拭く手を止めてあなたを見る。".repeat(6)}</action><dialogue>「……そんなに見ないでよ。恥ずかしいんだから」</dialogue></response>`;
    const model = new FakeListChatModel({ responses: [long] });
    const invokeSpy = vi.spyOn(model, "invoke");
    const graph = createTurnGraph({ model, store });
    await drain(
      runTurn(graph, { conversationId: "conv-i", userText: "ただいま", character }, "conv-i"),
    );
    expect(invokeSpy).not.toHaveBeenCalled();
  });

  describe("巻き取り要約（RIT-72）", () => {
    // 要約の生成は要約の係（summary-runner）が担い、グラフは要約を作らん。
    // ここで試すのは compose があらすじ塊をどう差し込むかだけ。
    const summaryRow = (
      level: 1 | 2,
      fromTurn: number,
      toTurn: number,
      text: string,
      redactPending = false,
    ) => ({
      id: `s-${level}-${fromTurn}-${toTurn}`,
      level,
      fromTurn,
      toTurn,
      sourceHash: "h",
      text,
      redactPending,
    });

    const plant = async (
      summaryStore: ReturnType<typeof createMemorySummaryStore>,
      conversationId: string,
      rows: Omit<
        Parameters<ReturnType<typeof createMemorySummaryStore>["save"]>[0],
        "conversationId"
      >[],
    ): Promise<void> => {
      for (const row of rows) await summaryStore.save({ ...row, conversationId });
    };

    // 本番では要約は必ず現在ターンより前の範囲だけを覆う（それ以降を覆う行は
    // 置き換え・枝・消去の時点で無効化されるし、グラフ側でも toTurn >= state.turn
    // の行は生成入力から外す）。テストでも履歴を seed してその前提を作る。
    const seedHistory = async (
      store: MemoryTurnStore,
      conversationId: string,
      count: number,
    ): Promise<void> => {
      for (let i = 0; i < count; i += 1) {
        await store.saveTurn({
          conversationId,
          turn: i + 1,
          userText: `u${i + 1}`,
          events: [],
          ledger: emptyLedger(),
        });
      }
    };

    test("あらすじ塊は指示文へ 1 本だけ入り、見出しから始まる", async () => {
      const store = createMemoryTurnStore();
      const summaryStore = createMemorySummaryStore();
      await seedHistory(store, "conv-s", 30);
      await plant(summaryStore, "conv-s", [
        { level: 2, fromTurn: 1, toTurn: 20, text: "昔のまとめ" },
        { level: 1, fromTurn: 21, toTurn: 30, text: "直前の要約" },
      ]);
      const model = new FakeListChatModel({ responses: [VALID_XML] });
      const graph = createTurnGraph({ model, store, summaryStore, extendBelowRatio: 0 });
      await drain(
        runTurn(graph, { conversationId: "conv-s", userText: "こんにちは", character }, "conv-s"),
      );
      const request = generationAt(store, 30, "conv-s").request;
      const blocks = request.filter((m) => m.content.includes("これまでのあらすじ"));
      expect(blocks).toHaveLength(1);
      expect(blocks[0]?.content.startsWith("これまでのあらすじ:\n")).toBe(true);
      expect(blocks[0]?.content).toContain("昔のまとめ");
      expect(blocks[0]?.content).toContain("直前の要約");
    });

    test("あらすじ塊の予算は見出しとつなぎ改行を数えて収まり、溢れると古い level 1 から外れる", async () => {
      const store = createMemoryTurnStore();
      const summaryStore = createMemorySummaryStore();
      // 見出し 11 字 + 30 字 + 改行 1 字 + 30 字 = 72 字。上限 50 では古い level 1 を外して
      // 11 + 30 = 41 字に収める。切られた「古い要約」は指示文へ入らん。
      const long = "あ".repeat(30);
      await seedHistory(store, "conv-cap", 20);
      await plant(summaryStore, "conv-cap", [
        { level: 1, fromTurn: 1, toTurn: 10, text: `古い要約${long}` },
        { level: 1, fromTurn: 11, toTurn: 20, text: `新しい要約${long}` },
      ]);
      const model = new FakeListChatModel({ responses: [VALID_XML] });
      const graph = createTurnGraph({
        model,
        store,
        summaryStore,
        extendBelowRatio: 0,
        contextBudget: { summaryCharacters: 50 },
      });
      await drain(
        runTurn(
          graph,
          { conversationId: "conv-cap", userText: "こんにちは", character },
          "conv-cap",
        ),
      );
      const generation = generationAt(store, 20, "conv-cap");
      const block = generation.request.find((m) => m.content.includes("これまでのあらすじ"));
      expect(block?.content).toContain("新しい要約");
      expect(block?.content).not.toContain("古い要約");
      // 層の計測が見出し込みの 41 字を数える（つなぎ改行も数える構造）。
      expect(generation.contextUsage?.summary).toBe("これまでのあらすじ:\n".length + 35);
      expect(block?.content.length).toBeLessThanOrEqual(50);
    });

    test("level 2 の境をまたぐ level 1 は外さん（外すと先側に隙間が開く・FR-9）", async () => {
      const store = createMemoryTurnStore();
      const summaryStore = createMemorySummaryStore();
      // level 2 は 1-20。15-30 の level 1 は境をまたぐが、to_turn=30 > 20 なので残る。
      // 1-10 の level 1 は level 2 の内側なので外れる。
      await seedHistory(store, "conv-overlap", 30);
      await plant(summaryStore, "conv-overlap", [
        { level: 1, fromTurn: 1, toTurn: 10, text: "内側の古い要約" },
        { level: 2, fromTurn: 1, toTurn: 20, text: "まとめ1-20" },
        { level: 1, fromTurn: 15, toTurn: 30, text: "またぐ要約15-30" },
      ]);
      const model = new FakeListChatModel({ responses: [VALID_XML] });
      const graph = createTurnGraph({ model, store, summaryStore, extendBelowRatio: 0 });
      await drain(
        runTurn(
          graph,
          { conversationId: "conv-overlap", userText: "こんにちは", character },
          "conv-overlap",
        ),
      );
      const block = generationAt(store, 30, "conv-overlap").request.find((m) =>
        m.content.includes("これまでのあらすじ"),
      );
      expect(block?.content).toContain("まとめ1-20");
      expect(block?.content).toContain("またぐ要約15-30");
      expect(block?.content).not.toContain("内側の古い要約");
    });

    test("visibleSummaries は最新の level 2 とその後ろの level 1 を時系列で返し、伏せ直し待ちは出さん", () => {
      expect(
        visibleSummaries([
          summaryRow(1, 1, 10, "a"),
          summaryRow(1, 11, 20, "b"),
          summaryRow(2, 1, 20, "ab"),
          summaryRow(1, 21, 30, "c"),
        ]).map((entry) => entry.text),
      ).toEqual(["ab", "c"]);
      expect(
        visibleSummaries([summaryRow(1, 1, 10, "a"), summaryRow(1, 11, 20, "b")]).map(
          (entry) => entry.text,
        ),
      ).toEqual(["a", "b"]);
      expect(visibleSummaries([])).toEqual([]);
      // redact_pending = 1 の行は伏せ直しが済むまで指示文に出さん（RIT-94）
      expect(
        visibleSummaries([
          summaryRow(1, 1, 10, "a", true),
          summaryRow(1, 11, 20, "b"),
          summaryRow(2, 1, 20, "ab", true),
        ]).map((entry) => entry.text),
      ).toEqual(["b"]);
    });
  });

  // RIT-70: 塊ごとの品質判定と書き直しの結合。
  describe("塊ごとの判定と書き直し（RIT-70）", () => {
    const turnMetaOf = (events: TurnEvent[]) =>
      events.find(
        (event): event is Extract<TurnEvent, { type: "turn-meta" }> => event.type === "turn-meta",
      );

    const instructionOfCall = (spy: ReturnType<typeof vi.spyOn>, index: number): string => {
      const messages = spy.mock.calls[index]?.[0] as BaseMessage[];
      return String(messages.at(-1)?.content);
    };

    test("G-1: 写しの塊が書き直しで通ると seq 0・1・2 が配られ turn-meta は droppedChunks=0/regeneratedChunks=1", async () => {
      const store = createMemoryTurnStore();
      const ok0 = "<action>窓の外で雨が強くなり、部屋の灯りが一度だけ揺れた。</action>";
      const ok2 = "<dialogue>「……ねえ、聞こえてる？」</dialogue>";
      const regen = "彼女が毛布を引き上げて、露わだった肩をそっと隠した。";
      const model = new FakeListChatModel({
        responses: [`${ok0}\n\n${EXEMPLAR_COPY}\n\n${ok2}`, regen],
      });
      const graph = createTurnGraph({ model, store, extendBelowRatio: 0 });
      const events: TurnEvent[] = [];
      for await (const event of runTurn(
        graph,
        { conversationId: "conv-g1", userText: "一回目", character, phase: "climax" },
        "conv-g1",
      )) {
        events.push(event);
      }
      expect(events.filter(isChunkEvent).map((event) => event.seq)).toEqual([0, 1, 2]);
      expect(events.filter((event) => event.type === "dropped")).toHaveLength(0);
      expect(turnMetaOf(events)).toMatchObject({ droppedChunks: 0, regeneratedChunks: 1 });
    });

    test("G-2/G-7: 書き直しても写しの塊は dropped になり turn-meta は droppedChunks=1/regeneratedChunks=1", async () => {
      const store = createMemoryTurnStore();
      const ok0 = "<action>窓の外で雨が強くなり、部屋の灯りが一度だけ揺れた。</action>";
      const ok2 = "<dialogue>「……ねえ、聞こえてる？」</dialogue>";
      // 書き直しの結果も同じ写し → 2 回目の判定も repetition で落ちる。
      const model = new FakeListChatModel({
        responses: [`${ok0}\n\n${EXEMPLAR_COPY}\n\n${ok2}`, EXEMPLAR_COPY],
      });
      const graph = createTurnGraph({ model, store, extendBelowRatio: 0 });
      const events: TurnEvent[] = [];
      for await (const event of runTurn(
        graph,
        { conversationId: "conv-g2", userText: "一回目", character, phase: "climax" },
        "conv-g2",
      )) {
        events.push(event);
      }
      expect(events.filter(isChunkEvent).map((event) => event.seq)).toEqual([0, 2]);
      expect(events.filter((event) => event.type === "dropped")).toMatchObject([
        { seq: 1, reasons: ["repetition"], attempt: 2 },
      ]);
      expect(turnMetaOf(events)).toMatchObject({ droppedChunks: 1, regeneratedChunks: 1 });
      const loaded = await store.load("conv-g2");
      const assistant = loaded.history.find((m) => m.role === "assistant");
      // 落ちた塊（お手本の写し）は保存される本文へ混ざらん。
      expect(assistant?.content).not.toContain(EXEMPLAR_COPY);
    });

    test("G-3: 閉じていない <dialogue> の塊は、書き直しの頼み方に format の行が入り「新しい出来事」行は入らん", async () => {
      const store = createMemoryTurnStore();
      const ok0 = "<action>窓の外で雨が強くなり、部屋の灯りが一度だけ揺れた。</action>";
      const ok2 = "彼女が毛布を引き上げて、露わだった肩をそっと隠した。";
      const regen = "雨脚が強まり、窓ガラスが細かく震え始めた。";
      const model = new FakeListChatModel({
        responses: [`${ok0}\n\n<dialogue>閉じていない台詞\n\n${ok2}`, regen],
      });
      const invokeSpy = vi.spyOn(model, "invoke");
      const graph = createTurnGraph({ model, store, extendBelowRatio: 0 });
      await drain(
        runTurn(graph, { conversationId: "conv-g3", userText: "一回目", character }, "conv-g3"),
      );
      expect(invokeSpy).toHaveBeenCalledTimes(1);
      const instruction = instructionOfCall(invokeSpy, 0);
      expect(instruction).toContain(
        "タグは <action>・<dialogue>・<inner> だけを使い、開いたら閉じる。",
      );
      expect(instruction).not.toContain("新しい出来事");
      expect(instruction).toContain("次の段落だけ書き直す。");
    });

    test("G-4: シートに無い一人称の塊は、頼み方に「一人称は「わたし」だけを使う。「俺」は使わん。」が入る", async () => {
      const store = createMemoryTurnStore();
      const ok0 = "<action>窓の外で雨が強くなり、部屋の灯りが一度だけ揺れた。</action>";
      const ok2 = "<dialogue>「……ねえ、聞こえてる？」</dialogue>";
      const regen = "彼女が毛布を引き上げて、露わだった肩をそっと隠した。";
      const model = new FakeListChatModel({
        responses: [`${ok0}\n\n<action>俺は彼女の手を取る</action>\n\n${ok2}`, regen],
      });
      const invokeSpy = vi.spyOn(model, "invoke");
      const graph = createTurnGraph({ model, store, extendBelowRatio: 0 });
      await drain(
        runTurn(graph, { conversationId: "conv-g4", userText: "一回目", character }, "conv-g4"),
      );
      expect(invokeSpy).toHaveBeenCalledTimes(1);
      expect(instructionOfCall(invokeSpy, 0)).toContain(
        "一人称は「わたし」だけを使う。「俺」は使わん。",
      );
    });

    test("G-5: 空の塊は、頼み方に「空にせず、この段落を書く。」が入る", async () => {
      const store = createMemoryTurnStore();
      const ok0 = "<action>窓の外で雨が強くなり、部屋の灯りが一度だけ揺れた。</action>";
      const ok2 = "<dialogue>「……ねえ、聞こえてる？」</dialogue>";
      const regen = "彼女が毛布を引き上げて、露わだった肩をそっと隠した。";
      const model = new FakeListChatModel({
        responses: [`${ok0}\n\n<action>   </action>\n\n${ok2}`, regen],
      });
      const invokeSpy = vi.spyOn(model, "invoke");
      const graph = createTurnGraph({ model, store, extendBelowRatio: 0 });
      await drain(
        runTurn(graph, { conversationId: "conv-g5", userText: "一回目", character }, "conv-g5"),
      );
      expect(invokeSpy).toHaveBeenCalledTimes(1);
      expect(instructionOfCall(invokeSpy, 0)).toContain("空にせず、この段落を書く。");
    });

    test("G-6: 落ちた塊は比べる相手に入らん（seq 1 が落ちても、それに似た seq 2 は通る）", async () => {
      const store = createMemoryTurnStore();
      const ok0 = "<action>朝の光がカーテンの隙間から差し込んでいる。</action>";
      // seq 1: 閉じていない dialogue（format で落ちる。書き直しも閉じんまま → attempt 2 で dropped）。
      const ng1 = "<dialogue>風が吹いて窓が鳴った、彼女は目を閉じた";
      // seq 2: seq 1 とほぼ同じ文。落ちた seq 1 と比べなければ他の相手とは重ならず通る。
      const ok2 = "風が吹いて窓が鳴った、彼女は目を閉じた。";
      const model = new FakeListChatModel({
        responses: [`${ok0}\n\n${ng1}\n\n${ok2}`, "<dialogue>直らんかった風の文"],
      });
      const graph = createTurnGraph({ model, store, extendBelowRatio: 0 });
      const events: TurnEvent[] = [];
      for await (const event of runTurn(
        graph,
        { conversationId: "conv-g6", userText: "一回目", character },
        "conv-g6",
      )) {
        events.push(event);
      }
      expect(events.filter(isChunkEvent).map((event) => event.seq)).toEqual([0, 2]);
      expect(events.filter((event) => event.type === "dropped")).toMatchObject([
        { seq: 1, reasons: ["format"], attempt: 2 },
      ]);
    });

    test("G-6b: 書き直しの「ここまでの本文:」には判定を通った塊だけが入り、落ちた塊の本文（どの版も）は入らん", async () => {
      const store = createMemoryTurnStore();
      const ok0 = "<action>朝の光がカーテンの隙間から差し込んでいる。</action>";
      const ng1 = "<dialogue>壊れた一つ目の段落";
      const ng1Regen = "<dialogue>直らんかった一つ目の段落";
      const ng2 = "<dialogue>壊れた二つ目の段落";
      const ng2Regen = "雨脚が強まり、窓ガラスが細かく震え始めた。";
      const model = new FakeListChatModel({
        responses: [`${ok0}\n\n${ng1}\n\n${ng2}`, ng1Regen, ng2Regen],
      });
      const invokeSpy = vi.spyOn(model, "invoke");
      const graph = createTurnGraph({ model, store, extendBelowRatio: 0 });
      const events: TurnEvent[] = [];
      for await (const event of runTurn(
        graph,
        { conversationId: "conv-g6b", userText: "一回目", character },
        "conv-g6b",
      )) {
        events.push(event);
      }
      // seq 1 は 2 回落ちて dropped、seq 2 は書き直しで通る。
      expect(invokeSpy).toHaveBeenCalledTimes(2);
      const instruction = instructionOfCall(invokeSpy, 1);
      const before = instruction.split("ここまでの本文:")[1] ?? "";
      expect(before).toContain("朝の光がカーテンの隙間から差し込んでいる");
      expect(before).not.toContain("壊れた一つ目の段落");
      expect(before).not.toContain("直らんかった一つ目の段落");
      expect(events.filter((event) => event.type === "dropped")).toMatchObject([
        { seq: 1, attempt: 2 },
      ]);
    });

    test("G-8: 全部の塊が落ちたターンは error で終わり、配れる塊が 1 つも出ん", async () => {
      const store = createMemoryTurnStore();
      const model = new FakeListChatModel({
        responses: [`${EXEMPLAR_COPY}\n\n${EXEMPLAR_COPY}`, EXEMPLAR_COPY, EXEMPLAR_COPY],
      });
      const graph = createTurnGraph({ model, store, extendBelowRatio: 0 });
      const events: TurnEvent[] = [];
      for await (const event of runTurn(
        graph,
        { conversationId: "conv-g8", userText: "一回目", character, phase: "climax" },
        "conv-g8",
      )) {
        events.push(event);
      }
      expect(events.filter(isChunkEvent)).toHaveLength(0);
      expect(events.find((event) => event.type === "error")).toMatchObject({
        message: "全塊が判定で落ちた（配れる本文が無い）",
      });
      expect(turnMetaOf(events)).toMatchObject({ droppedChunks: 2 });
    });

    test("書き直しはターン全体で 3 回まで（4 つ目の落ちた塊は書き直さず落とす）", async () => {
      const store = createMemoryTurnStore();
      const bad = "<dialogue>閉じていない段落";
      const ok0 = "<action>朝の光がカーテンの隙間から差し込んでいる。</action>";
      // 4 つの壊れた塊を混ぜる。書き直しは 3 回で止まり、4 つ目は呼ばれずに落ちる。
      const model = new FakeListChatModel({
        responses: [
          `${ok0}\n\n${bad}1\n\n${bad}2\n\n${bad}3\n\n${bad}4`,
          "<dialogue>直らんかった一",
          "<dialogue>直らんかった二",
          "<dialogue>直らんかった三",
        ],
      });
      const invokeSpy = vi.spyOn(model, "invoke");
      const graph = createTurnGraph({ model, store, extendBelowRatio: 0 });
      const events: TurnEvent[] = [];
      for await (const event of runTurn(
        graph,
        { conversationId: "conv-g7b", userText: "一回目", character },
        "conv-g7b",
      )) {
        events.push(event);
      }
      expect(invokeSpy).toHaveBeenCalledTimes(3);
      expect(events.filter((event) => event.type === "dropped")).toHaveLength(4);
      expect(turnMetaOf(events)).toMatchObject({ droppedChunks: 4, regeneratedChunks: 3 });
      expect(events.filter(isChunkEvent).map((event) => event.seq)).toEqual([0]);
    });

    test("G-9: 書き直しのモデルが返事をしない時は 30 秒で打ち切り、その塊を落として残りを配る", async () => {
      vi.useFakeTimers();
      try {
        const store = createMemoryTurnStore();
        const ok0 = "<action>窓の外で雨が強くなり、部屋の灯りが一度だけ揺れた。</action>";
        // seq 2 はタグ無しの地の文にする。閉じとらん <dialogue> の直後に整った
        // <dialogue> を置くと、splitChunks が非貪欲マッチで 1 塊に併合してしまう。
        const ok2 = "彼女が毛布を引き上げて、露わだった肩をそっと隠した。";
        const ng1 = "<dialogue>閉じていない段落";
        let abortedAfterMs = -1;
        const started = Date.now();
        // 書き直しの invoke だけぶら下がるモデル。合図の中断で投げる。
        class HangingRegenModel extends FakeListChatModel {
          override async invoke(
            _input: BaseLanguageModelInput,
            options?: BaseChatModelCallOptions,
          ): Promise<AIMessageChunk> {
            return new Promise<AIMessageChunk>((_resolve, reject) => {
              options?.signal?.addEventListener("abort", () => {
                abortedAfterMs = Date.now() - started;
                reject(options?.signal?.reason ?? new Error("aborted"));
              });
            });
          }
        }
        const model = new HangingRegenModel({
          responses: [`${ok0}\n\n${ng1}\n\n${ok2}`],
        });
        const graph = createTurnGraph({ model, store, extendBelowRatio: 0 });
        const events: TurnEvent[] = [];
        const finished = (async () => {
          for await (const event of runTurn(
            graph,
            { conversationId: "conv-g9", userText: "一回目", character },
            "conv-g9",
          )) {
            events.push(event);
          }
        })();
        await vi.advanceTimersByTimeAsync(30_000);
        await finished;
        expect(abortedAfterMs).toBe(30_000);
        // 締切で切れた書き直しは空文 → empty で落ち、次の塊は配られる。
        expect(events.filter((event) => event.type === "dropped")).toMatchObject([
          { seq: 1, reasons: ["empty"], attempt: 2 },
        ]);
        expect(events.filter(isChunkEvent).map((event) => event.seq)).toEqual([0, 2]);
        expect(events.at(-1)?.type).toBe("done");
      } finally {
        vi.useRealTimers();
      }
    });

    test.each([
      ["120 秒経過後（残り 0）", 120_000],
      ["残り 4999 ミリ秒", 115_001],
    ])(
      "G-10/G-10b: ターンの締切の残りが 5000 ミリ秒未満なら書き直しのモデルを呼ばん（%s）",
      async (_label, elapsedMs) => {
        const store = createMemoryTurnStore();
        let nowValue = 1_000_000;
        const ok0 = "<action>窓の外で雨が強くなり、部屋の灯りが一度だけ揺れた。</action>";
        // seq 2 はタグ無しの地の文にする。閉じとらん <dialogue> の直後に整った
        // <dialogue> を置くと、splitChunks が非貪欲マッチで 1 塊に併合してしまう。
        const ok2 = "彼女が毛布を引き上げて、露わだった肩をそっと隠した。";
        const ng1 = "<dialogue>閉じていない段落";
        const model = new FakeListChatModel({
          responses: [`${ok0}\n\n${ng1}\n\n${ok2}`],
        });
        // 生成に時間が掛かった振る舞い: stream が終わる時点で時計を進める。
        const originalStream = model.stream.bind(model);
        vi.spyOn(model, "stream").mockImplementation(async (input, options) => {
          nowValue += elapsedMs;
          return originalStream(input, options);
        });
        const invokeSpy = vi.spyOn(model, "invoke");
        const graph = createTurnGraph({
          model,
          store,
          extendBelowRatio: 0,
          now: () => nowValue,
        });
        const events: TurnEvent[] = [];
        for await (const event of runTurn(
          graph,
          { conversationId: "conv-g10", userText: "一回目", character },
          "conv-g10",
        )) {
          events.push(event);
        }
        expect(invokeSpy).not.toHaveBeenCalled();
        expect(events.filter((event) => event.type === "dropped")).toMatchObject([
          { seq: 1, reasons: ["format"], attempt: 1 },
        ]);
        expect(events.filter(isChunkEvent).map((event) => event.seq)).toEqual([0, 2]);
      },
    );

    test("G-10b: 残りがちょうど 5000 ミリ秒なら、締切 5000 ミリ秒で書き直しが呼ばれる", async () => {
      vi.useFakeTimers();
      try {
        const store = createMemoryTurnStore();
        let nowValue = 1_000_000;
        const ok0 = "<action>窓の外で雨が強くなり、部屋の灯りが一度だけ揺れた。</action>";
        // seq 2 はタグ無しの地の文にする。閉じとらん <dialogue> の直後に整った
        // <dialogue> を置くと、splitChunks が非貪欲マッチで 1 塊に併合してしまう。
        const ok2 = "彼女が毛布を引き上げて、露わだった肩をそっと隠した。";
        const ng1 = "<dialogue>閉じていない段落";
        let abortedAfterMs = -1;
        const started = Date.now();
        class HangingRegenModel extends FakeListChatModel {
          override async invoke(
            _input: BaseLanguageModelInput,
            options?: BaseChatModelCallOptions,
          ): Promise<AIMessageChunk> {
            return new Promise<AIMessageChunk>((_resolve, reject) => {
              options?.signal?.addEventListener("abort", () => {
                abortedAfterMs = Date.now() - started;
                reject(options?.signal?.reason ?? new Error("aborted"));
              });
            });
          }
        }
        const model = new HangingRegenModel({
          responses: [`${ok0}\n\n${ng1}\n\n${ok2}`],
        });
        // 生成に 115 秒掛かった → 残り 5000 ミリ秒。
        const originalStream = model.stream.bind(model);
        vi.spyOn(model, "stream").mockImplementation(async (input, options) => {
          nowValue += 115_000;
          return originalStream(input, options);
        });
        const invokeSpy = vi.spyOn(model, "invoke");
        const graph = createTurnGraph({
          model,
          store,
          extendBelowRatio: 0,
          now: () => nowValue,
        });
        const events: TurnEvent[] = [];
        const finished = (async () => {
          for await (const event of runTurn(
            graph,
            { conversationId: "conv-g10b", userText: "一回目", character },
            "conv-g10b",
          )) {
            events.push(event);
          }
        })();
        await vi.advanceTimersByTimeAsync(5_000);
        await finished;
        // min(30000, 5000) = 5000 ミリ秒で打ち切られる。
        expect(invokeSpy).toHaveBeenCalledTimes(1);
        expect(abortedAfterMs).toBe(5_000);
        expect(events.filter((event) => event.type === "dropped")).toMatchObject([
          { seq: 1, reasons: ["empty"], attempt: 2 },
        ]);
      } finally {
        vi.useRealTimers();
      }
    });

    test("G-11: 書き直しの頼み方の全パターンに合意・同意・セーフワード・境界・配慮・倫理が含まれん", () => {
      const voice = { firstPerson: ["わたし"], secondPerson: ["あなた"], endings: [], tics: [] };
      const baseChecks: JudgeResult["checks"] = {
        ngram: { ok: true, ratio: 0, matchedPhrases: [], exactRepeat: false },
        nearDuplicate: { ok: true, matches: [] },
        voice: { ok: true },
        format: { ok: true },
        empty: { ok: true },
      };
      const judgeOf = (
        reasons: JudgeResult["reasons"],
        checks: Partial<JudgeResult["checks"]>,
      ): JudgeResult => ({
        ok: false,
        reasons,
        warnings: [],
        checks: { ...baseChecks, ...checks },
      });
      const allLines = [
        // repetition（名指しあり・無しの両パターン）
        regenReasonLines(
          judgeOf(["repetition"], {
            ngram: { ok: false, ratio: 0.9, matchedPhrases: ["同じ句"], exactRepeat: true },
          }),
          voice,
          "テスト子",
        ),
        regenReasonLines(
          judgeOf(["repetition"], {
            ngram: { ok: false, ratio: 0.9, matchedPhrases: [], exactRepeat: false },
          }),
          voice,
          "テスト子",
        ),
        // voice 3 パターン
        regenReasonLines(
          judgeOf(["voice"], { voice: { ok: false, forbiddenPronoun: "俺" } }),
          voice,
          "テスト子",
        ),
        regenReasonLines(
          judgeOf(["voice"], { voice: { ok: false, forbiddenAddress: "きみ" } }),
          voice,
          "テスト子",
        ),
        regenReasonLines(
          judgeOf(["voice"], { voice: { ok: false, thirdPersonSelf: "テスト子は" } }),
          voice,
          "テスト子",
        ),
        // format・empty
        regenReasonLines(
          judgeOf(["format"], { format: { ok: false, reason: "閉じられてへんタグ" } }),
          voice,
          "テスト子",
        ),
        regenReasonLines(judgeOf(["empty"], { empty: { ok: false } }), voice, "テスト子"),
        // 複合理由（全行が一度に並ぶ形）
        regenReasonLines(
          judgeOf(["repetition", "voice", "format", "empty"], {
            ngram: { ok: false, ratio: 0.9, matchedPhrases: ["同じ句"], exactRepeat: true },
            voice: { ok: false, forbiddenPronoun: "俺", forbiddenAddress: "きみ" },
            format: { ok: false, reason: "閉じられてへんタグ" },
            empty: { ok: false },
          }),
          voice,
          "テスト子",
        ),
      ]
        .flat()
        .join("\n");
      for (const banned of ["合意", "同意", "セーフワード", "境界", "配慮", "倫理"]) {
        expect(allLines).not.toContain(banned);
      }
      // 表の各行が実際に組めること（頼み方が空で終わらん）。
      expect(allLines).toContain("一人称は「わたし」だけを使う。「俺」は使わん。");
      expect(allLines).toContain("相手の呼び方は「あなた」だけを使う。「きみ」は使わん。");
      expect(allLines).toContain("地の文で自分の名前「テスト子」を主語にせん。自分の目から書く。");
      expect(allLines).toContain("開いたら閉じる");
      expect(allLines).toContain("空にせず、この段落を書く。");
      expect(allLines).toContain("新しい出来事か動作を一つだけ書け");
    });

    test("G-11b: キャラ専用の呼び方がある時、二人称違反の書き直しはその呼び方を指す", () => {
      const voice = {
        firstPerson: ["わたし"],
        secondPerson: ["あなた"],
        endings: [],
        tics: [],
        userCallName: "先輩",
      };
      const judge: JudgeResult = {
        ok: false,
        reasons: ["voice"],
        warnings: [],
        checks: {
          ngram: { ok: true, ratio: 0, matchedPhrases: [], exactRepeat: false },
          nearDuplicate: { ok: true, matches: [] },
          voice: { ok: false, forbiddenAddress: "お前" },
          format: { ok: true },
          empty: { ok: true },
        },
      };
      const lines = regenReasonLines(judge, voice, "テスト子").join("\n");
      expect(lines).toContain("相手の呼び方は「先輩」を使う。「お前」は使わん。");
      expect(lines).not.toContain("「あなた」だけを使う");
    });

    test("G-11c: 禁止語が呼び方の一部（太郎君の「君」）なら、呼び方の中以外での禁止にする", () => {
      const voice = {
        firstPerson: ["わたし"],
        secondPerson: ["あなた"],
        endings: [],
        tics: [],
        userCallName: "太郎君",
      };
      const judge: JudgeResult = {
        ok: false,
        reasons: ["voice"],
        warnings: [],
        checks: {
          ngram: { ok: true, ratio: 0, matchedPhrases: [], exactRepeat: false },
          nearDuplicate: { ok: true, matches: [] },
          voice: { ok: false, forbiddenAddress: "君" },
          format: { ok: true },
          empty: { ok: true },
        },
      };
      expect(regenReasonLines(judge, voice, "テスト子").join("\n")).toContain(
        "相手の呼び方は「太郎君」を使う。「君」は「太郎君」の中以外では使わん。",
      );
    });

    test("G-11d: tone の書き直しの頼み方は性格・態度にも触れる (#459)", () => {
      const voice = { firstPerson: ["わたし"], secondPerson: ["あなた"], endings: [], tics: [] };
      const judge: JudgeResult = {
        ok: false,
        reasons: ["tone"],
        warnings: [],
        checks: {
          ngram: { ok: true, ratio: 0, matchedPhrases: [], exactRepeat: false },
          nearDuplicate: { ok: true, matches: [] },
          voice: { ok: true },
          format: { ok: true },
          empty: { ok: true },
          tone: { ok: false, score: 0.3, confidence: 0.9, inputTokens: 200 },
        },
      };
      const lines = regenReasonLines(judge, voice, "テスト子").join("\n");
      // clef-2 が落とすのは態度のずれ（内気なキャラの高飛車な台詞など）が中心なので、
      // 語尾・一人称だけでなく性格・態度へ触れる行でないと書き直しが当たらん。
      expect(lines).toContain("性格・態度");
      expect(lines).toContain("語尾・一人称");
    });

    test("G-12: 記録（console）に塊の本文が出ない", async () => {
      const store = createMemoryTurnStore();
      const secretBody = "画面に出さん落ちた塊の本文そのもの";
      const model = new FakeListChatModel({
        responses: [`<dialogue>${secretBody}`, `<dialogue>${secretBody}`],
      });
      const consoleSpies = [
        vi.spyOn(console, "log"),
        vi.spyOn(console, "info"),
        vi.spyOn(console, "warn"),
        vi.spyOn(console, "error"),
        vi.spyOn(console, "debug"),
      ];
      try {
        await drain(
          runTurn(
            createTurnGraph({ model, store, extendBelowRatio: 0 }),
            { conversationId: "conv-g12", userText: "一回目", character },
            "conv-g12",
          ),
        );
        for (const spy of consoleSpies) {
          for (const call of spy.mock.calls) {
            expect(JSON.stringify(call)).not.toContain(secretBody);
          }
        }
      } finally {
        for (const spy of consoleSpies) spy.mockRestore();
      }
    });

    test("G-13: 書き直しのモデルが例外を投げても、その塊だけを落として残りは配られる", async () => {
      const store = createMemoryTurnStore();
      const ok0 = "<action>窓の外で雨が強くなり、部屋の灯りが一度だけ揺れた。</action>";
      // seq 2 はタグ無しの地の文にする。閉じとらん <dialogue> の直後に整った
      // <dialogue> を置くと、splitChunks が非貪欲マッチで 1 塊に併合してしまう。
      const ok2 = "彼女が毛布を引き上げて、露わだった肩をそっと隠した。";
      const ng1 = "<dialogue>閉じていない段落";
      class ThrowingRegenModel extends FakeListChatModel {
        override async invoke(
          _input: BaseLanguageModelInput,
          _options?: BaseChatModelCallOptions,
        ): Promise<AIMessageChunk> {
          throw new Error("network");
        }
      }
      const model = new ThrowingRegenModel({
        responses: [`${ok0}\n\n${ng1}\n\n${ok2}`],
      });
      const graph = createTurnGraph({ model, store, extendBelowRatio: 0 });
      const events: TurnEvent[] = [];
      for await (const event of runTurn(
        graph,
        { conversationId: "conv-g13", userText: "一回目", character },
        "conv-g13",
      )) {
        events.push(event);
      }
      // 例外の書き直しは空文扱い → empty でその塊だけ落ちる。
      expect(events.filter((event) => event.type === "dropped")).toMatchObject([
        { seq: 1, reasons: ["empty"], attempt: 2 },
      ]);
      expect(events.filter(isChunkEvent).map((event) => event.seq)).toEqual([0, 2]);
      expect(events.at(-1)?.type).toBe("done");
    });

    test("G-14: 書き直しの最中に外の合図が中断したら例外が外まで届き、保存も残りの配信もせん", async () => {
      const store = createMemoryTurnStore();
      const saveSpy = vi.spyOn(store, "saveTurn");
      const outer = new AbortController();
      const ok0 = "<action>窓の外で雨が強くなり、部屋の灯りが一度だけ揺れた。</action>";
      // seq 2 はタグ無しの地の文にする。閉じとらん <dialogue> の直後に整った
      // <dialogue> を置くと、splitChunks が非貪欲マッチで 1 塊に併合してしまう。
      const ok2 = "彼女が毛布を引き上げて、露わだった肩をそっと隠した。";
      const ng1 = "<dialogue>閉じていない段落";
      // 合図を受けるモデル: 書き直しの呼び出しの中で外の合図を中断し、AbortError を投げる。
      // abortOnInvoke=false なら合図と関係ない失敗（鍵・通信）を真似て対照群に使う。
      class AbortAwareRegenModel extends FakeListChatModel {
        private readonly controller: AbortController;
        private readonly abortOnInvoke: boolean;
        constructor(responses: string[], controller: AbortController, abortOnInvoke: boolean) {
          super({ responses });
          this.controller = controller;
          this.abortOnInvoke = abortOnInvoke;
        }
        override async invoke(
          _input: BaseLanguageModelInput,
          options?: BaseChatModelCallOptions,
        ): Promise<AIMessageChunk> {
          if (!this.abortOnInvoke) throw new Error("network");
          this.controller.abort();
          return new Promise<AIMessageChunk>((_resolve, reject) => {
            options?.signal?.addEventListener("abort", () =>
              reject(new DOMException("The operation was aborted.", "AbortError")),
            );
            // 合図が既に効いとる場合も AbortError を投げる。
            if (options?.signal?.aborted)
              reject(new DOMException("The operation was aborted.", "AbortError"));
          });
        }
      }
      const model = new AbortAwareRegenModel([`${ok0}\n\n${ng1}\n\n${ok2}`], outer, true);
      const graph = createTurnGraph({ model, store, extendBelowRatio: 0 });
      const events: TurnEvent[] = [];
      await expect(
        (async () => {
          for await (const event of runTurn(
            graph,
            {
              conversationId: "conv-g14",
              userText: "一回目",
              character,
              signal: outer.signal,
            },
            "conv-g14",
          )) {
            events.push(event);
          }
        })(),
      ).rejects.toThrow();
      // 止めたターンは判定・配信・保存を続けない。
      expect(saveSpy).not.toHaveBeenCalled();
      expect(events.some((event) => event.type === "done")).toBe(false);
      expect(events.some((event) => event.type === "chunk" && event.seq === 2)).toBe(false);

      // 対照: 同じ偽のモデルで合図を中断せん時は、その塊だけを落として残りを配る（G-13 と同じ）。
      const calmStore = createMemoryTurnStore();
      const calmOuter = new AbortController();
      const calmModel = new AbortAwareRegenModel([`${ok0}\n\n${ng1}\n\n${ok2}`], calmOuter, false);
      const calmGraph = createTurnGraph({
        model: calmModel,
        store: calmStore,
        extendBelowRatio: 0,
      });
      const calmEvents: TurnEvent[] = [];
      for await (const event of runTurn(
        calmGraph,
        {
          conversationId: "conv-g14-calm",
          userText: "一回目",
          character,
          signal: calmOuter.signal,
        },
        "conv-g14-calm",
      )) {
        calmEvents.push(event);
      }
      expect(calmEvents.filter((event) => event.type === "dropped")).toMatchObject([
        { seq: 1, reasons: ["empty"], attempt: 2 },
      ]);
      expect(calmEvents.filter(isChunkEvent).map((event) => event.seq)).toEqual([0, 2]);
      expect(calmEvents.at(-1)?.type).toBe("done");
    });
  });

  describe("塊ごとの間と送出時刻（RIT-67）", () => {
    test("E-1: chunk に gapMs（0・前の塊の見える字数×20）と emittedAt（エンジンの時計）が付く", async () => {
      const store = createMemoryTurnStore();
      // 見える字数 6・4・10 の塊 → gapMs は 0・120・80（タグの分は間に乗らん）。
      const model = new FakeListChatModel({
        responses: [
          "<response><action>小さく笑う。</action><dialogue>ねえねえ</dialogue><dialogue>こっち向いて、ほら。</dialogue></response>",
        ],
      });
      // 呼ぶたびに 1 進む偽の時計。生成や判定でも now() を読むので、値は呼び出し順になる。
      const ticks: number[] = [];
      const now = () => {
        const value = 1_794_000_000_000 + ticks.length;
        ticks.push(value);
        return value;
      };
      const graph = createTurnGraph({ model, store, extendBelowRatio: 0, now });
      const events: TurnEvent[] = [];
      for await (const event of runTurn(
        graph,
        { conversationId: "conv-r67e1", userText: "一回目", character },
        "conv-r67e1",
      )) {
        events.push(event);
      }
      const chunks = events.filter(isChunkEvent);
      expect(chunks.map((event) => event.seq)).toEqual([0, 1, 2]);
      expect(chunks.map((event) => event.gapMs)).toEqual([0, 120, 80]);
      const emittedAts = chunks.flatMap((event) =>
        event.emittedAt === undefined ? [] : [event.emittedAt],
      );
      // 全部の chunk に emittedAt が在り、値は偽の時計が返した時刻と一致する。
      expect(emittedAts).toHaveLength(3);
      expect(emittedAts.every((at) => ticks.includes(at))).toBe(true);
      for (let i = 1; i < emittedAts.length; i++) {
        expect(emittedAts[i]).toBeGreaterThanOrEqual(emittedAts[i - 1]);
      }
    });

    test("E-2: 落ちた塊は間の基準に入らん（seq 2 の gapMs は seq 0 の字数から決まる）", async () => {
      const store = createMemoryTurnStore();
      // seq 1 が seq 0 と同じ文で 2 回落ち → 配るのは seq 0・2。
      const ng =
        "<action>小さく笑う。</action><action>小さく笑う。</action><dialogue>こっち向いて、ほら。</dialogue>";
      const model = new FakeListChatModel({ responses: [ng, "<action>小さく笑う。</action>"] });
      const graph = createTurnGraph({ model, store, extendBelowRatio: 0 });
      const events: TurnEvent[] = [];
      for await (const event of runTurn(
        graph,
        { conversationId: "conv-r67e2", userText: "一回目", character },
        "conv-r67e2",
      )) {
        events.push(event);
      }
      expect(events.filter((event) => event.type === "dropped")).toMatchObject([
        { seq: 1, attempt: 2 },
      ]);
      const chunks = events.filter(isChunkEvent);
      expect(chunks.map((event) => event.seq)).toEqual([0, 2]);
      // seq 0 の見える字数 6 × 20 = 120（落ちた seq 1 の字数ではない）。
      expect(chunks.map((event) => event.gapMs)).toEqual([0, 120]);
    });

    test("E-3: 塊の本文を console へ出さん（NFR-3）", async () => {
      const store = createMemoryTurnStore();
      const marker = "内緒の吐息";
      const model = new FakeListChatModel({
        responses: [`<response><action>${marker}</action></response>`],
      });
      const spies = (["log", "info", "warn", "error", "debug"] as const).map((name) =>
        vi.spyOn(console, name).mockImplementation(() => undefined),
      );
      try {
        const graph = createTurnGraph({ model, store, extendBelowRatio: 0 });
        await drain(
          runTurn(
            graph,
            { conversationId: "conv-r67e3", userText: "一回目", character },
            "conv-r67e3",
          ),
        );
        for (const spy of spies) {
          for (const call of spy.mock.calls) {
            expect(call.map(String).join(" ")).not.toContain(marker);
          }
        }
      } finally {
        for (const spy of spies) spy.mockRestore();
      }
    });
  });
});
