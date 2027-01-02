// @vitest-environment node
import { AIMessageChunk } from "@langchain/core/messages";
import { FakeListChatModel } from "@langchain/core/utils/testing";
import {
  addGroupMember,
  createGroup,
  listGroupHistory,
  listGroupMemories,
  saveGroupMessage,
} from "@v2/db";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  FRESH_LOCAL_D1_TIMEOUT_MS,
  openLocalD1,
  type LocalD1,
} from "../../../../packages/db/src/test/local-d1";

import { MINOR_PROMPT_LINE } from "./minor-guard";
import { pickNextSpeaker, postUserToGroup, regenerateGroupReply, runGroupTurn } from "./group-turn";

const CHARACTERS: Record<string, { name: string; systemPrompt: string }> = {
  "char-a": { name: "爺や", systemPrompt: "あなたは爺やです。一人称は「わし」。" },
  "char-b": { name: "小娘", systemPrompt: "あなたは小娘です。一人称は「あたし」。" },
  "char-c": { name: "無口", systemPrompt: "あなたは無口です。一人称は「ボク」。" },
};

const makeModel = (responder: (speaker: string) => string, prompts: string[] = []) =>
  new (class extends FakeListChatModel {
    override async invoke(input: { role: string; content: string }[]) {
      const prompt = input[0]?.content ?? "";
      prompts.push(prompt);
      const speaker =
        Object.entries(CHARACTERS).find(([, c]) => prompt.includes(c.systemPrompt))?.[0] ?? "?";
      return new AIMessageChunk(responder(speaker));
    }
  })({ responses: ["unused"] });

const setup = async (local: LocalD1) => {
  const groupId = await createGroup(local.db, {
    userId: "u-group-turn",
    title: "3人の場",
    promptVersion: "test",
    now: 1,
  });
  for (const [i, id] of ["char-a", "char-b", "char-c"].entries()) {
    await addGroupMember(local.db, { groupId, characterId: id, position: i, now: 1 });
  }
  return groupId;
};

describe("pickNextSpeaker", () => {
  it("直前の発言者を外し、発言回数の最少者を取る", () => {
    const members = ["a", "b", "c"];
    expect(pickNextSpeaker(members, [])).toBe("a");
    expect(pickNextSpeaker(members, [{ speakerCharacterId: "a" }])).toBe("b");
    expect(
      pickNextSpeaker(members, [
        { speakerCharacterId: "a" },
        { speakerCharacterId: "b" },
        { speakerCharacterId: "a" },
      ]),
    ).toBe("c");
  });
});

