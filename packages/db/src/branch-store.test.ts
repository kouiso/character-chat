// 戻した位置が会話の行に残り、続けた時と次の送信で消えることを手元の D1 で確かめる。
import { asc, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { characterTable } from "../../../src/schema/character";

import { clearRewoundFrom, restoreFromTurn, truncateFromTurn } from "./branch-store";
import { openLocalD1, type LocalD1 } from "./test/local-d1";
import { readDisplayHistoryPage } from "./turn-store";
import { v2ConversationTable, v2MessageTable } from "./v2-schema";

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
});
