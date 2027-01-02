import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { characterTable } from "../../../src/schema/character";
import { userTable } from "../../../src/schema/user";

import { characterContentSchema } from "./character-version";
import { createCharacterWithVersion, MinorContentError } from "./character-version-store";
import {
  deleteAccountCascade,
  deleteCharacterCascade,
  deleteConversationCascade,
} from "./delete-cascade";
import {
  learnPreferenceFromTalk,
  readLearnedForPrompt,
  readLearnedPreference,
  refreshLikedTags,
  resetLearnedPreference,
  saveLearnedPreference,
  purgeExpiredPreferenceUndo,
  undoLearnedPreference,
  upsertLearnedPreference,
  type LearnedKey,
} from "./learned-preference-store";
import { MEMORY_RESTORE_WINDOW_MS } from "./memory-crud-store";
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
      "v2_message",
      "v2_conversation",
      // 消した会話の id には書けないので、次の試験で同じ id を使えるようにする
      "v2_conversation_tombstone",
      // 残すと、アカウントを消す試験が前の試験のキャラまで1体ずつ消して時間切れになる
      "character_revision",
      "character_version",
      "character",
    ]) {
      await run(`DELETE FROM ${table}`);
    }
  });

  // 会話はキャラと利用者の行を参照するので、先に作る
  const addConversation = async (id = "c1", userId = "u1") => {
    await local.db
      .insert(userTable)
      .values({ id: userId, email: `${userId}@example.invalid`, createdAt: 1 })
      .onConflictDoNothing();
    const content = characterContentSchema.parse({
      name: "見本",
      personality: "穏やか。",
      speechStyle: "簡潔に話す。",
      greeting: "こんにちは。",
      tags: ["再会", "甘々"],
    });
    const { id: characterId } = await createCharacterWithVersion(local.db, userId, content);
    await local.db.insert(v2ConversationTable).values({
      id,
      userId,
      characterId,
      threadId: id,
      promptVersion: "p",
      createdAt: 1,
      updatedAt: 1,
    });
    return characterId;
  };

  const addMemory = (id: string, content: string, category = "long", conversationId = "c1") =>
    run(
      "INSERT INTO v2_memory (id, conversation_id, kind, content, category, created_at) " +
        "VALUES (?, ?, 'fact', ?, ?, 1)",
      id,
      conversationId,
      content,
      category,
    );
  const learn = (id: string, content: string, createdAt: number) =>
    learnPreferenceFromTalk(local.d1, {
      id,
      userId: "u1",
      conversationId: "c1",
      content,
      createdAt,
    });
  const persona = async () => (await readLearnedPreference(local.d1, "u1")).persona?.value;

  afterAll(async () => {
    await local?.dispose();
    if (persistRoot) await rm(persistRoot, { recursive: true, force: true });
  });

  it("保存して読み、空で消し、最初に戻しても手書きの項目は残す", async () => {
    await saveLearnedPreference(local.d1, "u1", "callName", "ユウ", 1);
    await saveLearnedPreference(local.d1, "u1", "persona", "会社員。", 1);
    await expect(readLearnedForPrompt(local.d1, "u1")).resolves.toBe("呼ばれ方: ユウ\n会社員。");

    await saveLearnedPreference(local.d1, "u1", "callName", "", 2);
    expect((await readLearnedPreference(local.d1, "u1")).callName).toBeNull();

    await saveLearnedPreference(local.d1, "u1", "callName", "ユウ", 2);
    await resetLearnedPreference(local.d1, "u1", 3);
    const after = await readLearnedPreference(local.d1, "u1");
    expect(after.persona?.value).toBe("会社員。");
    expect(after.callName?.value).toBe("ユウ");
    await expect(readLearnedForPrompt(local.d1, "u1")).resolves.toBe("呼ばれ方: ユウ\n会社員。");
  });

  // 指示文の人物像の層は本文 2,000 字まで。超えると毎ターンが予算超過で失敗する
  it("人物像が上限いっぱいで呼ばれ方があっても、指示文へ渡すのは 2000 字まで", async () => {
    const text = "あ".repeat(2000);
    const name = "い".repeat(10);
    await saveLearnedPreference(local.d1, "u1", "persona", text, 1);
    await expect(readLearnedForPrompt(local.d1, "u1")).resolves.toBe(text);

    await saveLearnedPreference(local.d1, "u1", "callName", name, 1);
    const head = `呼ばれ方: ${name}\n`;
    await expect(readLearnedForPrompt(local.d1, "u1")).resolves.toBe(
      head + text.slice(0, 2000 - head.length),
    );
    await resetLearnedPreference(local.d1, "u1", 2);
  });

  it("切り口で絵文字を半分にしない", async () => {
    const head = "呼ばれ方: ユウ\n";
    const kept = "あ".repeat(2000 - head.length - 1);
    await saveLearnedPreference(local.d1, "u1", "callName", "ユウ", 1);
    await saveLearnedPreference(local.d1, "u1", "persona", `${kept}😀`, 1);
    await expect(readLearnedForPrompt(local.d1, "u1")).resolves.toBe(head + kept);
    await resetLearnedPreference(local.d1, "u1", 2);
  });

  it("手で書いた行は自動で上書きしない", async () => {
    await saveLearnedPreference(local.d1, "u1", "callName", "ユウ", 1);
    await upsertLearnedPreference(local.d1, "u1", "callName", "ハル", "talk", 2);
    expect((await readLearnedPreference(local.d1, "u1")).callName?.value).toBe("ユウ");
  });

  it("18 歳未満を思わせる文は保存しない", async () => {
    await expect(saveLearnedPreference(local.d1, "u1", "persona", "17歳", 1)).rejects.toThrow(
      MinorContentError,
    );
    await upsertLearnedPreference(local.d1, "u1", "callName", "17歳", "talk", 1);
    expect((await readLearnedPreference(local.d1, "u1")).callName).toBeNull();
  });

  it.each(["俺のことは「１７歳」って呼んで", "俺のことは「中3」って呼んで"])(
    "18 歳未満を思わせる呼び名はおぼえない: %s",
    async (content) => {
      await addConversation();
      await learn("none", content, 10);
      expect((await readLearnedPreference(local.d1, "u1")).callName).toBeNull();
    },
  );

  // long の記憶は自己紹介の形でも落ちるので、年齢の確認だけが効く場面の欄で見る
  it.each(["１７歳の頃の話", "中3の教室"])(
    "18 歳未満を思わせる記憶は写さない: %s",
    async (content) => {
      await addConversation();
      await addMemory("j1:0", content, "relation");
      await learn("j1", content, 10);
      expect((await readLearnedPreference(local.d1, "u1")).scenes).toBeNull();
    },
  );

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

  const addSource = async (memoryId: string) => {
    await run(
      "INSERT OR IGNORE INTO v2_message (id, conversation_id, turn, role, content, created_at) " +
        "VALUES ('m1', 'c1', 1, 'user', 'x', 1)",
    );
    await run(
      "INSERT INTO v2_memory_source (memory_id, source_message_id, source_content_hash, " +
        "importance) VALUES (?, 'm1', 'h', 3)",
      memoryId,
    );
  };
  const setPeriod = (from: string | null, until: string | null) =>
    run("UPDATE v2_memory_source SET valid_from = ?, valid_until = ?", from, until);

  it("期限の外の記憶は人物像にも指示文にも出さず、期間に入れば出る", async () => {
    await addConversation();
    await addMemory("j1:0", "会社員です");
    await addSource("j1:0");
    // 開始前に覚えた行も、開始日が来れば出せるように写しは残す
    await setPeriod("2999-01-01", null);
    await learn("j1", "会社員です", 10);
    await expect(persona()).resolves.toBeUndefined();
    await expect(readLearnedForPrompt(local.d1, "u1")).resolves.toBeUndefined();
    await setPeriod("2000-01-01", "2999-01-01");
    await expect(persona()).resolves.toBe("会社員です");
    await setPeriod(null, "2000-01-01");
    await expect(persona()).resolves.toBeUndefined();
    await expect(readLearnedForPrompt(local.d1, "u1")).resolves.toBeUndefined();
  });

  // 覚え元の発言を巻き戻したり進み直したりできる記憶を作り、そこから覚える
  const learnMemory = async (conversationId: string, job: string, contents: string[], at = 10) => {
    await run(
      "INSERT INTO v2_message (id, conversation_id, turn, role, content, created_at) " +
        "VALUES (?, ?, 1, 'user', 'x', ?)",
      `${job}-message`,
      conversationId,
      at,
    );
    for (const [index, content] of contents.entries()) {
      const [line, category = "long"] = content.split("/");
      await addMemory(`${job}:${index}`, line, category, conversationId);
      await run(
        "INSERT INTO v2_memory_source (memory_id, source_message_id, source_content_hash, " +
          "importance) VALUES (?, ?, 'h', 3)",
        `${job}:${index}`,
        `${job}-message`,
      );
    }
    await learnPreferenceFromTalk(local.d1, {
      id: job,
      userId: "u1",
      conversationId,
      content: "x",
      createdAt: at,
    });
  };
  const storedIds = async (key: string) => {
    const row = await local.d1
      .prepare('SELECT value FROM v2_learned_preference WHERE user_id = ? AND "key" = ?')
      .bind("u1", key)
      .first<{ value: string }>();
    return row?.value.split("\n");
  };

  it("巻き戻している間に別の会話から覚えても、進み直すと人物像と場面が戻る", async () => {
    await addConversation("c1");
    await addConversation("c2");
    await learnMemory("c1", "a", ["会社員です", "教室の話/relation"], 10);
    await setActive("a-message", 0);
    await learnMemory("c2", "b", ["趣味は読書です", "夜の店/relation"], 20);
    const hidden = await readLearnedPreference(local.d1, "u1");
    expect([hidden.persona?.value, hidden.scenes?.value]).toEqual(["趣味は読書です", "夜の店"]);

    await setActive("a-message", 1);
    const back = await readLearnedPreference(local.d1, "u1");
    expect([back.persona?.value, back.scenes?.value]).toEqual([
      "会社員です\n趣味は読書です",
      "教室の話\n夜の店",
    ]);
  });

  it("新しい記憶に置き換わって隠れた行も、別の会話から覚えた後に戻せる", async () => {
    await addConversation("c1");
    await addConversation("c2");
    await learnMemory("c1", "a", ["会社員です"], 10);
    await run("UPDATE v2_memory SET superseded_by = 'x' WHERE id = 'a:0'");
    await learnMemory("c2", "b", ["趣味は読書です"], 20);
    await expect(persona()).resolves.toBe("趣味は読書です");
    await run("UPDATE v2_memory SET superseded_by = NULL WHERE id = 'a:0'");
    await expect(persona()).resolves.toBe("会社員です\n趣味は読書です");
  });

  it("巻き戻している間に消した記憶は、別の会話から覚える時に id も残さない", async () => {
    await addConversation("c1");
    await addConversation("c2");
    await learnMemory("c1", "a", ["会社員です"], 10);
    await setActive("a-message", 0);
    await run("UPDATE v2_memory SET deleted_at = 15 WHERE id = 'a:0'");
    await learnMemory("c2", "b", ["趣味は読書です"], 20);
    await expect(storedIds("persona")).resolves.toEqual(["b:0"]);
  });

  it("隠れた行は見える行の枠を食わず、進み直しても出す行は上限までにする", async () => {
    await addConversation("c1");
    await addConversation("c2");
    const scenes = (name: string) =>
      Array.from({ length: 20 }, (_, index) => `${name}${index}/relation`);
    await learnMemory("c1", "a", scenes("朝"), 10);
    await setActive("a-message", 0);
    await learnMemory("c2", "b", scenes("夜"), 20);
    const shown = async () =>
      (await readLearnedPreference(local.d1, "u1")).scenes?.value.split("\n") ?? [];
    await expect(shown()).resolves.toHaveLength(20);
    await expect(storedIds("scenes")).resolves.toHaveLength(40);

    await setActive("a-message", 1);
    const back = await shown();
    expect(back).toHaveLength(20);
    expect(back.at(-1)).toBe("夜19");
    await setActive("b-message", 0);
    expect((await shown()).at(-1)).toBe("朝19");
  });

  const say = (id: string, content: string, createdAt: number) =>
    run(
      "INSERT INTO v2_message (id, conversation_id, turn, role, content, created_at) " +
        "VALUES (?, 'c1', ?, 'user', ?, ?)",
      id,
      createdAt,
      content,
      createdAt,
    );
  const setActive = (id: string, active: 0 | 1) =>
    run("UPDATE v2_message SET active = ? WHERE id = ?", active, id);
  const learnFrom = (sourceMessageId: string, content: string, createdAt: number) =>
    learnPreferenceFromTalk(local.d1, {
      id: sourceMessageId,
      sourceMessageId,
      userId: "u1",
      conversationId: "c1",
      content,
      createdAt,
    });
  const callName = async () => (await readLearnedPreference(local.d1, "u1")).callName?.value;

  it("巻き戻した発言の呼び名は画面にも指示文にも出さず、進み直すと出る", async () => {
    await addConversation();
    await say("n1", "俺のことはユウって呼んで。", 10);
    await learnFrom("n1", "俺のことはユウって呼んで。", 10);
    await expect(callName()).resolves.toBe("ユウ");
    await setActive("n1", 0);
    await expect(callName()).resolves.toBeUndefined();
    await expect(readLearnedForPrompt(local.d1, "u1")).resolves.toBeUndefined();
    await setActive("n1", 1);
    await expect(readLearnedForPrompt(local.d1, "u1")).resolves.toBe("呼ばれ方: ユウ");
  });

  it("巻き戻した後に終わった抽出は、前の呼び名を上書きしない", async () => {
    await addConversation();
    await say("n1", "俺のことはユウって呼んで。", 10);
    await learnFrom("n1", "俺のことはユウって呼んで。", 10);
    await say("n2", "俺のことはハルって呼んで。", 20);
    await setActive("n2", 0);
    await learnFrom("n2", "俺のことはハルって呼んで。", 20);
    await expect(callName()).resolves.toBe("ユウ");
  });

  const removals: [string, (characterId: string) => Promise<{ ok: boolean }>][] = [
    ["会話", (characterId) => deleteConversationCascade(local.d1, "c1", characterId, "u1")],
    ["キャラ", (characterId) => deleteCharacterCascade(local.d1, characterId, "u1")],
  ];

  it.each(removals)(
    "巻き戻して隠れた呼び名は、覚え元の%sを消しても戻らない",
    async (_name, remove) => {
      const characterId = await addConversation();
      await say("n1", "俺のことはユウって呼んで。", 10);
      await learnFrom("n1", "俺のことはユウって呼んで。", 10);
      await setActive("n1", 0);
      await expect(callName()).resolves.toBeUndefined();
      await expect(remove(characterId)).resolves.toMatchObject({ ok: true });
      await expect(callName()).resolves.toBeUndefined();
      await expect(readLearnedForPrompt(local.d1, "u1")).resolves.toBeUndefined();
    },
  );

  it.each(removals)("巻き戻していない呼び名は、覚え元の%sを消しても残る", async (_name, remove) => {
    const characterId = await addConversation();
    await say("n1", "俺のことはユウって呼んで。", 10);
    await learnFrom("n1", "俺のことはユウって呼んで。", 10);
    await expect(remove(characterId)).resolves.toMatchObject({ ok: true });
    await expect(callName()).resolves.toBe("ユウ");
  });

  // 好みの行をそのまま読む。隠れた行の id と日時まで元のままかを見る
  const storedRows = async () =>
    (
      await local.d1
        .prepare(
          'SELECT "key", value, source, updated_at FROM v2_learned_preference ' +
            "WHERE user_id = 'u1' AND \"key\" NOT LIKE 'undo%' ORDER BY \"key\"",
        )
        .all()
    ).results;
  const undo = (key: LearnedKey, editId = "edit", now = 110) =>
    undoLearnedPreference(local.d1, "u1", key, editId, now);
  const editThenUndo = async (key: LearnedKey, value: string) => {
    await saveLearnedPreference(local.d1, "u1", key, value, 100, "edit");
    await expect(undo(key)).resolves.toBe(true);
  };
  const edits = [
    ["手で書いて", "手書き"],
    ["空にして", ""],
  ] as const;
  const hidings: [string, string[], (() => Promise<unknown>)[]][] = [
    [
      "1行だけ巻き戻した",
      ["a"],
      [() => setActive("a-message", 0), () => setActive("a-message", 1)],
    ],
    [
      "全部巻き戻した",
      ["a", "b"],
      [
        () => run("UPDATE v2_message SET active = 0"),
        () => run("UPDATE v2_message SET active = 1"),
      ],
    ],
    [
      "開始日が先の",
      ["a"],
      [
        () =>
          run("UPDATE v2_memory_source SET valid_from = '2999-01-01' WHERE memory_id LIKE 'a:%'"),
        () =>
          run("UPDATE v2_memory_source SET valid_from = '2000-01-01' WHERE memory_id LIKE 'a:%'"),
      ],
    ],
    [
      "置き換わり中の",
      ["a"],
      [
        () => run("UPDATE v2_memory SET superseded_by = 'x' WHERE id LIKE 'a:%'"),
        () => run("UPDATE v2_memory SET superseded_by = NULL WHERE id LIKE 'a:%'"),
      ],
    ],
  ];
  const talkLines = [
    ["persona", "会社員です", "趣味は読書です"],
    ["scenes", "教室の話", "夜の店"],
  ] as const;
  const hiddenCases = talkLines.flatMap(([key, a, b]) =>
    hidings.flatMap(([how, hidden, [hide, show]]) =>
      edits.map(([edit, text]) => ({ key, a, b, how, hidden, hide, show, edit, text })),
    ),
  );

  it.each(hiddenCases)(
    "$how$key を$edit「元に戻す」と、隠れた行も後で戻る",
    async ({ key, a, b, hidden, hide, show, text }) => {
      await addConversation("c1");
      await addConversation("c2");
      await learnMemory("c1", "a", ["会社員です", "教室の話/relation"], 10);
      await learnMemory("c2", "b", ["趣味は読書です", "夜の店/relation"], 20);
      await hide();
      const shown = async () => (await readLearnedPreference(local.d1, "u1"))[key]?.value;
      await expect(shown()).resolves.toBe(hidden.includes("b") ? undefined : b);
      const before = await storedRows();

      await editThenUndo(key, text);
      await expect(storedRows()).resolves.toEqual(before);
      await show();
      await expect(shown()).resolves.toBe(`${a}\n${b}`);
    },
  );

  it.each(edits)(
    "巻き戻して隠れた呼び名を%s「元に戻す」と、進み直した時に出る",
    async (_how, text) => {
      await addConversation();
      await say("n1", "俺のことはユウって呼んで。", 10);
      await learnFrom("n1", "俺のことはユウって呼んで。", 10);
      await setActive("n1", 0);
      const before = await storedRows();
      await editThenUndo("callName", text);
      await expect(storedRows()).resolves.toEqual(before);
      await expect(callName()).resolves.toBeUndefined();
      await setActive("n1", 1);
      await expect(callName()).resolves.toBe("ユウ");
    },
  );

  // 前の時刻が今の時刻に変わると、その間に端末で選んだ札を追い越す
  it.each(edits)("手で書いた札を%s「元に戻す」と、選んだ時刻も前のまま戻る", async (_how, text) => {
    await saveLearnedPreference(local.d1, "u1", "likedTags", "甘々", 50);
    const before = await storedRows();
    await editThenUndo("likedTags", text);
    await expect(storedRows()).resolves.toEqual(before);
    expect((await readLearnedPreference(local.d1, "u1")).likedTags).toEqual({
      value: "甘々",
      source: "manual",
      updatedAt: 50,
    });
  });

  it("最初に戻した後や別の書き換えの後に届いた「元に戻す」は、何も変えない", async () => {
    await addConversation();
    await learnMemory("c1", "a", ["会社員です"], 10);
    await saveLearnedPreference(local.d1, "u1", "persona", "手で書いた。", 100, "first");
    await saveLearnedPreference(local.d1, "u1", "persona", "書き直した。", 110, "second");
    await expect(undo("persona", "first")).resolves.toBe(false);
    await expect(persona()).resolves.toBe("書き直した。");

    await saveLearnedPreference(local.d1, "u1", "persona", "", 120, "third");
    await resetLearnedPreference(local.d1, "u1", 130);
    const before = await storedRows();
    await expect(undo("persona", "third")).resolves.toBe(false);
    await expect(storedRows()).resolves.toEqual(before);
    await expect(persona()).resolves.toBeUndefined();
  });

  it("同じ書き換えが2回届いても、「元に戻す」は書き換える前へ戻す", async () => {
    await saveLearnedPreference(local.d1, "u1", "persona", "会社員です。", 50);
    for (const now of [100, 101]) {
      await saveLearnedPreference(local.d1, "u1", "persona", "書き直した。", now, "edit");
    }
    await expect(undo("persona")).resolves.toBe(true);
    await expect(persona()).resolves.toBe("会社員です。");
    await expect(undo("persona")).resolves.toBe(false);
  });

  it("空にして「元に戻す」と、空にする前の発言の抽出も覚える", async () => {
    await addConversation();
    await addMemory("j1:0", "会社員です");
    await editThenUndo("persona", "");
    await learn("j1", "会社員です", 50);
    await expect(persona()).resolves.toBe("会社員です");
  });

  it("手で書いた人物像の下に残した会話の行も、「元に戻す」で消さない", async () => {
    await addConversation();
    await learnMemory("c1", "a", ["会社員です"], 10);
    await run(
      "INSERT INTO v2_user_settings (user_id, user_persona, updated_at) VALUES ('u1', '前の画面で書いた。', 20)",
    );
    const before = await storedRows();
    await editThenUndo("persona", "書き直した。");
    await expect(persona()).resolves.toBe("前の画面で書いた。");
    await expect(storedRows()).resolves.toEqual(before);
  });

  it("書き換えた後に子を消すと、「元に戻す」でもその子の記憶は戻らない", async () => {
    const gone = await addConversation("c1");
    await addConversation("c2");
    await learnMemory("c1", "a", ["会社員です", "教室の話/relation"], 10);
    await learnMemory("c2", "b", ["趣味は読書です"], 20);
    await saveLearnedPreference(local.d1, "u1", "persona", "手で書いた。", 100, "edit");
    await saveLearnedPreference(local.d1, "u1", "scenes", "夜の店", 100, "edit");
    await expect(deleteCharacterCascade(local.d1, gone, "u1")).resolves.toMatchObject({ ok: true });
    await expect(undo("persona")).resolves.toBe(true);
    await expect(undo("scenes")).resolves.toBe(true);
    await expect(storedRows()).resolves.toMatchObject([{ key: "persona", value: "b:0" }]);
  });

  it.each(removals)(
    "巻き戻した呼び名を書き換えた後に%sを消すと、「元に戻す」でも戻らない",
    async (_name, remove) => {
      const characterId = await addConversation();
      await say("n1", "俺のことはユウって呼んで。", 10);
      await learnFrom("n1", "俺のことはユウって呼んで。", 10);
      await setActive("n1", 0);
      await saveLearnedPreference(local.d1, "u1", "callName", "ハル", 100, "edit");
      await expect(remove(characterId)).resolves.toMatchObject({ ok: true });
      await undo("callName");
      await expect(callName()).resolves.toBeUndefined();
    },
  );

  // 好みの表への最初の書き込みの直前に別の処理を 1 回挟み、遅れて終わる書き込みを作る
  const interrupted = (interfere: () => Promise<unknown>): D1Database => {
    let done = false;
    const interfereOnce = async () => {
      if (done) return;
      done = true;
      await interfere();
    };
    const originals = new WeakMap<D1PreparedStatement, D1PreparedStatement>();
    const wrap = (statement: D1PreparedStatement): D1PreparedStatement => {
      const proxy = new Proxy(statement, {
        get: (target, name) => {
          if (name === "bind") {
            return (...values: unknown[]) => wrap(target.bind(...values));
          }
          if (name === "run") {
            return async () => {
              await interfereOnce();
              return target.run();
            };
          }
          const member = Reflect.get(target, name);
          return typeof member === "function" ? member.bind(target) : member;
        },
      });
      originals.set(proxy, statement);
      return proxy;
    };
    return new Proxy(local.d1, {
      get: (target, name) => {
        if (name === "prepare") {
          return (sql: string) => {
            const statement = target.prepare(sql);
            return /(INSERT INTO|UPDATE) v2_learned_preference/.test(sql)
              ? wrap(statement)
              : statement;
          };
        }
        if (name === "batch") {
          return async (statements: D1PreparedStatement[]) => {
            if (statements.some((statement) => originals.has(statement))) await interfereOnce();
            return target.batch(statements.map((one) => originals.get(one) ?? one));
          };
        }
        const member = Reflect.get(target, name);
        return typeof member === "function" ? member.bind(target) : member;
      },
    });
  };

  const shownLine = async (key: LearnedKey) =>
    (await readLearnedPreference(local.d1, "u1"))[key]?.value;
  const learnedBetween = talkLines.flatMap(([key, a, b]) =>
    edits.map(([edit, text]) => ({ key, a, b, edit, text })),
  );

  it.each(edits)(
    "呼び名を%sから新しく名乗ると、「元に戻す」の後も新しい呼び名が残る",
    async (_how, text) => {
      await addConversation();
      await say("n1", "俺のことはユウって呼んで。", 10);
      await learnFrom("n1", "俺のことはユウって呼んで。", 10);
      await saveLearnedPreference(local.d1, "u1", "callName", text, 100, "edit");
      await say("n2", "俺のことはタケって呼んで。", 150);
      await learnFrom("n2", "俺のことはタケって呼んで。", 150);
      await expect(undo("callName", "edit", 160)).resolves.toBe(true);
      await expect(callName()).resolves.toBe("タケ");
    },
  );

  it.each(learnedBetween)(
    "$key を$editから別の会話で覚えた行も、「元に戻す」の後に残る",
    async ({ key, a, b, text }) => {
      await addConversation("c1");
      await addConversation("c2");
      await learnMemory("c1", "a", ["会社員です", "教室の話/relation"], 10);
      await saveLearnedPreference(local.d1, "u1", key, text, 100, "edit");
      await learnMemory("c2", "b", ["趣味は読書です", "夜の店/relation"], 150);
      await expect(shownLine(key)).resolves.toBe(text || b);
      await expect(undo(key, "edit", 160)).resolves.toBe(true);
      await expect(shownLine(key)).resolves.toBe(`${a}\n${b}`);
    },
  );

  it.each(learnedBetween)(
    "おぼえた行が無い $key を$editから覚えた行も、「元に戻す」の後に残る",
    async ({ key, b, text }) => {
      await addConversation("c1");
      await saveLearnedPreference(local.d1, "u1", key, text, 100, "edit");
      await learnMemory("c1", "b", ["趣味は読書です", "夜の店/relation"], 150);
      await expect(undo(key, "edit", 160)).resolves.toBe(true);
      await expect(shownLine(key)).resolves.toBe(b);
    },
  );

  it("書き換えた後に言い直して置き換わった行も、「元に戻す」で新しい行が出る", async () => {
    await addConversation("c1");
    await addConversation("c2");
    await learnMemory("c1", "a", ["教室の話/relation"], 10);
    await saveLearnedPreference(local.d1, "u1", "scenes", "手書き", 100, "edit");
    await run("UPDATE v2_memory SET superseded_by = 'b:0' WHERE id = 'a:0'");
    await learnMemory("c2", "b", ["夜の教室の話/relation"], 150);
    await undo("scenes", "edit", 160);
    await expect(shownLine("scenes")).resolves.toBe("夜の教室の話");
  });

  it("空にする前の発言の抽出が空の間に終わっても、「元に戻す」と覚えている", async () => {
    await addConversation("c1");
    await addConversation("c2");
    await learnMemory("c1", "a", ["会社員です"], 10);
    await saveLearnedPreference(local.d1, "u1", "persona", "", 100, "edit");
    await learnMemory("c2", "b", ["趣味は読書です"], 90);
    await expect(persona()).resolves.toBeUndefined();
    await undo("persona", "edit", 110);
    await expect(persona()).resolves.toBe("会社員です\n趣味は読書です");
  });

  it("書き換える前に空にした時刻と手書きは、後から覚えた行より勝つ", async () => {
    await addConversation("c1");
    await saveLearnedPreference(local.d1, "u1", "scenes", "", 50, "first");
    await saveLearnedPreference(local.d1, "u1", "scenes", "手書き", 100, "edit");
    await saveLearnedPreference(local.d1, "u1", "persona", "前の手書き", 50, "first");
    await saveLearnedPreference(local.d1, "u1", "persona", "", 100, "edit");
    await learnMemory("c1", "a", ["会社員です", "教室の話/relation"], 40);
    await undo("scenes");
    await expect(shownLine("scenes")).resolves.toBeUndefined();
    await addConversation("c2");
    await learnMemory("c2", "b", ["趣味は読書です"], 150);
    await expect(persona()).resolves.toBe("趣味は読書です");
    await undo("persona", "edit", 160);
    await expect(persona()).resolves.toBe("前の手書き");
  });

  // 抽出は行を読んでから書く。その間に入った操作を古い値で上書きしない
  it.each([
    { name: "元に戻す", before: true, shown: "会社員です\n趣味は読書です" },
    { name: "書き換えて元に戻す", before: false, shown: "会社員です\n趣味は読書です" },
  ])("抽出の読みと書きの間に「$name」が入っても、行を失わない", async ({ before, shown }) => {
    await addConversation("c1");
    await learnMemory("c1", "a", ["会社員です"], 10);
    await addMemory("b:0", "趣味は読書です");
    const edit = () => saveLearnedPreference(local.d1, "u1", "persona", "手書き", 100, "edit");
    if (before) await edit();
    const db = interrupted(() => (before ? undo("persona") : edit()));
    await learnPreferenceFromTalk(db, {
      id: "b",
      userId: "u1",
      conversationId: "c1",
      content: "x",
      createdAt: 150,
    });
    if (!before) await expect(undo("persona", "edit", 160)).resolves.toBe(true);
    await expect(persona()).resolves.toBe(shown);
  });

  const undoRows = async (userId: string) => rows(userId, `"key" LIKE 'undo%'`);

  it("「元に戻す」は30秒までで、過ぎた控えは掃除で本文ごと消える", async () => {
    const limit = 100 + MEMORY_RESTORE_WINDOW_MS;
    for (const userId of ["u1", "u2"]) {
      await saveLearnedPreference(local.d1, userId, "persona", "本名は見本太郎。", 50, "first");
      await saveLearnedPreference(local.d1, userId, "persona", "", 100, "edit");
      await saveLearnedPreference(local.d1, userId, "callName", "ユウ", 101, "edit");
    }
    await purgeExpiredPreferenceUndo(local.d1, "u1", limit);
    expect(await undoRows("u1")).toContainEqual({
      key: "undo-text:persona",
      value: "本名は見本太郎。",
    });
    await expect(undo("persona", "edit", limit + 1)).resolves.toBe(false);
    await expect(persona()).resolves.toBeUndefined();

    // 欄ごとに測り、期限の内の欄と別の利用者の控えは残す
    await purgeExpiredPreferenceUndo(local.d1, "u1", limit + 1);
    await expect(undoRows("u1")).resolves.toEqual([{ key: "undo-edit:callName", value: "edit" }]);
    await purgeExpiredPreferenceUndo(local.d1, "u1", limit + 2);
    await expect(undoRows("u1")).resolves.toEqual([]);
    // 残すのは書き換えの番号だけ
    await expect(rows("u1", `"key" LIKE 'applied-edit:%'`)).resolves.toEqual([
      { key: "applied-edit:callName", value: "edit" },
      { key: "applied-edit:persona", value: "edit" },
    ]);
    expect(JSON.stringify(await rows("u1"))).not.toContain("見本太郎");
    await expect(callName()).resolves.toBe("ユウ");
    await expect(undoLearnedPreference(local.d1, "u2", "persona", "edit", limit)).resolves.toBe(
      true,
    );
  });

  it.each([
    { key: "callName", to: "" },
    { key: "callName", to: "ハル" },
    { key: "likedTags", to: "" },
    { key: "persona", to: "" },
    { key: "persona", to: "手書き" },
  ] as const)(
    "控えの掃除の後に $key の「$to」を送り直しても、書き換えた後の値を前の値にしない",
    async ({ key, to }) => {
      await saveLearnedPreference(local.d1, "u1", key, "前", 50, "first");
      await saveLearnedPreference(local.d1, "u1", key, to, 100, "edit");
      await purgeExpiredPreferenceUndo(local.d1, "u1", 40_000);
      await saveLearnedPreference(local.d1, "u1", key, to, 40_000, "edit");
      await expect(undoRows("u1")).resolves.toEqual([]);
      const before = await storedRows();
      await expect(undo(key, "edit", 40_001)).resolves.toBe(false);
      await expect(storedRows()).resolves.toEqual(before);
    },
  );

  // 保存の応答が届かず、控えの掃除の後に会話から覚えてから、同じ番号の保存が届く
  const relearn = {
    callName: (at: number) => learnFrom("n2", "俺のことはタケって呼んで。", at),
    persona: (at: number) => learnMemory("c1", "b", ["会社員です"], at),
    scenes: (at: number) => learnMemory("c1", "b", ["教室の話/relation"], at),
    likedTags: async (at: number) => {
      await run("UPDATE v2_conversation SET updated_at = ?", at);
      await refreshLikedTags(local.d1, "u1");
    },
  };
  const shownValue = async (key: LearnedKey) =>
    (await readLearnedPreference(local.d1, "u1"))[key]?.value;
  const purge = (now: number) => purgeExpiredPreferenceUndo(local.d1, "u1", now);
  const resent = (["callName", "persona", "scenes", "likedTags"] as const).flatMap((key) => [
    { key, how: "控えの掃除の後", before: "前", at: 40_000, between: purge, back: false },
    {
      key,
      how: "最初に戻した後",
      before: "前",
      at: 200,
      between: (now: number) => resetLearnedPreference(local.d1, "u1", now),
      back: false,
    },
    { key, how: "控えがある間", before: "前", at: 200, between: async () => {}, back: true },
    { key, how: "空の欄を空にした後", before: "", at: 200, between: async () => {}, back: false },
  ]);
  it.each(resent)(
    "$how に $key を覚えてから同じ保存を送り直しても、覚えた分は消えず「元に戻す」は $back",
    async ({ key, before, at, between, back }) => {
      await addConversation();
      await saveLearnedPreference(local.d1, "u1", key, before, 50, "first");
      await saveLearnedPreference(local.d1, "u1", key, "", 100, "edit");
      await between(at - 2);
      await relearn[key](at - 1);
      const learned = await shownValue(key);
      expect(learned).toBeTruthy();
      const stored = await storedRows();
      for (const now of [at, at + 1]) {
        await saveLearnedPreference(local.d1, "u1", key, "", now, "edit");
        await expect(storedRows()).resolves.toEqual(stored);
      }
      await expect(undo(key, "edit", at + 2)).resolves.toBe(back);
      await expect(shownValue(key)).resolves.toBe(back ? before : learned);
      await expect(undoRows("u1")).resolves.toEqual([]);
    },
  );

  // 応答が届かないまま文を直して保存すると、同じ番号で別の文が届く
  it.each([
    { first: "", next: "後", purged: false },
    { first: "中", next: "後", purged: false },
    { first: "中", next: "", purged: false },
    { first: "", next: "後", purged: true },
    { first: "中", next: "後", purged: true },
    { first: "中", next: "", purged: true },
  ])(
    "同じ番号で「$first」の次に「$next」が届くと後の文にし、「元に戻す」は控えがある時だけ最初の前へ戻す(掃除 $purged)",
    async ({ first, next, purged }) => {
      await addConversation();
      await saveLearnedPreference(local.d1, "u1", "callName", "前", 50, "first");
      await saveLearnedPreference(local.d1, "u1", "callName", first, 100, "edit");
      if (purged) await purge(39_998);
      await relearn.callName(purged ? 39_999 : 150);
      const now = purged ? 40_000 : 200;
      await saveLearnedPreference(local.d1, "u1", "callName", next, now, "edit");
      expect((await shownValue("callName")) ?? "").toBe(next);
      await expect(undo("callName", "edit", now + 1)).resolves.toBe(!purged);
      expect((await shownValue("callName")) ?? "").toBe(purged ? next : "前");
    },
  );

  it("控えの掃除の後に別の書き換えが入ってから送り直すと、「元に戻す」はその書き換えへ戻す", async () => {
    await saveLearnedPreference(local.d1, "u1", "persona", "前", 50, "first");
    await saveLearnedPreference(local.d1, "u1", "persona", "", 100, "edit");
    await purgeExpiredPreferenceUndo(local.d1, "u1", 40_000);
    await saveLearnedPreference(local.d1, "u1", "persona", "別の端末の文", 40_001, "other");
    await saveLearnedPreference(local.d1, "u1", "persona", "", 40_002, "edit");
    await expect(undo("persona", "edit", 40_003)).resolves.toBe(true);
    await expect(persona()).resolves.toBe("別の端末の文");
  });

  it("自動の札を同じ文のまま手書きにした時も、「元に戻す」で自動の札へ戻る", async () => {
    await upsertLearnedPreference(local.d1, "u1", "likedTags", "再会", "meet", 50);
    await saveLearnedPreference(local.d1, "u1", "likedTags", "再会", 100, "edit");
    await expect(undo("likedTags")).resolves.toBe(true);
    expect((await readLearnedPreference(local.d1, "u1")).likedTags?.source).toBe("meet");
  });

  it("別の利用者の番号では戻らない", async () => {
    await saveLearnedPreference(local.d1, "u1", "persona", "前。", 50, "first");
    await saveLearnedPreference(local.d1, "u1", "persona", "後。", 100, "edit");
    await expect(undoLearnedPreference(local.d1, "u2", "persona", "edit", 110)).resolves.toBe(
      false,
    );
    await expect(persona()).resolves.toBe("後。");
  });

  it("2台の端末が同時に書き換えたら、残った方の番号だけで、その直前へ戻る", async () => {
    const devices = ["端末1", "端末2"];
    await Promise.all(
      devices.map((name) => saveLearnedPreference(local.d1, "u1", "persona", name, 100, name)),
    );
    const last = await persona();
    const first = devices.find((name) => name !== last) ?? "";
    await expect(undo("persona", first)).resolves.toBe(false);
    await expect(persona()).resolves.toBe(last);
    await expect(undo("persona", last)).resolves.toBe(true);
    await expect(persona()).resolves.toBe(first);
  });

  it("戻す途中で失敗したら何も変わらず、もう一度戻せる", async () => {
    await saveLearnedPreference(local.d1, "u1", "persona", "前。", 50, "first");
    await saveLearnedPreference(local.d1, "u1", "persona", "後。", 100, "edit");
    const before = await rows("u1");
    await run(
      "CREATE TRIGGER broken BEFORE UPDATE ON v2_user_settings " +
        "BEGIN SELECT RAISE(ABORT, 'broken'); END",
    );
    try {
      await expect(undo("persona")).rejects.toThrow("broken");
    } finally {
      await run("DROP TRIGGER broken");
    }
    await expect(rows("u1")).resolves.toEqual(before);
    await expect(persona()).resolves.toBe("後。");
    await expect(undo("persona")).resolves.toBe(true);
    await expect(persona()).resolves.toBe("前。");
  });

  it("「元に戻す」で会話の呼び名を戻しても、巻き戻すと隠れる", async () => {
    await addConversation();
    await say("n1", "俺のことはユウって呼んで。", 10);
    await learnFrom("n1", "俺のことはユウって呼んで。", 10);
    await editThenUndo("callName", "ハル");
    await expect(callName()).resolves.toBe("ユウ");
    await setActive("n1", 0);
    await expect(callName()).resolves.toBeUndefined();
  });

  it("最初に戻した後は、前の発言の抽出が遅れて終わっても覚え直さない", async () => {
    await addConversation();
    await addMemory("j1:0", "会社員です");
    await addMemory("j1:1", "教室の話", "relation");
    await resetLearnedPreference(local.d1, "u1", 100);
    // よく選ぶ札の手直しで、区切りの時刻が動かないことも見る
    await saveLearnedPreference(local.d1, "u1", "likedTags", "職場", 200);

    await learn("j1", "俺のことはユウって呼んで。会社員です", 50);
    const before = await readLearnedPreference(local.d1, "u1");
    expect([before.callName, before.persona, before.scenes]).toEqual([null, null, null]);

    await learn("j1", "俺のことはユウって呼んで。会社員です", 150);
    const after = await readLearnedPreference(local.d1, "u1");
    expect([after.callName?.value, after.persona?.value, after.scenes?.value]).toEqual([
      "ユウ",
      "会社員です",
      "教室の話",
    ]);
  });

  it("話した子の札をよく選ぶ札にする", async () => {
    await addConversation();
    await refreshLikedTags(local.d1, "u1");
    expect((await readLearnedPreference(local.d1, "u1")).likedTags?.value).toBe("再会・甘々");
  });

  const liked = async () => (await readLearnedPreference(local.d1, "u1")).likedTags?.value;

  it("手で書いた札は、数え直しても会話の札に置き換わらない", async () => {
    await addConversation();
    await saveLearnedPreference(local.d1, "u1", "likedTags", "職場", 10);
    await refreshLikedTags(local.d1, "u1");
    expect((await readLearnedPreference(local.d1, "u1")).likedTags).toEqual({
      value: "職場",
      source: "manual",
      updatedAt: 10,
    });
  });

  it("札が空の時に手で書いて「元に戻す」と、書く前の履歴も数える", async () => {
    await addConversation();
    await editThenUndo("likedTags", "職場");
    await expect(liked()).resolves.toBeUndefined();
    await refreshLikedTags(local.d1, "u1");
    await expect(liked()).resolves.toBe("再会・甘々");
  });

  it("最初に戻した後に手で書いて「元に戻す」と、最初に戻した時より後だけ数える", async () => {
    await addConversation();
    await resetLearnedPreference(local.d1, "u1", 50);
    await editThenUndo("likedTags", "職場");
    await refreshLikedTags(local.d1, "u1");
    await expect(liked()).resolves.toBeUndefined();
    await run("UPDATE v2_conversation SET updated_at = 60");
    await refreshLikedTags(local.d1, "u1");
    await expect(liked()).resolves.toBe("再会・甘々");
  });

  it("手で書いた札を自分で空にすると、空にした時より後だけ数える", async () => {
    await addConversation();
    await saveLearnedPreference(local.d1, "u1", "likedTags", "職場", 100);
    await saveLearnedPreference(local.d1, "u1", "likedTags", "", 110);
    await refreshLikedTags(local.d1, "u1");
    await expect(liked()).resolves.toBeUndefined();
  });

  it("遅れて終わった数え直しが、後の数え直しの札を古い札に戻さない", async () => {
    await addConversation();
    let newer: string | undefined;
    await refreshLikedTags(
      interrupted(async () => {
        for (const id of ["c2", "c3"]) {
          const characterId = await addConversation(id);
          await run("UPDATE character SET tags = ? WHERE id = ?", '["職場"]', characterId);
        }
        await refreshLikedTags(local.d1, "u1");
        newer = await liked();
      }),
      "u1",
    );
    expect(newer).toContain("職場");
    await expect(liked()).resolves.toBe(newer);
  });

  it("履歴が無いと数えた遅い数え直しが、後の数え直しの札を消さない", async () => {
    await upsertLearnedPreference(local.d1, "u1", "likedTags", "職場", "meet", 0);
    await refreshLikedTags(
      interrupted(async () => {
        await addConversation();
        await refreshLikedTags(local.d1, "u1");
      }),
      "u1",
    );
    await expect(liked()).resolves.toBe("再会・甘々");
  });

  it("数える履歴が無ければ行を作らず、アカウントを消した後も作らない", async () => {
    await refreshLikedTags(local.d1, "u1");
    await expect(rows("u1")).resolves.toEqual([]);
    // 消した会話の id は使い回せんので、この試験だけの id にする
    await addConversation("gone-account");
    await refreshLikedTags(local.d1, "u1");
    await deleteAccountCascade(local.d1, ["u1"]);
    await refreshLikedTags(local.d1, "u1");
    await expect(rows("u1")).resolves.toEqual([]);
  });

  it("相手の名前や二人称がある記憶は、子をまたぐ人物像に入れない", async () => {
    await addConversation();
    await addMemory("j1:0", "見本の料理が好き");
    await addMemory("j1:1", "あなたの声が好き");
    await addMemory("j1:2", "会社員です");
    await learn("j1", "会社員です", 10);
    await expect(readLearnedForPrompt(local.d1, "u1")).resolves.toBe("会社員です");
  });

  it("記憶を直すと人物像も直った文になり、相手の話に直すと外れる", async () => {
    await addConversation();
    await addMemory("j1:0", "会社員です");
    await learn("j1", "会社員です", 10);
    await run("UPDATE v2_memory SET content = '仕事は看護師です' WHERE id = 'j1:0'");
    await expect(persona()).resolves.toBe("仕事は看護師です");
    await run("UPDATE v2_memory SET content = 'お前の話' WHERE id = 'j1:0'");
    await expect(persona()).resolves.toBeUndefined();
  });

  it.each([
    "付き合ってもう3か月になる",
    "合鍵を渡してある",
    "ひなたと付き合ってる",
    "ひなたの職場は大阪",
    "朝倉の会社まで行った",
    "仕事の後は一緒に帰る",
    "コーヒーをいれてくれた",
    "あなたの趣味が好き",
    "猫が好き",
    "俺の会社で秘書として働いてる",
    "俺の部屋に引っ越してきた",
    "職場では秘密の関係",
    "ひなちゃんの職場は大阪",
    "俺の家に住んでる",
    "職場は内緒",
    "恋人です",
    "夫は会社員",
    "大阪に住んでるよね",
    "会社員です、ひなちゃんも",
  ])("利用者自身の事とはっきりしない記憶は写らない: %s", async (content) => {
    await addConversation();
    await addMemory("j1:0", content);
    await learn("j1", content, 10);
    await expect(persona()).resolves.toBeUndefined();
  });

  it("名前で弾くのは、この利用者が話した子だけ", async () => {
    await addConversation();
    const characterId = crypto.randomUUID();
    await local.db.insert(characterTable).values({
      id: characterId,
      userId: "u1",
      name: "大阪ひなた",
      systemPrompt: "テスト用です。",
      greeting: "こんにちは。",
      tags: [],
      createdAt: 1,
    });
    await addMemory("j1:0", "職場は大阪");
    await learn("j1", "職場は大阪", 10);
    await expect(persona()).resolves.toBe("職場は大阪");

    // 別の利用者が話しても変わらず、本人が話すと姓だけでも弾く
    await addConversation("c2", "u2");
    await run("UPDATE v2_conversation SET character_id = ? WHERE id = 'c2'", characterId);
    await expect(persona()).resolves.toBe("職場は大阪");
    await addConversation("c3");
    await run("UPDATE v2_conversation SET character_id = ? WHERE id = 'c3'", characterId);
    await expect(persona()).resolves.toBeUndefined();
  });

  it.each(["夜の店", "帰り道", "ひなたと一緒に帰る"])(
    "場面は相手の話でも写り、指示文には入らない: %s",
    async (content) => {
      await addConversation();
      await addMemory("j1:0", content, "relation");
      await learn("j1", content, 10);
      expect((await readLearnedPreference(local.d1, "u1")).scenes?.value).toBe(content);
      await expect(readLearnedForPrompt(local.d1, "u1")).resolves.toBeUndefined();
    },
  );

  it.each([
    "会社員です",
    "職場は大阪",
    "大阪に住んでる",
    "俺は会社員です",
    "俺の職場は大阪だよ。",
    "趣味は読書と映画",
    "コーヒーが好き",
    "主夫です",
    "俺は主夫です",
    "仕事は主夫",
  ])("利用者自身の事は写る: %s", async (content) => {
    await addConversation();
    await addMemory("j1:0", content);
    await learn("j1", content, 10);
    await expect(persona()).resolves.toBe(content);
  });

  it("記憶の区分を relation に直すと人物像から外れる", async () => {
    await addConversation();
    await addMemory("j1:0", "会社員です");
    await learn("j1", "会社員です", 10);
    await run("UPDATE v2_memory SET category = 'relation' WHERE id = 'j1:0'");
    await expect(persona()).resolves.toBeUndefined();
  });

  it("遅れて届いた古い発言の記憶も足し、日時は大きい方を残す", async () => {
    await addConversation();
    await addMemory("j2:0", "朝が弱い");
    await learn("j2", "朝が弱い", 20);
    await addMemory("j1:0", "会社員です");
    await learn("j1", "会社員です", 10);
    const { persona: entry } = await readLearnedPreference(local.d1, "u1");
    expect(entry).toEqual({ value: "朝が弱い\n会社員です", source: "talk", updatedAt: 20 });
  });

  it("「元に戻す」で会話の人物像を戻しても、記憶とのつながりが残る", async () => {
    await addConversation();
    await addMemory("j1:0", "会社員です");
    await learn("j1", "会社員です", 10);
    await editThenUndo("persona", "手で書いた。");
    await expect(persona()).resolves.toBe("会社員です");
    await run("UPDATE v2_memory SET deleted_at = 40 WHERE id = 'j1:0'");
    await expect(persona()).resolves.toBeUndefined();
  });

  it.each([
    "俺のことはちゃんと呼んで",
    "俺のことはもっと呼んで",
    "俺のことはユウと呼んで",
    "俺のことはユウって呼んでほしくない",
    "俺のことはおっさんって呼んでたよね",
    "これからユウって呼んでね",
    "もうユウって呼んで",
    "名前でユウって呼んで",
    "妹が俺のことはバカって呼んで、笑ってた",
    "俺のことはもうって呼んで",
    "俺のことはバカって呼んで、笑ってたよね",
    "俺のことはバカって呼んで…笑ってたよね",
    "呼び方はユウって呼んで",
  ])("呼び名にしない: %s", async (content) => {
    await addConversation();
    await learn("none", content, 10);
    expect((await readLearnedPreference(local.d1, "u1")).callName).toBeNull();
  });

  it.each([
    "俺のことはユウって呼んで。",
    "俺のことはユウって呼んでね",
    "俺のことはユウって呼んでください",
    "俺のことは「ユウ」と呼んでほしい",
    "よろしくね。僕のことは「ユウ」って呼んで",
  ])("呼び名にする: %s", async (content) => {
    await addConversation();
    await learn("none", content, 10);
    expect((await readLearnedPreference(local.d1, "u1")).callName?.value).toBe("ユウ");
  });

  it.each(["最初に戻した", "札を全部外した"])("%s後は、前の履歴から札が戻らない", async (how) => {
    await addConversation();
    await refreshLikedTags(local.d1, "u1");
    if (how === "最初に戻した") await resetLearnedPreference(local.d1, "u1", 100);
    else await saveLearnedPreference(local.d1, "u1", "likedTags", "", 100);
    await refreshLikedTags(local.d1, "u1");
    expect((await readLearnedPreference(local.d1, "u1")).likedTags).toBeNull();
    // 後でまた話した分は数える
    await run("UPDATE v2_conversation SET updated_at = 200 WHERE id = 'c1'");
    await refreshLikedTags(local.d1, "u1");
    await refreshLikedTags(local.d1, "u1");
    expect((await readLearnedPreference(local.d1, "u1")).likedTags?.value).toBe("再会・甘々");
  });

  it("よく選ぶ札を「元に戻す」で戻しても、次の数え直しで消えない", async () => {
    await addConversation();
    await refreshLikedTags(local.d1, "u1");
    await editThenUndo("likedTags", "職場");
    await refreshLikedTags(local.d1, "u1");
    expect((await readLearnedPreference(local.d1, "u1")).likedTags?.value).toBe("再会・甘々");
  });

  it("最初に戻すと会話と出会うからおぼえた行だけが消え、手で書いた行は残る", async () => {
    await addConversation();
    await addMemory("j1:0", "会社員です");
    await addMemory("j1:1", "夜の店", "relation");
    await learn("j1", "俺のことはユウって呼んで。会社員です", 10);
    await saveLearnedPreference(local.d1, "u1", "likedTags", "職場", 20);
    await saveLearnedPreference(local.d1, "u1", "avoidedTags", "強気", 20);
    await saveLearnedPreference(local.d1, "u1", "voice", "低め", 20);

    await resetLearnedPreference(local.d1, "u1", 30);

    const after = await readLearnedPreference(local.d1, "u1");
    expect([after.callName, after.persona, after.scenes]).toEqual([null, null, null]);
    expect([after.likedTags, after.avoidedTags, after.voice]).toMatchObject([
      { value: "職場", source: "manual" },
      { value: "強気", source: "manual" },
      { value: "低め", source: "manual" },
    ]);
  });

  it("最初に戻すと出会うからおぼえた「よく選ぶ札」は消える", async () => {
    await addConversation();
    await refreshLikedTags(local.d1, "u1");
    await resetLearnedPreference(local.d1, "u1", 30);
    expect((await readLearnedPreference(local.d1, "u1")).likedTags).toBeNull();
  });

  it("空にした項目は、消す前の発言の抽出が遅れて終わっても戻らない", async () => {
    await addConversation();
    await addMemory("j1:0", "会社員です");
    await addMemory("j1:1", "教室の話", "relation");
    for (const key of ["callName", "persona", "scenes"] as const) {
      await saveLearnedPreference(local.d1, "u1", key, "", 100);
    }
    const learned = async () => {
      const { callName, persona, scenes } = await readLearnedPreference(local.d1, "u1");
      return [callName?.value, persona?.value, scenes?.value];
    };

    await learn("j1", "俺のことはユウって呼んで。会社員です", 100);
    await expect(learned()).resolves.toEqual([undefined, undefined, undefined]);

    await learn("j1", "俺のことはユウって呼んで。会社員です", 101);
    await expect(learned()).resolves.toEqual(["ユウ", "会社員です", "教室の話"]);
  });

  it("空にしていない項目は、古い発言からもおぼえる", async () => {
    await addConversation();
    await addMemory("j1:0", "会社員です");
    await saveLearnedPreference(local.d1, "u1", "callName", "", 100);
    await learn("j1", "俺のことはユウって呼んで。会社員です", 50);
    expect((await readLearnedPreference(local.d1, "u1")).callName).toBeNull();
    await expect(persona()).resolves.toBe("会社員です");
  });

  // 「元に戻す」の控えを除いて比べる時の絞り込み
  const WITHOUT_UNDO = "\"key\" NOT LIKE 'undo%'";
  const rows = async (userId: string, filter = "1") =>
    (
      await local.d1
        .prepare(
          'SELECT "key", value FROM v2_learned_preference ' +
            `WHERE user_id = ? AND ${filter} ORDER BY "key"`,
        )
        .bind(userId)
        .all<{ key: string; value: string }>()
    ).results;

  it("アカウントを消すとその人の行は 0 件で、別の人の行は残る", async () => {
    await saveLearnedPreference(local.d1, "u1", "callName", "ユウ", 1);
    await saveLearnedPreference(local.d1, "u2", "callName", "ハル", 1);
    await deleteAccountCascade(local.d1, ["u1"]);
    await expect(rows("u1")).resolves.toEqual([]);
    await expect(rows("u2", WITHOUT_UNDO)).resolves.toEqual([{ key: "callName", value: "ハル" }]);
  });

  it("キャラを消すとその子の記憶を指す分だけが消え、手で書いた行と別の人の行は残る", async () => {
    const gone = await addConversation("c1");
    await addConversation("c2");
    await addConversation("c3", "u2");
    await addMemory("j1:0", "会社員です");
    await addMemory("j1:1", "仕事帰りに話す", "relation");
    await addMemory("j2:0", "朝が弱い", "long", "c2");
    await addMemory("j3:0", "コーヒーが好き", "long", "c3");
    await learn("j1", "会社員です", 10);
    await learnPreferenceFromTalk(local.d1, {
      id: "j2",
      userId: "u1",
      conversationId: "c2",
      content: "朝が弱い",
      createdAt: 20,
    });
    await learnPreferenceFromTalk(local.d1, {
      id: "j3",
      userId: "u2",
      conversationId: "c3",
      content: "コーヒーが好き",
      createdAt: 30,
    });
    await saveLearnedPreference(local.d1, "u1", "callName", "ユウ", 40);
    await expect(rows("u1", WITHOUT_UNDO)).resolves.toEqual([
      { key: "callName", value: "ユウ" },
      { key: "persona", value: "j1:0\nj2:0" },
      { key: "scenes", value: "j1:1" },
    ]);

    await expect(deleteCharacterCascade(local.d1, gone, "u1")).resolves.toMatchObject({ ok: true });

    // 場面は指す記憶が無くなったので行ごと消える
    await expect(rows("u1", WITHOUT_UNDO)).resolves.toEqual([
      { key: "callName", value: "ユウ" },
      { key: "persona", value: "j2:0" },
    ]);
    await expect(rows("u2")).resolves.toEqual([{ key: "persona", value: "j3:0" }]);
  });

  it("抽出の間にアカウントが消えたら、何も書かない", async () => {
    // 消した会話の id は使い直せんので、この試験だけの id にする
    await addConversation("c9");
    await deleteAccountCascade(local.d1, ["u1"]);
    await learnPreferenceFromTalk(local.d1, {
      id: "j9",
      userId: "u1",
      conversationId: "c9",
      content: "俺のことはユウって呼んで。",
      createdAt: 10,
    });
    await expect(rows("u1")).resolves.toEqual([]);
  });
});