describe("runGroupTurn", () => {
  let local: LocalD1;
  let groupId: string;

  beforeEach(async () => {
    local = await openLocalD1();
    groupId = await setup(local);
  }, FRESH_LOCAL_D1_TIMEOUT_MS);

  afterEach(async () => {
    await local.dispose();
  });

  it("model が受ける指示文に 18 歳未満を出さない行がある", async () => {
    let received = "";
    const model = new (class extends FakeListChatModel {
      override async invoke(input: { role: string; content: string }[]) {
        received = input[0]?.content ?? "";
        return new AIMessageChunk("うん");
      }
    })({ responses: ["unused"] });
    await runGroupTurn(
      { db: local.db, model, loadCharacter: async (id) => CHARACTERS[id] ?? null, now: () => 1 },
      { groupId },
    );
    expect(received).toContain(MINOR_PROMPT_LINE);
  });

  it("3人の場で20ターン回して全員が1回以上話し、同じ人が5回連続で話さん", async () => {
    const deps = {
      db: local.db,
      model: makeModel((s) => `「${s}の発言」`),
      loadCharacter: async (id: string) => CHARACTERS[id] ?? null,
      now: () => 1,
    };
    const speakers: string[] = [];
    for (let i = 0; i < 20; i++) {
      const result = await runGroupTurn(deps, { groupId });
      expect(result).not.toBeNull();
      speakers.push(result?.speakerCharacterId ?? "");
    }
    for (const id of ["char-a", "char-b", "char-c"]) {
      expect(speakers.filter((s) => s === id).length).toBeGreaterThanOrEqual(1);
    }
    for (let i = 4; i < speakers.length; i++) {
      expect(new Set(speakers.slice(i - 4, i + 1)).size).toBeGreaterThan(1);
    }
    const history = await listGroupHistory(local.db, groupId);
    expect(history).toHaveLength(20);
  });

  it("場面・立場・主導は、選んだ物だけが指示文に入る", async () => {
    const prompts: string[] = [];
    const run = async (id: string) =>
      runGroupTurn(
        {
          db: local.db,
          model: makeModel(() => "はい", prompts),
          loadCharacter: async (characterId: string) => CHARACTERS[characterId] ?? null,
          now: () => 1,
        },
        { groupId: id },
      );

    await run(groupId);
    expect(prompts[0]).not.toMatch(/場面:|ユーザーの立場:|この場の主導:/);

    const id = await createGroup(local.db, {
      userId: "u-group-turn",
      title: "設定のある場",
      scene: "金曜の夜、部屋",
      userRole: "先輩",
      lead: "member",
      promptVersion: "test",
      now: 1,
    });
    await addGroupMember(local.db, { groupId: id, characterId: "char-a", position: 0, now: 1 });
    await run(id);
    expect(prompts[1]).toContain("場面: 金曜の夜、部屋");
    expect(prompts[1]).toContain("ユーザーの立場: 先輩");
    expect(prompts[1]).toContain("この場の主導: キャラクター");
  });

  it("その場にいなかったキャラは場の出来事を知らん", async () => {
    const deps = {
      db: local.db,
      model: makeModel(() => "テスト発言"),
      loadCharacter: async (id: string) => CHARACTERS[id] ?? null,
      now: () => 1,
    };
    await postUserToGroup(local.db, { groupId, content: "みんなで祭りへ行った", now: 1 });
    await runGroupTurn(deps, { groupId });
    for (const id of ["char-a", "char-b", "char-c"]) {
      const memories = await listGroupMemories(local.db, { groupId, characterId: id });
      expect(memories.some((m) => m.includes("祭り"))).toBe(true);
    }
    // char-z は場のメンバーではないので何も記録されん
    expect(await listGroupMemories(local.db, { groupId, characterId: "char-z" })).toHaveLength(0);
  });

  it("キャラの声が混ざった発言は件数として記録される", async () => {
    // 一人称「わし」のキャラが「わたし」と喋ったら混ざり判定になる
    const deps = {
      db: local.db,
      model: makeModel((s) =>
        s === "char-a"
          ? "「わたしは負けない」と言う"
          : s === "char-b"
            ? "「あたし、元気だよ」"
            : "「ボクも元気」",
      ),
      loadCharacter: async (id: string) => CHARACTERS[id] ?? null,
      now: () => 1,
    };
    const mismatched: number[] = [];
    for (let i = 0; i < 3; i++) {
      mismatched.push((await runGroupTurn(deps, { groupId }))?.voiceMismatch ?? -1);
    }
    const history = await listGroupHistory(local.db, groupId);
    expect(history.map((h) => h.voiceMismatch)).toEqual(mismatched);
    expect(history[0].voiceMismatch).toBe(1);
    expect(history[1].voiceMismatch).toBe(0);
  });

  it("声の調子のしるしは保存・表示する発言に残らん（RIT-212）", async () => {
    const deps = {
      db: local.db,
      model: makeModel(() => "<tone>whisper</tone><dialogue>あ</dialogue>"),
      loadCharacter: async (id: string) => CHARACTERS[id] ?? null,
      now: () => 1,
    };
    const result = await runGroupTurn(deps, { groupId });
    expect(result?.text).toBe("あ");
    const history = await listGroupHistory(local.db, groupId);
    for (const row of history) {
      expect(row.content).not.toContain("tone");
      expect(row.content).not.toContain("whisper");
    }
  });
});

