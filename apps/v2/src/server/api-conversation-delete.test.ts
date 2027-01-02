// @vitest-environment node
// #171/#189: 会話削除 API の所有境界・作成中拒否・D1/R2/Vectorize/部屋削除の
// 順序と、外部保存や部屋の削除に失敗した後のやり直しを固定する。
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  FRESH_LOCAL_D1_TIMEOUT_MS,
  openLocalD1,
  type LocalD1,
} from "../../../../packages/db/src/test/local-d1";
import { createCharacterWithVersion } from "../../../../packages/db/src/character-version-store";
import { characterContentSchema } from "../../../../packages/db/src/character-version";
import { ensureLocalUser } from "../../../../packages/db/src/local-user";
import {
  v2ConversationTable,
  v2MemoryTable,
  v2MessageTable,
} from "../../../../packages/db/src/v2-schema";

const platform = vi.hoisted(() => ({ env: {} as Record<string, unknown> }));

vi.mock("./platform", () => ({
  getPlatform: async () => ({ env: platform.env }),
}));

const { handleConversationDeleteRequest } = await import("./api-conversation-delete");

const content = (name: string) =>
  characterContentSchema.parse({
    name,
    personality: "穏やか。",
    speechStyle: "簡潔な日本語。",
    greeting: "こんにちは。",
    privateNotes: "メモ。",
  });

const createRoom = () => {
  const state = {
    deleting: false,
    characterId: "unused",
    begin: "ready" as "ready" | "busy" | "already",
  };
  return {
    state,
    beginDelete: vi.fn(async (characterId: string) => {
      if (state.begin === "busy") return "busy" as const;
      state.deleting = true;
      state.characterId = characterId;
      return state.begin;
    }),
    cancelDelete: vi.fn(async () => {
      state.deleting = false;
    }),
    finishDelete: vi.fn(async () => (state.deleting ? ("deleted" as const) : ("missing" as const))),
    deletionState: vi.fn(() =>
      state.deleting
        ? { state: "deleting" as const, characterId: state.characterId, userId: "local" }
        : { state: "idle" as const },
    ),
  };
};

