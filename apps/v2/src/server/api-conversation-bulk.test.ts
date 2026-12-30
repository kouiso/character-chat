// @vitest-environment node
// #309: この子との会話をすべて・履歴をすべて・グループの削除の API。
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  FRESH_LOCAL_D1_TIMEOUT_MS,
  openLocalD1,
  type LocalD1,
} from "../../../../packages/db/src/test/local-d1";

const platform = vi.hoisted(() => ({ env: {} as Record<string, unknown> }));
vi.mock("./platform", () => ({ getPlatform: async () => ({ env: platform.env }) }));

const { handleAllConversationsDeleteRequest, handleCharacterConversationsRequest } =
  await import("./api-conversation-bulk");
const { handleGroupDeleteRequest } = await import("./api-group-delete");

// 会話ごとの部屋の身代わり。busy と後片付けの失敗を会話 id で起こす
const createRooms = () => {
  const busy = new Set<string>();
  const finishFails = new Set<string>();
  const deleting = new Map<string, string>();
  const getByName = (name: string) => {
    const id = name.slice(name.indexOf(":") + 1);
    return {
      beginDelete: async (characterId: string) => {
        if (busy.has(id)) return "busy" as const;
        deleting.set(id, characterId);
        return "ready" as const;
      },
      cancelDelete: async () => void deleting.delete(id),
      finishDelete: async () => {
        if (finishFails.has(id)) throw new Error("forced room failure");
        return deleting.has(id) ? ("deleted" as const) : ("missing" as const);
      },
      deletionState: async () => {
        const characterId = deleting.get(id);
        return characterId
          ? { state: "deleting" as const, characterId, userId: "local" }
          : { state: "idle" as const };
      },
    };
  };
  return { busy, finishFails, getByName };
};

const del = (body: unknown = {}) =>
  new Request("https://app.invalid/api/conversations", {
    method: "DELETE",
    headers: { origin: "https://app.invalid" },
    body: JSON.stringify(body),
  });

let local: LocalD1;
let persistRoot: string;
let rooms: ReturnType<typeof createRooms>;

const run = (sql: string, ...values: (string | number)[]) =>
  local.d1
    .prepare(sql)
    .bind(...values)
    .run();

const count = async (sql: string, ...values: string[]) =>
  (
    await local.d1
      .prepare(sql)
      .bind(...values)
      .first<{ n: number }>()
  )?.n ?? 0;

const conversation = (
  id: string,
  characterId: string,
  userId = "local",
  title = "",
  updatedAt = 1,
) =>
  run(
    "INSERT INTO v2_conversation (id, user_id, character_id, title, thread_id, prompt_version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'test', 1, ?)",
    id,
    userId,
    characterId,
    title,
    id,
    updatedAt,
  );

const group = async (id: string, userId = "local") => {
  await run(
    "INSERT INTO v2_group (id, user_id, title, prompt_version, created_at, updated_at) VALUES (?, ?, '朝の会', 'test', 1, 1)",
    id,
    userId,
  );
  await run(
    "INSERT INTO v2_group_member (id, group_id, character_id, position, created_at) VALUES (?, ?, 'bulk-a', 0, 1)",
    `member-${id}`,
    id,
  );
  await run(
    "INSERT INTO v2_group_message (id, group_id, turn, content, created_at) VALUES (?, ?, 1, 'おはよう', 1)",
    `message-${id}`,
    id,
  );
};

const list = async (characterId: string) => {
  const response = await handleCharacterConversationsRequest(
    characterId,
    new Request("https://app.invalid/x"),
  );
  return response.json();
};

beforeAll(async () => {
  persistRoot = await mkdtemp(join(tmpdir(), "api-conversation-bulk-test-"));
  local = await openLocalD1({ persistRoot });
  for (const user of ["local", "other-user"]) {
    await run("INSERT OR IGNORE INTO user (id, email, created_at) VALUES (?, 'x@x', 1)", user);
  }
  for (const id of ["bulk-a", "bulk-b"]) {
    await run(
      "INSERT INTO character (id, user_id, name, system_prompt, greeting, tags, created_at) VALUES (?, 'local', 'さくら', 'sp', 'g', '[]', 1)",
      id,
    );
  }
}, FRESH_LOCAL_D1_TIMEOUT_MS);

afterAll(async () => {
  await local.dispose();
  await rm(persistRoot, { recursive: true, force: true });
});

beforeEach(async () => {
  rooms = createRooms();
  platform.env = { DB: local.d1, CHAT_ROOMS: rooms };
  for (const table of [
    "v2_ledger",
    "v2_conversation",
    "v2_conversation_tombstone",
    "v2_group_message",
  ]) {
    await run(`DELETE FROM ${table}`);
  }
  await run("DELETE FROM v2_group_member");
  await run("DELETE FROM v2_group");
});