describe("返事の失敗と止める", () => {
  let local: LocalD1;
  let groupId: string;

  beforeEach(async () => {
    local = await openLocalD1();
    groupId = await setup(local);
  }, FRESH_LOCAL_D1_TIMEOUT_MS);

  afterEach(async () => {
    await local.dispose();
  });

  const deps = (responder: (speaker: string) => string) => ({
    db: local.db,
    model: makeModel(responder),
    loadCharacter: async (id: string) => CHARACTERS[id] ?? null,
    now: () => 1,
  });

  // 2 人目が失敗しても 1 人目と利用者の発言は残る
  it("1 人の失敗で、先に届いた返事と打った文を消さない", async () => {
    let calls = 0;
    const turnDeps = deps(() => {
      if (calls++ === 1) throw new Error("upstream");
      return "うん。";
    });
    await postUserToGroup(local.db, { groupId, content: "ただいま", now: 1 });
    await runGroupTurn(turnDeps, { groupId });
    await runGroupTurn(turnDeps, { groupId }).catch(() => null);
    const rows = await listGroupHistory(local.db, groupId);
    expect(rows.map((r) => r.speakerCharacterId)).toEqual([null, "char-a"]);
  });

  it("指名した子が話し、参加していない子は話さない", async () => {
    const turnDeps = deps(() => "うん。");
    expect(
      (await runGroupTurn(turnDeps, { groupId, speakerCharacterId: "char-c" }))?.speakerCharacterId,
    ).toBe("char-c");
    expect(await runGroupTurn(turnDeps, { groupId, speakerCharacterId: "gone" })).toBeNull();
  });

  it("止めたあとの返事は保存しない", async () => {
    const abort = new AbortController();
    const turnDeps = deps(() => {
      abort.abort();
      return "うん。";
    });
    await expect(runGroupTurn(turnDeps, { groupId, signal: abort.signal })).rejects.toThrow();
    expect(await listGroupHistory(local.db, groupId)).toEqual([]);
  });

  it("心の声は本文に札を残し、記憶と次の指示文には出さない", async () => {
    const prompts: string[] = [];
    const turnDeps = {
      ...deps(() => "unused"),
      model: makeModel(() => "<dialogue>やあ</dialogue><inner>ひみつ</inner>", prompts),
    };
    const first = await runGroupTurn(turnDeps, { groupId });
    expect(first?.text).toBe("やあ<inner>ひみつ</inner>");
    await runGroupTurn(turnDeps, { groupId });
    expect(prompts[1]).toContain("爺や: やあ");
    expect(prompts[1]).not.toContain("ひみつ");
  });

  it("雰囲気は選んだ時だけ指示文に入る", async () => {
    const prompts: string[] = [];
    const turnDeps = { ...deps(() => "unused"), model: makeModel(() => "はい", prompts) };
    await runGroupTurn(turnDeps, { groupId });
    await runGroupTurn(turnDeps, { groupId, mood: "親しい" });
    expect(prompts[0]).not.toContain("雰囲気:");
    expect(prompts[1]).toContain("雰囲気: 親しい");
  });

  it("再生成は直前の返事を同じ子の返事に差し替え、失敗したら残す", async () => {
    await runGroupTurn(
      deps(() => "最初"),
      { groupId },
    );
    const next = await regenerateGroupReply(
      deps(() => "次"),
      { groupId },
    );
    expect(next).toMatchObject({ speakerCharacterId: "char-a", text: "次", turn: 1 });
    await regenerateGroupReply(
      deps(() => {
        throw new Error("upstream");
      }),
      { groupId },
    ).catch(() => null);
    expect((await listGroupHistory(local.db, groupId)).map((r) => r.content)).toEqual(["次"]);
    expect(await listGroupMemories(local.db, { groupId, characterId: "char-a" })).toEqual([
      "爺や: 次",
    ]);
  });
});

