// @vitest-environment node
import { createDb, readForeshadowPromptContext } from "@v2/db";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { openLocalD1, type LocalD1 } from "../../../../packages/db/src/test/local-d1";

const mocks = vi.hoisted(() => ({ d1: undefined as D1Database | undefined }));

vi.mock("./platform", () => ({
  getPlatform: vi.fn(async () => ({ env: { DB: mocks.d1 } })),
}));

const { handleConversationForeshadowAction, handleConversationForeshadowList } =
  await import("./api-conversation-foreshadow");
const { LOCAL_USER_ID } = await import("./identity");

const post = (body: unknown) =>
  new Request("https://example.com/api/chat/c/foreshadows", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
const list = (conversationId: string) =>
  new Request(
    `https://example.com/api/chat/c/foreshadows?conversationId=${encodeURIComponent(conversationId)}`,
  );

const listBodySchema = z.object({
  foreshadows: z.array(
    z.object({
      id: z.string(),
      reveal: z.string().nullable(),
      unlockedTurn: z.number().nullable(),
      unlockedBy: z.enum(["model", "manual"]).nullable(),
    }),
  ),
});

describe("会話の伏線 API", () => {
  let local: LocalD1;
  let storyId: string;
  let conversationId: string;
  let characterId: string;

  beforeEach(async () => {
    local = await openLocalD1();
    mocks.d1 = local.d1;
    storyId = `fs-chat-story-${crypto.randomUUID()}`;
    conversationId = `fs-chat-conv-${crypto.randomUUID()}`;
    characterId = `fs-chat-char-${crypto.randomUUID()}`;
    const now = Date.now();
    await local.d1
      .prepare("INSERT OR IGNORE INTO user (id, email, created_at) VALUES (?, ?, ?)")
      .bind(LOCAL_USER_ID, `${LOCAL_USER_ID}@test`, now)
      .run();
    await local.d1
      .prepare(
        "INSERT INTO character (id, user_id, name, system_prompt, greeting, tags, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .bind(characterId, LOCAL_USER_ID, characterId, "test", "hi", "[]", now)
      .run();
    await local.d1
      .prepare(
        "INSERT INTO v2_story (id, user_id, character_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .bind(storyId, LOCAL_USER_ID, characterId, "t", now, now)
      .run();
    await local.d1
      .prepare(
        "INSERT INTO v2_conversation (id, user_id, character_id, thread_id, prompt_version, story_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .bind(conversationId, LOCAL_USER_ID, characterId, conversationId, "test", storyId, now, now)
      .run();
  }, 300_000);

  afterEach(async () => {
    try {
      await local.d1
        .prepare(
          "DELETE FROM v2_message WHERE conversation_id IN (SELECT id FROM v2_conversation WHERE character_id = ?)",
        )
        .bind(characterId)
        .run();
      await local.d1
        .prepare("DELETE FROM v2_conversation WHERE character_id = ?")
        .bind(characterId)
        .run();
      await local.d1.prepare("DELETE FROM v2_story WHERE character_id = ?").bind(characterId).run();
      await local.d1.prepare("DELETE FROM character WHERE id = ?").bind(characterId).run();
    } finally {
      mocks.d1 = undefined;
      await local.dispose();
    }
  });

  const addForeshadow = async (id: string) => {
    await local.d1
      .prepare(
        "INSERT INTO v2_foreshadow (id, story_id, hint, condition, reveal, ord, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .bind(id, storyId, "匂わせ", "条件", "明かす内容", 0, 1, 1)
      .run();
  };

  it("一覧・手での解放・取り消しができる。未解放の reveal は返さない", async () => {
    const foreshadowId = `fs-chat-row-${crypto.randomUUID()}`;
    await addForeshadow(foreshadowId);
    await local.d1
      .prepare(
        "INSERT INTO v2_message (id, conversation_id, turn, role, content, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .bind(`fs-chat-message-${crypto.randomUUID()}`, conversationId, 3, "user", "続き", 1)
      .run();

    const initial = listBodySchema.parse(
      await (await handleConversationForeshadowList(characterId, list(conversationId))).json(),
    );
    expect(initial.foreshadows).toEqual([
      { id: foreshadowId, reveal: null, unlockedTurn: null, unlockedBy: null },
    ]);

    const unlocked = await handleConversationForeshadowAction(
      characterId,
      post({ action: "unlock", conversationId, foreshadowId }),
    );
    expect(unlocked.status).toBe(200);
    expect(listBodySchema.parse(await unlocked.json()).foreshadows).toEqual([
      { id: foreshadowId, reveal: "明かす内容", unlockedTurn: 3, unlockedBy: "manual" },
    ]);
    const nextPrompt = await readForeshadowPromptContext(createDb(local.d1), {
      userId: LOCAL_USER_ID,
      conversationId,
      beforeTurn: 4,
    });
    expect(nextPrompt.revealed).toEqual([{ id: foreshadowId, reveal: "明かす内容" }]);
    expect(nextPrompt.candidates).toEqual([]);

    const locked = await handleConversationForeshadowAction(
      characterId,
      post({ action: "lock", conversationId, foreshadowId }),
    );
    expect(locked.status).toBe(200);
    expect(listBodySchema.parse(await locked.json()).foreshadows).toEqual([
      { id: foreshadowId, reveal: null, unlockedTurn: null, unlockedBy: null },
    ]);
    const lockedPrompt = await readForeshadowPromptContext(createDb(local.d1), {
      userId: LOCAL_USER_ID,
      conversationId,
      beforeTurn: 4,
    });
    expect(lockedPrompt.revealed).toEqual([]);
    expect(lockedPrompt.candidates.map((row) => row.id)).toEqual([foreshadowId]);
  });

  it("他人の会話・ストーリー未連携・別ストーリーの伏線は 404", async () => {
    const foreshadowId = `fs-chat-row-${crypto.randomUUID()}`;
    await addForeshadow(foreshadowId);
    expect((await handleConversationForeshadowList(characterId, list("no-such"))).status).toBe(404);
    expect(
      (
        await handleConversationForeshadowAction(
          characterId,
          post({ action: "unlock", conversationId: "no-such", foreshadowId }),
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await handleConversationForeshadowAction(
          characterId,
          post({ action: "unlock", conversationId, foreshadowId: "other-story-row" }),
        )
      ).status,
    ).toBe(404);
    // URL のキャラと会話のキャラが違う時も、存在を漏らさず 404 へ揃える。
    expect(
      (await handleConversationForeshadowList(`${characterId}-other`, list(conversationId))).status,
    ).toBe(404);
    expect(
      (
        await handleConversationForeshadowAction(
          `${characterId}-other`,
          post({ action: "unlock", conversationId, foreshadowId }),
        )
      ).status,
    ).toBe(404);

    const unlinked = `fs-chat-unlinked-${crypto.randomUUID()}`;
    await local.d1
      .prepare(
        "INSERT INTO v2_conversation (id, user_id, character_id, thread_id, prompt_version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .bind(unlinked, LOCAL_USER_ID, characterId, unlinked, "test", 1, 1)
      .run();
    expect((await handleConversationForeshadowList(characterId, list(unlinked))).status).toBe(404);
  });

  it("不正な本文は 422", async () => {
    expect((await handleConversationForeshadowList(characterId, list(""))).status).toBe(422);
    expect(
      (
        await handleConversationForeshadowAction(
          characterId,
          post({ action: "unlock", conversationId, foreshadowId: "" }),
        )
      ).status,
    ).toBe(422);
  });
});
