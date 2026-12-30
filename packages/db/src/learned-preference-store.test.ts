import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { userTable } from "../../../src/schema/user";

import { characterContentSchema } from "./character-version";
import { createCharacterWithVersion, MinorContentError } from "./character-version-store";
import {
  learnPreferenceFromTalk,
  readLearnedForPrompt,
  readLearnedPreference,
  refreshLikedTags,
  resetLearnedPreference,
  saveLearnedPreference,
  upsertLearnedPreference,
} from "./learned-preference-store";
import { FRESH_LOCAL_D1_TIMEOUT_MS, openLocalD1, type LocalD1 } from "./test/local-d1";
import { v2ConversationTable } from "./v2-schema";

describe("おぼえた好みの読み書き", () => {
  let local: LocalD1;
  let persistRoot: string | undefined;
  const run = (sql: string, ...values: (string | number | null)[]) =>
    local.d1
      .prepare(sql)
      .bind(...values)
      .run();

  beforeAll(async () => {
    persistRoot = await mkdtemp(join(tmpdir(), "learned-preference-"));
    local = await openLocalD1({ persistRoot });
  }, FRESH_LOCAL_D1_TIMEOUT_MS);

  beforeEach(async () => {
    for (const table of [
      "v2_learned_preference",
      "v2_user_settings",
      "v2_memory",
      "v2_conversation",
    ]) {
      await run(`DELETE FROM ${table}`);
    }
  });

  // 会話はキャラと利用者の行を参照するので、先に作る
  const addConversation = async () => {
    await local.db
      .insert(userTable)
      .values({ id: "u1", email: "u1@example.invalid", createdAt: 1 })
      .onConflictDoNothing();
    const content = characterContentSchema.parse({
      name: "見本",
      personality: "穏やか。",
      speechStyle: "簡潔に話す。",
      greeting: "こんにちは。",
      tags: ["再会", "甘々"],
    });
    const { id: characterId } = await createCharacterWithVersion(local.db, "u1", content);
    await local.db.insert(v2ConversationTable).values({
      id: "c1",
      userId: "u1",
      characterId,
      threadId: "t1",
      promptVersion: "p",
      createdAt: 1,
      updatedAt: 1,
    });
  };

  afterAll(async () => {
    await local?.dispose();
    if (persistRoot) await rm(persistRoot, { recursive: true, force: true });
  });

  it("保存して読み、空で消し、全部消す", async () => {
    await saveLearnedPreference(local.d1, "u1", "callName", "ユウ", "manual", 1);
    await saveLearnedPreference(local.d1, "u1", "persona", "会社員。", "manual", 1);
    await expect(readLearnedForPrompt(local.d1, "u1")).resolves.toBe("呼ばれ方: ユウ\n会社員。");

    await saveLearnedPreference(local.d1, "u1", "callName", "", "manual", 2);
    expect((await readLearnedPreference(local.d1, "u1")).callName).toBeNull();

    await resetLearnedPreference(local.d1, "u1", 3);
    expect(Object.values(await readLearnedPreference(local.d1, "u1"))).toEqual(
      Array.from({ length: 6 }, () => null),
    );
  });

  it("手で書いた行は自動で上書きしない", async () => {
    await saveLearnedPreference(local.d1, "u1", "callName", "ユウ", "manual", 1);
    await upsertLearnedPreference(local.d1, "u1", "callName", "ハル", "talk", 2);
    expect((await readLearnedPreference(local.d1, "u1")).callName?.value).toBe("ユウ");
  });

  it("18 歳未満を思わせる文は保存しない", async () => {
    await expect(
      saveLearnedPreference(local.d1, "u1", "persona", "17歳", "manual", 1),
    ).rejects.toThrow(MinorContentError);
    await upsertLearnedPreference(local.d1, "u1", "callName", "17歳", "talk", 1);
    expect((await readLearnedPreference(local.d1, "u1")).callName).toBeNull();
  });

  it("会話の記憶から覚え、記憶を消すと人物像から外れる", async () => {
    await addConversation();
    await run(
      "INSERT INTO v2_memory (id, conversation_id, kind, content, category, created_at) " +
        "VALUES ('j1:0', 'c1', 'fact', '会社員です', 'long', 1)",
    );
    await learnPreferenceFromTalk(local.d1, {
      id: "j1",
      userId: "u1",
      conversationId: "c1",
      content: "俺のことはユウって呼んで。会社員です",
      createdAt: 10,
    });
    const learned = await readLearnedPreference(local.d1, "u1");
    expect(learned.callName).toEqual({ value: "ユウ", source: "talk", updatedAt: 10 });
    expect(learned.persona?.value).toBe("会社員です");

    await run("UPDATE v2_memory SET deleted_at = 20 WHERE id = 'j1:0'");
    expect((await readLearnedPreference(local.d1, "u1")).persona).toBeNull();
  });

  it("話した子の札をよく選ぶ札にする", async () => {
    await addConversation();
    await refreshLikedTags(local.d1, "u1", 5);
    expect((await readLearnedPreference(local.d1, "u1")).likedTags?.value).toBe("再会・甘々");
  });
});