describe("作り直しと書き直し", () => {
  let local: LocalD1;
  let groupId: string;
  let clock = 10;

  beforeEach(async () => {
    local = await openLocalD1();
    groupId = await setup(local);
  }, FRESH_LOCAL_D1_TIMEOUT_MS);

  afterEach(async () => {
    await local.dispose();
  });

  const deps = (responder: () => string, prompts: string[] = []) => ({
    db: local.db,
    model: makeModel(responder, prompts),
    loadCharacter: async (id: string) => CHARACTERS[id] ?? null,
    now: () => (clock += 1),
  });

  const memories = () => listGroupMemories(local.db, { groupId, characterId: "char-a" });

  it("作り直しの指示文に捨てる返事を載せず、同じ文の別の返事の記憶は残す", async () => {
    await runGroupTurn(
      deps(() => "同じ"),
      { groupId, speakerCharacterId: "char-a" },
    );
    await runGroupTurn(
      deps(() => "同じ"),
      { groupId, speakerCharacterId: "char-a" },
    );
    await runGroupTurn(
      deps(() => "捨てる返事"),
      { groupId, speakerCharacterId: "char-a" },
    );
    const prompts: string[] = [];
    await regenerateGroupReply(
      deps(() => "新しい", prompts),
      { groupId },
    );
    expect(prompts[0]).not.toContain("捨てる返事");
    expect(await memories()).toEqual(["爺や: 同じ", "爺や: 同じ", "爺や: 新しい"]);
  });

  it("作り直した行の実行先は、新しい返事の物になる", async () => {
    const withId = (id: string) => ({
      ...deps(() => "はい"),
      model: new (class extends FakeListChatModel {
        override async invoke() {
          return new AIMessageChunk({ content: "はい", id });
        }
      })({ responses: ["unused"] }),
      providerLookup: async (upstreamId: string) => `prov-${upstreamId}`,
    });
    await runGroupTurn(withId("gen-old"), { groupId });
    await regenerateGroupReply(withId("gen-new"), { groupId });
    expect((await listGroupHistory(local.db, groupId))[0]?.provider).toBe("prov-gen-new");
  });

  it("書き直しの保存に失敗しても、元の会話が残る", async () => {
    await postUserToGroup(local.db, { groupId, content: "一", now: 2 });
    await runGroupTurn(
      deps(() => "返事"),
      { groupId },
    );
    // 手元の D1 は他の試験と共有なので、この場の行だけで失敗させ、必ず外す
    await local.d1
      .prepare(
        `CREATE TRIGGER fail_rewrite BEFORE INSERT ON v2_group_message WHEN NEW.group_id = '${groupId}' BEGIN SELECT RAISE(ABORT, 'x'); END`,
      )
      .run();
    try {
      await expect(
        postUserToGroup(local.db, { groupId, content: "二", rewindTo: 1 }),
      ).rejects.toThrow();
    } finally {
      await local.d1.prepare("DROP TRIGGER fail_rewrite").run();
    }
    expect((await listGroupHistory(local.db, groupId)).map((r) => r.content)).toEqual([
      "一",
      "返事",
    ]);
    expect(await memories()).toHaveLength(2);
  });
});

describe("削除した子がいる場", () => {
  let local: LocalD1;

  beforeEach(async () => {
    local = await openLocalD1();
  }, FRESH_LOCAL_D1_TIMEOUT_MS);

  afterEach(async () => {
    await local.dispose();
  });

  // メンバーの行だけが残っていても、居る子で回し、内部の id を指示文へ入れない
  it("消えた子を話し手に選ばず、過去の発言は「削除された子」として渡す", async () => {
    const groupId = await setup(local);
    await saveGroupMessage(local.db, {
      groupId,
      speakerCharacterId: "char-a",
      content: "またね",
      now: 2,
    });
    let received = "";
    const model = new (class extends FakeListChatModel {
      override async invoke(input: { role: string; content: string }[]) {
        received = input[0]?.content ?? "";
        return new AIMessageChunk("うん");
      }
    })({ responses: ["unused"] });
    const loadCharacter = async (id: string) => (id === "char-a" ? null : (CHARACTERS[id] ?? null));

    const speakers = [];
    for (let i = 0; i < 3; i++) {
      const result = await runGroupTurn({ db: local.db, model, loadCharacter }, { groupId });
      speakers.push(result?.speakerCharacterId);
    }

    expect(speakers).toEqual(["char-b", "char-c", "char-b"]);
    expect(received).toContain("削除された子: またね");
    expect(received).toContain("同じ場のメンバー: 小娘、無口\n");
    expect(received).not.toContain("char-a");
  });
});