describe("DELETE /api/chat/:id/conversation", () => {
  let local: LocalD1;
  let persistRoot: string;
  let room: ReturnType<typeof createRoom>;
  let bucketDelete: ReturnType<typeof vi.fn>;
  let deleteByIds: ReturnType<typeof vi.fn>;

  beforeAll(async () => {
    persistRoot = await mkdtemp(join(tmpdir(), "api-conversation-delete-test-"));
    local = await openLocalD1({ persistRoot });
    await ensureLocalUser(local.db);
  }, FRESH_LOCAL_D1_TIMEOUT_MS);

  afterAll(async () => {
    await local?.dispose();
    await rm(persistRoot, { recursive: true, force: true });
  });

  beforeEach(() => {
    room = createRoom();
    bucketDelete = vi.fn(async () => undefined);
    deleteByIds = vi.fn(async () => undefined);
    platform.env = {
      DB: local.d1,
      BUCKET: { delete: bucketDelete },
      V2_RAG_ENABLED: "1",
      AI: {},
      MEMORY_INDEX: { deleteByIds },
      CHAT_ROOMS: { getByName: () => room },
    };
  });

  const seedConversation = async (characterId: string, conversationId: string) => {
    const now = Date.now();
    await local.db.insert(v2ConversationTable).values({
      id: conversationId,
      userId: "local",
      characterId,
      threadId: conversationId,
      promptVersion: "test",
      createdAt: now,
      updatedAt: now,
    });
    await local.db.insert(v2MessageTable).values({
      id: `msg-${conversationId}`,
      conversationId,
      turn: 1,
      role: "user",
      content: "こんにちは",
      imageKey: `images/${conversationId}.png`,
      createdAt: now,
    });
    await local.db.insert(v2MemoryTable).values({
      id: `mem-${conversationId}`,
      conversationId,
      kind: "fact",
      content: "記憶",
      createdAt: now,
    });
  };

  const requestFor = (characterId: string, conversationId: string) =>
    new Request(
      `https://example.com/api/chat/${characterId}/conversation?conversationId=${conversationId}`,
      { method: "DELETE" },
    );

  it("会話を消し、R2・Vectorize・部屋の後片付けへ進む", async () => {
    const character = await createCharacterWithVersion(local.db, "local", content("消す対象"));
    const conversationId = `conv-api-${character.id}`;
    await seedConversation(character.id, conversationId);

    const response = await handleConversationDeleteRequest(
      character.id,
      requestFor(character.id, conversationId),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ deleted: true, r2Keys: 1, r2Failures: 0 });
    expect(
      await local.d1
        .prepare("SELECT COUNT(*) AS n FROM v2_conversation WHERE id = ?")
        .bind(conversationId)
        .first<{ n: number }>(),
    ).toEqual({ n: 0 });
    expect(
      await local.d1
        .prepare("SELECT COUNT(*) AS n FROM v2_message WHERE conversation_id = ?")
        .bind(conversationId)
        .first<{ n: number }>(),
    ).toEqual({ n: 0 });
    expect(bucketDelete).toHaveBeenCalledWith(`images/${conversationId}.png`);
    expect(deleteByIds).toHaveBeenCalledTimes(1);
    expect(room.beginDelete).toHaveBeenCalledTimes(1);
    expect(room.finishDelete).toHaveBeenCalledTimes(1);
  });

  it("返信の作成中は 409 で拒否し、D1 を消さない", async () => {
    const character = await createCharacterWithVersion(local.db, "local", content("作成中"));
    const conversationId = `conv-busy-${character.id}`;
    await seedConversation(character.id, conversationId);
    room.state.begin = "busy";

    const response = await handleConversationDeleteRequest(
      character.id,
      requestFor(character.id, conversationId),
    );

    expect(response.status).toBe(409);
    expect(
      await local.d1
        .prepare("SELECT COUNT(*) AS n FROM v2_conversation WHERE id = ?")
        .bind(conversationId)
        .first<{ n: number }>(),
    ).toEqual({ n: 1 });
    expect(room.finishDelete).not.toHaveBeenCalled();
  });

  it("別キャラの会話 id は 404 で拒否する", async () => {
    const owner = await createCharacterWithVersion(local.db, "local", content("持ち主"));
    const other = await createCharacterWithVersion(local.db, "local", content("別キャラ"));
    const conversationId = `conv-owner-${owner.id}`;
    await seedConversation(owner.id, conversationId);

    const response = await handleConversationDeleteRequest(
      other.id,
      requestFor(other.id, conversationId),
    );

    expect(response.status).toBe(404);
    expect(room.beginDelete).not.toHaveBeenCalled();
    expect(
      await local.d1
        .prepare("SELECT COUNT(*) AS n FROM v2_conversation WHERE id = ?")
        .bind(conversationId)
        .first<{ n: number }>(),
    ).toEqual({ n: 1 });
  });

  it("他の利用者の会話 id は 404 で拒否し、行を残す", async () => {
    const character = await createCharacterWithVersion(local.db, "local", content("他人"));
    const conversationId = `conv-foreign-${character.id}`;
    await seedConversation(character.id, conversationId);
    // キャラは同じにする。なぜ: 別キャラだと持ち主を見なくても 404 になり認可を試せない
    await local.d1
      .prepare("INSERT OR IGNORE INTO user (id, email, created_at) VALUES ('other-user', 'x@x', 1)")
      .run();
    await local.d1
      .prepare("UPDATE v2_conversation SET user_id = 'other-user' WHERE id = ?")
      .bind(conversationId)
      .run();

    const response = await handleConversationDeleteRequest(
      character.id,
      requestFor(character.id, conversationId),
    );

    expect(response.status).toBe(404);
    expect(room.beginDelete).not.toHaveBeenCalled();
    expect(bucketDelete).not.toHaveBeenCalled();
    expect(
      await local.d1
        .prepare("SELECT COUNT(*) AS n FROM v2_conversation WHERE id = ?")
        .bind(conversationId)
        .first<{ n: number }>(),
    ).toEqual({ n: 1 });
  });

  it("D1 だけ消えたやり直しでも、墓標が残る部屋を片付けて成功する", async () => {
    const character = await createCharacterWithVersion(local.db, "local", content("再試行"));
    room.state.deleting = true;
    room.state.characterId = character.id;
    room.state.begin = "already";

    const response = await handleConversationDeleteRequest(
      character.id,
      requestFor(character.id, "missing-after-d1-delete"),
    );

    expect(response.status).toBe(200);
    expect(room.finishDelete).toHaveBeenCalledTimes(1);
  });

  it("部屋の削除が失敗した時は 503 を返し、やり直しで完了できる", async () => {
    const character = await createCharacterWithVersion(local.db, "local", content("部屋失敗"));
    const conversationId = `conv-room-failure-${character.id}`;
    await seedConversation(character.id, conversationId);
    room.finishDelete.mockImplementationOnce(async () => {
      throw new Error("durable object storage failed");
    });

    const first = await handleConversationDeleteRequest(
      character.id,
      requestFor(character.id, conversationId),
    );

    expect(first.status).toBe(503);
    expect(await first.json()).toMatchObject({ code: "room_delete_failed" });
    expect(
      await local.d1
        .prepare("SELECT COUNT(*) AS n FROM v2_conversation WHERE id = ?")
        .bind(conversationId)
        .first<{ n: number }>(),
    ).toEqual({ n: 0 });

    const second = await handleConversationDeleteRequest(
      character.id,
      requestFor(character.id, conversationId),
    );

    expect(second.status).toBe(200);
    expect(room.finishDelete).toHaveBeenCalledTimes(2);
  });

  it("R2 の削除に失敗した時は D1 を残し、やり直しで完了できる", async () => {
    const character = await createCharacterWithVersion(local.db, "local", content("外部失敗"));
    const conversationId = `conv-r2-failure-${character.id}`;
    await seedConversation(character.id, conversationId);
    bucketDelete.mockRejectedValueOnce(new Error("r2 unavailable"));

    const first = await handleConversationDeleteRequest(
      character.id,
      requestFor(character.id, conversationId),
    );

    expect(first.status).toBe(503);
    expect(
      await local.d1
        .prepare("SELECT COUNT(*) AS n FROM v2_conversation WHERE id = ?")
        .bind(conversationId)
        .first<{ n: number }>(),
    ).toEqual({ n: 1 });
    expect(room.finishDelete).not.toHaveBeenCalled();

    const second = await handleConversationDeleteRequest(
      character.id,
      requestFor(character.id, conversationId),
    );

    expect(second.status).toBe(200);
    expect(
      await local.d1
        .prepare("SELECT COUNT(*) AS n FROM v2_conversation WHERE id = ?")
        .bind(conversationId)
        .first<{ n: number }>(),
    ).toEqual({ n: 0 });
  });

  it("cross-site の DELETE は拒否する", async () => {
    const character = await createCharacterWithVersion(local.db, "local", content("境界"));
    const conversationId = `conv-site-${character.id}`;
    await seedConversation(character.id, conversationId);
    const request = requestFor(character.id, conversationId);
    request.headers.set("sec-fetch-site", "cross-site");

    const response = await handleConversationDeleteRequest(character.id, request);

    expect(response.status).toBe(403);
    expect(room.beginDelete).not.toHaveBeenCalled();
  });
});
