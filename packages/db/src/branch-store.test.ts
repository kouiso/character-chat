// 戻した位置が会話の行に残り、続けた時と次の送信で消えることを手元の D1 で確かめる。
import { and, asc, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { characterTable } from "../../../src/schema/character";

import {
  activateBranch,
  clearRewoundFrom,
  restoreFromTurn,
  truncateFromTurn,
} from "./branch-store";
import { openLocalD1, type LocalD1 } from "./test/local-d1";
import { sourceOnActiveBranch } from "./memory-scope";
import { ConversationAccessError, createD1TurnStore, readDisplayHistoryPage } from "./turn-store";
import {
  v2ConversationTable,
  v2ConversationTombstoneTable,
  v2LedgerTable,
  v2MemorySourceTable,
  v2MemoryTable,
  v2MessageTable,
} from "./v2-schema";

describe("戻した位置", () => {
  let local: LocalD1;
  let characterId: string;
  const created: string[] = [];

  beforeAll(async () => {
    local = await openLocalD1();
    const [character] = await local.db
      .select({ id: characterTable.id })
      .from(characterTable)
      .orderBy(asc(characterTable.displayOrder), asc(characterTable.createdAt))
      .limit(1);
    if (!character) throw new Error("ローカル D1 に character が無い");
    characterId = character.id;
  });

  afterAll(async () => {
    for (const id of created) {
      await local.db.delete(v2MemoryTable).where(eq(v2MemoryTable.conversationId, id));
      await local.db.delete(v2LedgerTable).where(eq(v2LedgerTable.conversationId, id));
      await local.db
        .delete(v2ConversationTombstoneTable)
        .where(eq(v2ConversationTombstoneTable.id, id));
      await local.db.delete(v2MessageTable).where(eq(v2MessageTable.conversationId, id));
      await local.db.delete(v2ConversationTable).where(eq(v2ConversationTable.id, id));
    }
    await local.dispose();
  });

  const conversation = async () => {
    const id = `test-${crypto.randomUUID()}`;
    created.push(id);
    const now = Date.now();
    await local.db.insert(v2ConversationTable).values({
      id,
      userId: "vitest",
      characterId,
      threadId: id,
      promptVersion: "v0001",
      createdAt: now,
      updatedAt: now,
    });
    await local.db.insert(v2MessageTable).values(
      (["user", "assistant"] as const).map((role) => ({
        id: crypto.randomUUID(),
        conversationId: id,
        turn: 1,
        role,
        content: "本文",
        createdAt: now,
      })),
    );
    return id;
  };

  const rewoundFrom = async (id: string) =>
    (
      await readDisplayHistoryPage(
        local.db,
        { userId: "vitest", characterId, promptVersion: "v0001" },
        id,
      )
    ).rewoundFrom;

  it("戻すと残り、続けると消える", async () => {
    const id = await conversation();
    expect(await rewoundFrom(id)).toBeNull();
    await truncateFromTurn(local.db, id, 1);
    expect(await rewoundFrom(id)).toBe(1);
    await restoreFromTurn(local.db, id, 1);
    expect(await rewoundFrom(id)).toBeNull();
  });

  it("起こす発言が無くても、続けたら消える", async () => {
    const id = await conversation();
    await truncateFromTurn(local.db, id, 5);
    await restoreFromTurn(local.db, id, 5);
    expect(await rewoundFrom(id)).toBeNull();
  });

  it("次の送信を受け付けたら消える", async () => {
    const id = await conversation();
    await truncateFromTurn(local.db, id, 1);
    await clearRewoundFrom(local.db, id);
    expect(await rewoundFrom(id)).toBeNull();
  });

  const store = () => ({ userId: "vitest", characterId, promptVersion: "v0001" });

  // 表示中の行だけを「役割ターン:本文」で並べる。
  const shown = async (id: string) =>
    (await readDisplayHistoryPage(local.db, store(), id)).history.map(
      (row) => `${row.role[0]}${row.turn}:${row.content}`,
    );

  const addRow = async (
    id: string,
    turn: number,
    role: "user" | "assistant",
    content: string,
    extra: { branchNo?: number; active?: number } = {},
  ) => {
    const rowId = crypto.randomUUID();
    await local.db.insert(v2MessageTable).values({
      id: rowId,
      conversationId: id,
      turn,
      role,
      content,
      createdAt: Date.now(),
      ...extra,
    });
    return rowId;
  };

  const longConversation = async (turns: number) => {
    const id = await conversation();
    for (let turn = 2; turn <= turns; turn += 1) {
      await addRow(id, turn, "user", "本文");
      await addRow(id, turn, "assistant", "本文");
    }
    return id;
  };

  const send = (id: string, turn: number, text: string) =>
    createD1TurnStore(local.db, store()).saveTurn({
      conversationId: id,
      turn,
      userText: text,
      events: [],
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
    });

  it("保存した送信は、戻した位置を同じ書き込みで消す", async () => {
    const id = await longConversation(2);
    await truncateFromTurn(local.db, id, 2);
    await send(id, 2, "つづき");
    expect(await rewoundFrom(id)).toBeNull();
  });

  it("戻して送った後にもう一度戻して続けても、前の世界の行は起きない", async () => {
    const id = await longConversation(4);
    await truncateFromTurn(local.db, id, 3);
    await send(id, 3, "新しい3");
    const afterSend = await shown(id);
    await truncateFromTurn(local.db, id, 3);
    await restoreFromTurn(local.db, id, 3);
    expect(await shown(id)).toEqual(afterSend);
  });

  it("1つめの返事を選んで戻して続けると、選んでいた返事が戻る", async () => {
    const id = await longConversation(2);
    const second = await addRow(id, 2, "assistant", "2つめ", { branchNo: 1, active: 0 });
    await activateBranch(local.db, id, second);
    const [first] = await local.db
      .select({ id: v2MessageTable.id })
      .from(v2MessageTable)
      .where(
        and(
          eq(v2MessageTable.conversationId, id),
          eq(v2MessageTable.turn, 2),
          eq(v2MessageTable.role, "assistant"),
          eq(v2MessageTable.branchNo, 0),
        ),
      );
    await activateBranch(local.db, id, first!.id);
    const before = await shown(id);
    await truncateFromTurn(local.db, id, 2);
    await restoreFromTurn(local.db, id, 2);
    expect(await shown(id)).toEqual(before);
  });

  it("戻す操作を重ねても、続けると全部戻る", async () => {
    const id = await longConversation(4);
    const before = await shown(id);
    await truncateFromTurn(local.db, id, 4);
    await truncateFromTurn(local.db, id, 4);
    await truncateFromTurn(local.db, id, 2);
    await restoreFromTurn(local.db, id, 2);
    expect(await shown(id)).toEqual(before);
  });

  it("戻している間に足された行があっても、続けると戻す前の表示になる", async () => {
    const id = await longConversation(3);
    const before = await shown(id);
    await truncateFromTurn(local.db, id, 3);
    await addRow(id, 3, "assistant", "画像", { branchNo: 1 });
    await restoreFromTurn(local.db, id, 3);
    expect(await shown(id)).toEqual(before);
  });

  it("戻して眠った発言から取った記憶は読まない", async () => {
    const id = await longConversation(2);
    const sourceId = await addRow(id, 3, "user", "記憶の元");
    const memoryId = crypto.randomUUID();
    await local.db.insert(v2MemoryTable).values({
      id: memoryId,
      conversationId: id,
      kind: "fact",
      content: "本文",
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
    await local.db
      .insert(v2MemorySourceTable)
      .values({ memoryId, sourceMessageId: sourceId, sourceContentHash: "h", importance: 1 });
    const readable = () =>
      local.db
        .select({ id: v2MemoryTable.id })
        .from(v2MemoryTable)
        .where(and(eq(v2MemoryTable.id, memoryId), sourceOnActiveBranch));
    expect(await readable()).toHaveLength(1);
    await truncateFromTurn(local.db, id, 3);
    expect(await readable()).toHaveLength(0);
  });

  it("別の会話の行は切り替えない", async () => {
    const mine = await conversation();
    const other = await conversation();
    const target = await addRow(other, 1, "assistant", "別の返事", { branchNo: 1, active: 0 });
    const before = await shown(other);
    expect(await activateBranch(local.db, mine, target)).toBe("not-found");
    expect(await shown(other)).toEqual(before);
  });

  it("消した会話の履歴は読めない", async () => {
    const id = `test-${crypto.randomUUID()}`;
    created.push(id);
    await local.db.insert(v2ConversationTombstoneTable).values({ id, createdAt: Date.now() });
    await expect(readDisplayHistoryPage(local.db, store(), id)).rejects.toThrow(
      ConversationAccessError,
    );
  });

  it("まだ無い会話の履歴は空で返る", async () => {
    const page = await readDisplayHistoryPage(local.db, store(), `test-${crypto.randomUUID()}`);
    expect(page).toMatchObject({ turn: 1, history: [] });
  });
});