describe("会話の一覧とまとめて削除", () => {
  it("名前は題、無ければ場面、無ければ子の名前。他人の会話は出さない", async () => {
    await conversation("named", "bulk-a", "local", "朝の散歩");
    await conversation("scene", "bulk-a");
    await conversation("plain", "bulk-a");
    await conversation("foreign", "bulk-a", "other-user");
    await run(
      "INSERT INTO v2_ledger (conversation_id, turn, ledger_json, created_at) VALUES ('scene', 1, ?, 1)",
      JSON.stringify({ time: "火曜の朝", location: "公園" }),
    );
    const body = await list("bulk-a");
    expect(body).toMatchObject({
      conversations: expect.arrayContaining([
        expect.objectContaining({ id: "named", name: "朝の散歩" }),
        expect.objectContaining({ id: "scene", name: "火曜の朝・公園" }),
        expect.objectContaining({ id: "plain", name: "さくらとの会話" }),
      ]),
    });
    expect(JSON.stringify(body)).not.toContain("foreign");
  });

  it("この子との会話をすべて: その子の分だけ消え、グループは残る", async () => {
    await conversation("a1", "bulk-a");
    await conversation("a2", "bulk-a");
    await conversation("b1", "bulk-b");
    await group("g1");
    const response = await handleCharacterConversationsRequest("bulk-a", del());
    expect(await response.json()).toEqual({ deleted: 2, failed: [], pending: 0 });
    expect(await count("SELECT COUNT(*) AS n FROM v2_conversation")).toBe(1);
    expect(await count("SELECT COUNT(*) AS n FROM v2_group")).toBe(1);
  });

  it("履歴をすべて: 1 対 1 の会話だけ消え、他人の会話とグループは残る", async () => {
    await conversation("a1", "bulk-a");
    await conversation("b1", "bulk-b");
    await conversation("foreign", "bulk-a", "other-user");
    await group("g1");
    const response = await handleAllConversationsDeleteRequest(del());
    expect(await response.json()).toEqual({ deleted: 2, failed: [], pending: 0 });
    expect(await count("SELECT COUNT(*) AS n FROM v2_conversation")).toBe(1);
    expect(await count("SELECT COUNT(*) AS n FROM v2_group_message")).toBe(1);
  });

  it("一部が消せなかった時: 残った id を返し、残りは消す", async () => {
    await conversation("a1", "bulk-a");
    await conversation("a2", "bulk-a");
    rooms.busy.add("a2");
    const response = await handleCharacterConversationsRequest("bulk-a", del());
    expect(await response.json()).toEqual({ deleted: 1, failed: ["a2"], pending: 0 });
    expect(await count("SELECT COUNT(*) AS n FROM v2_conversation WHERE id = 'a2'")).toBe(1);
  });

  it("部屋の後片付けだけ失敗した会話は、id を渡すとやり直せる", async () => {
    await conversation("a1", "bulk-a");
    rooms.finishFails.add("a1");
    const first = await handleCharacterConversationsRequest("bulk-a", del());
    expect(await first.json()).toMatchObject({ failed: ["a1"] });
    expect(await count("SELECT COUNT(*) AS n FROM v2_conversation")).toBe(0);

    const other = await handleCharacterConversationsRequest("bulk-b", del({ retry: ["a1"] }));
    expect(await other.json()).toEqual({ deleted: 0, failed: [], pending: 0 });

    rooms.finishFails.delete("a1");
    const second = await handleCharacterConversationsRequest("bulk-a", del({ retry: ["a1"] }));
    expect(await second.json()).toEqual({ deleted: 1, failed: [], pending: 0 });
  });

  it("多い時は区切って pending を返し、失敗した物は飛ばして先へ進む", async () => {
    // n11 が新しい順の先頭。最後に残るのは古い n1・n0
    for (let index = 0; index < 12; index += 1) {
      await conversation(`n${index}`, "bulk-a", "local", "", index);
    }
    const first = await handleAllConversationsDeleteRequest(del());
    expect(await first.json()).toEqual({ deleted: 10, failed: [], pending: 2 });
    rooms.busy.add("n1");
    rooms.busy.add("n0");
    const second = await handleAllConversationsDeleteRequest(del({ skip: ["n1", "n0"] }));
    expect(await second.json()).toEqual({ deleted: 0, failed: [], pending: 0 });
  });

  it("cross-site の削除は拒否する", async () => {
    await conversation("a1", "bulk-a");
    const response = await handleAllConversationsDeleteRequest(
      new Request("https://app.invalid/api/conversations", {
        method: "DELETE",
        headers: { "sec-fetch-site": "cross-site", origin: "https://other.invalid" },
      }),
    );
    expect(response.status).toBe(403);
    expect(await count("SELECT COUNT(*) AS n FROM v2_conversation")).toBe(1);
  });
});

describe("DELETE /api/groups/:id", () => {
  it("グループと中身を消し、ほかのグループは残す", async () => {
    await group("g1");
    await group("g2");
    const response = await handleGroupDeleteRequest("g1", del());
    expect(response.status).toBe(200);
    for (const table of ["v2_group_member", "v2_group_message"]) {
      expect(await count(`SELECT COUNT(*) AS n FROM ${table} WHERE group_id = 'g1'`)).toBe(0);
    }
    expect(await count("SELECT COUNT(*) AS n FROM v2_group")).toBe(1);
  });

  it("他人のグループは 404 で残す", async () => {
    await group("g3", "other-user");
    const response = await handleGroupDeleteRequest("g3", del());
    expect(response.status).toBe(404);
    expect(await count("SELECT COUNT(*) AS n FROM v2_group")).toBe(1);
  });
});
