// @vitest-environment node
// RIT-216: 場一覧と表示データ（発言者名つき履歴）の検証。
import {
  addGroupMember,
  createGroup,
  deleteCharacterCascade,
  ensureLocalUser,
  listGroupContinuations,
  listGroupHistory,
  listGroups,
  readGroupSetting,
  saveGroupMessage,
} from "@v2/db";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

const mocks = vi.hoisted((): { env: Record<string, unknown>; deleted: Set<string> } => ({
  env: {},
  deleted: new Set(),
}));

vi.mock("cloudflare:workers", () => ({ waitUntil: () => undefined }));
vi.mock("./platform", () => ({ getPlatform: async () => ({ env: mocks.env }) }));
vi.mock("./character-data.server", () => ({
  readCharacter: async (id: string) =>
    mocks.deleted.has(id) ? { ok: null } : { ok: { name: id, systemPrompt: "" } },
}));
vi.mock("./openrouter-lookup", async (importOriginal) => ({
  ...(await importOriginal<typeof OpenRouterLookup>()),
  createProviderLookup: () => async () => null,
}));
vi.mock("@v2/engine", async (importOriginal) => {
  const { FakeListChatModel } = await import("@langchain/core/utils/testing");
  return {
    ...(await importOriginal<typeof Engine>()),
    createOpenRouterModel: () => new FakeListChatModel({ responses: ["はい"] }),
  };
});

import { openLocalD1, type LocalD1 } from "../../../../packages/db/src/test/local-d1";

import { readGroupEvents } from "../lib/group-event";

import {
  handleCreateGroup,
  handleGroupMessages,
  handleGroupSetting,
  loadGroupView,
} from "./api-group";

import type * as OpenRouterLookup from "./openrouter-lookup";
import type * as Engine from "@v2/engine";

const NAMES: Record<string, string> = { "char-a": "爺や", "char-b": "小娘" };

const setup = async (local: LocalD1, userId = `u-${crypto.randomUUID()}`) => {
  const groupId = await createGroup(local.db, {
    userId,
    title: "二人の場",
    promptVersion: "test",
    now: 1,
  });
  for (const [i, id] of ["char-a", "char-b"].entries()) {
    await addGroupMember(local.db, { groupId, characterId: id, position: i, now: 1 });
  }
  return { groupId, userId };
};

describe("listGroups", () => {
  let local: LocalD1;

  beforeEach(async () => {
    local = await openLocalD1();
  });

  afterEach(async () => {
    await local.dispose();
  });

  it("自分の場だけがメンバーIDつきで返る", async () => {
    const { groupId, userId } = await setup(local);
    await createGroup(local.db, {
      userId: `u-other-${crypto.randomUUID()}`,
      title: "他人の場",
      promptVersion: "test",
      now: 2,
    });
    const groups = await listGroups(local.db, userId);
    expect(groups).toHaveLength(1);
    expect(groups[0].id).toBe(groupId);
    expect(groups[0].memberIds).toEqual(["char-a", "char-b"]);
  });
});

describe("loadGroupView", () => {
  let local: LocalD1;

  beforeEach(async () => {
    local = await openLocalD1();
  });

  afterEach(async () => {
    await local.dispose();
  });

  it("発言がどのキャラのものか分かる speakerName が付く", async () => {
    const { groupId, userId } = await setup(local);
    await saveGroupMessage(local.db, {
      groupId,
      speakerCharacterId: null,
      content: "こんにちは",
      now: 2,
    });
    await saveGroupMessage(local.db, {
      groupId,
      speakerCharacterId: "char-a",
      content: "ほう、元気か",
      now: 3,
    });
    const view = await loadGroupView(local.db, groupId, userId, async (id) => NAMES[id] ?? null);
    expect(view?.members.map((m) => m.name)).toEqual(["爺や", "小娘"]);
    expect(view?.messages.map((m) => m.speakerName)).toEqual([null, "爺や"]);
  });

  it("抜けた（削除された）子の発言は、ユーザーの発言にしない", async () => {
    const { groupId, userId } = await setup(local);
    await saveGroupMessage(local.db, {
      groupId,
      speakerCharacterId: "gone",
      content: "またね",
      now: 2,
    });
    const view = await loadGroupView(local.db, groupId, userId, async (id) => NAMES[id] ?? null);
    expect(view?.messages.map((m) => m.speakerName)).toContain("削除された子");
  });

  it("削除した子は顔ぶれに出さず、id を名前にしない", async () => {
    const { groupId, userId } = await setup(local);
    await saveGroupMessage(local.db, {
      groupId,
      speakerCharacterId: "char-a",
      content: "またね",
      now: 2,
    });
    const some = await loadGroupView(local.db, groupId, userId, async (id) =>
      id === "char-b" ? "小娘" : null,
    );
    expect(some?.members).toEqual([{ characterId: "char-b", name: "小娘", avatar: null }]);
    expect(some?.messages.map((m) => m.speakerName)).toEqual(["削除された子"]);
    const none = await loadGroupView(local.db, groupId, userId, async () => null);
    expect(none?.members).toEqual([]);
    expect(none?.messages).toHaveLength(1);
  });

  it("存在しない場は null", async () => {
    expect(await loadGroupView(local.db, "nope", "local", async () => null)).toBeNull();
  });
});

describe("子を削除した後の場", () => {
  let local: LocalD1;

  beforeEach(async () => {
    local = await openLocalD1();
    await ensureLocalUser(local.db);
  });

  afterEach(async () => {
    await local.dispose();
  });

  // 削除はメンバーの行も消すので、行を手で残した見本では確かめにならない。本物の削除を通す
  const seed = async () => {
    const ids = [`rei-${crypto.randomUUID()}`, `yoyo-${crypto.randomUUID()}`];
    for (const id of ids) {
      await local.d1
        .prepare(
          "INSERT INTO character (id,user_id,name,system_prompt,greeting,tags,created_at) " +
            "VALUES (?, 'local', ?, '', '', '[]', 0)",
        )
        .bind(id, id)
        .run();
    }
    const groupId = await createGroup(local.db, {
      userId: "local",
      title: "夜の場",
      promptVersion: "test",
      now: 1,
    });
    for (const [position, characterId] of ids.entries()) {
      await addGroupMember(local.db, { groupId, characterId, position, now: 1 });
    }
    await saveGroupMessage(local.db, {
      groupId,
      speakerCharacterId: ids[0],
      content: "またね",
      now: 2,
    });
    return { groupId, ids };
  };
  const loadName = async (id: string) =>
    (
      await local.d1.prepare("SELECT name FROM character WHERE id = ?").bind(id).first<{
        name: string;
      }>()
    )?.name ?? null;
  const memberIdsOf = async (groupId: string) => [
    (await listGroups(local.db, "local")).find((g) => g.id === groupId)?.memberIds,
    (await listGroupContinuations(local.db, "local")).find((g) => g.id === groupId)?.memberIds,
  ];

  it("1 人を削除すると、残った子だけが顔ぶれに出て、過去の発言は残る", async () => {
    const { groupId, ids } = await seed();
    expect((await deleteCharacterCascade(local.d1, ids[0], "local")).ok).toBe(true);

    const view = await loadGroupView(local.db, groupId, "local", loadName);
    expect(view?.members).toEqual([{ characterId: ids[1], name: ids[1], avatar: null }]);
    expect(view?.messages.map((m) => m.speakerName)).toEqual(["削除された子"]);
    expect(await memberIdsOf(groupId)).toEqual([[ids[1]], [ids[1]]]);
  });

  it("全員を削除しても場は見つかり、顔ぶれが空で過去の発言が残る", async () => {
    const { groupId, ids } = await seed();
    for (const id of ids) await deleteCharacterCascade(local.d1, id, "local");

    const view = await loadGroupView(local.db, groupId, "local", loadName);
    expect(view?.members).toEqual([]);
    expect(view?.messages.map((m) => m.content)).toEqual(["またね"]);
    expect(await memberIdsOf(groupId)).toEqual([[], []]);
    expect(await loadGroupView(local.db, groupId, "someone-else", loadName)).toBeNull();
  });

  const send = (groupId: string) =>
    handleGroupMessages(
      new Request("https://example.com/api", {
        method: "POST",
        body: JSON.stringify({ content: "また来たよ" }),
      }),
      groupId,
    );
  const countMessages = async (groupId: string) =>
    (await listGroupHistory(local.db, groupId)).length;

  it.each([
    [2, 200, 2, 4],
    [1, 200, 1, 3],
    [0, 409, 0, 1],
  ])("居る子が %i 人なら %i で返事は %i 件", async (remaining, status, replies, stored) => {
    mocks.env = { DB: local.d1 };
    const { groupId, ids } = await seed();
    for (const id of ids.slice(remaining)) {
      await deleteCharacterCascade(local.d1, id, "local");
      mocks.deleted.add(id);
    }

    const response = await send(groupId);
    expect(response.status).toBe(status);
    let replied = 0;
    if (response.ok) {
      for await (const event of readGroupEvents(response.body!)) {
        if (event.type === "reply") replied += 1;
      }
    } else {
      expect(await response.json()).toEqual({ message: "みんな削除されたグループです。" });
    }
    expect(replied).toBe(replies);
    // 始めの 1 件に、受け付けた時だけ自分の発言と返事が足される
    expect(await countMessages(groupId)).toBe(stored);
  });

  it("他人のグループは読めず、送っても発言が増えない", async () => {
    mocks.env = { DB: local.d1 };
    const groupId = await createGroup(local.db, {
      userId: "someone-else",
      title: "よその場",
      promptVersion: "test",
      now: 1,
    });
    const got = await handleGroupMessages(new Request("https://example.com/api"), groupId);
    expect(got.status).toBe(404);
    expect((await send(groupId)).status).toBe(404);
    expect(await countMessages(groupId)).toBe(0);
  });
});

describe("handleCreateGroup", () => {
  let local: LocalD1;

  beforeEach(async () => {
    local = await openLocalD1();
    mocks.env = { DB: local.d1 };
  });

  afterEach(async () => {
    await local.dispose();
  });

  const post = (extra: Record<string, unknown>) =>
    handleCreateGroup(
      new Request("https://example.com/api/groups", {
        method: "POST",
        body: JSON.stringify({ title: "二人の場", characterIds: ["char-a", "char-b"], ...extra }),
      }),
    );

  it("場面・立場・主導を保存する", async () => {
    const setting = { scene: "金曜の夜、部屋", userRole: "先輩", lead: "user" };
    const response = await post(setting);
    expect(response.status).toBe(201);
    const { id } = z.object({ id: z.string() }).parse(await response.json());
    expect(await readGroupSetting(local.db, id)).toEqual(setting);
  });

  it.each([
    ["title", 101, "グループの題は 100 文字までです。"],
    ["scene", 2001, "場面は 2,000 文字までです。"],
    ["userRole", 101, "あなたの立場は 100 文字までです。"],
  ])("%s が %i 文字なら、超過の理由で 400", async (field, length, message) => {
    const response = await post({ [field]: "あ".repeat(length) });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ message });
  });

  it.each(["title", "scene", "userRole"])("%s が 18 歳未満を思わせる時は 422", async (field) => {
    expect((await post({ [field]: "17歳" })).status).toBe(422);
  });
});

describe("グループの発言と返事", () => {
  let local: LocalD1;
  let groupId: string;

  beforeEach(async () => {
    local = await openLocalD1();
    mocks.env = { DB: local.d1, APP_ENV: "test", V2_FAKE_MODEL: "1" };
    ({ groupId } = await setup(local, "local"));
  });

  afterEach(async () => {
    await local.dispose();
  });

  const send = (method: string, body: unknown) =>
    handleGroupMessages(
      new Request("https://example.com/api/groups/g/messages", {
        method,
        body: JSON.stringify(body),
      }),
      groupId,
    );

  const events = async (response: Response) => {
    const found = [];
    for await (const event of readGroupEvents(response.body!)) found.push(event);
    return found;
  };

  const rows = async () =>
    (await loadGroupView(local.db, groupId, "local", async (id) => NAMES[id] ?? null))?.messages ??
    [];

  it("返事を 1 人分ずつ流し、本文の無い送り直しは利用者の発言を増やさない", async () => {
    const first = await events(await send("POST", { content: "ただいま" }));
    expect(first.map((e) => e.type)).toEqual([
      "user",
      "speaker",
      "reply",
      "speaker",
      "reply",
      "done",
    ]);
    await events(await send("POST", { speakers: ["char-b"] }));
    expect((await rows()).filter((m) => m.speakerCharacterId === null)).toHaveLength(1);
    expect((await rows()).at(-1)?.speakerCharacterId).toBe("char-b");
  });

  it("書き直しは、その発言から後ろを差し替える", async () => {
    await events(await send("POST", { content: "一" }));
    await events(await send("POST", { content: "二", rewindTo: 1 }));
    const contents = (await rows()).filter((m) => m.speakerCharacterId === null);
    expect(contents.map((m) => m.content)).toEqual(["二"]);
  });

  it("18 歳未満を思わせる発言は保存しない", async () => {
    expect((await send("POST", { content: "17歳" })).status).toBe(422);
    expect(await rows()).toEqual([]);
  });

  it("選んだ返事を直前の返事にする。古い返事は差し替えない", async () => {
    await events(await send("POST", { content: "やあ" }));
    const last = (await rows()).at(-1)!;
    expect((await send("PUT", { turn: last.turn - 1, content: "別" })).status).toBe(409);
    expect((await send("PUT", { turn: last.turn, content: "別" })).status).toBe(200);
    expect((await rows()).at(-1)?.content).toBe("別");
  });

  it("参加していた子が全員居なくなっても場は読めて、送れない", async () => {
    await local.d1.prepare("DELETE FROM v2_group_member WHERE group_id = ?").bind(groupId).run();
    const read = new Request("https://example.com/api/groups/g/messages");
    expect((await handleGroupMessages(read, groupId)).status).toBe(200);
    expect((await send("POST", { content: "やあ" })).status).toBe(409);
  });

  it("設定を保存し、18 歳未満を思わせる立場は断る", async () => {
    const patch = (body: unknown) =>
      handleGroupSetting(
        new Request("https://example.com/api/groups/g", {
          method: "PATCH",
          body: JSON.stringify(body),
        }),
        groupId,
      );
    expect((await patch({ replyCount: 3, showInner: false, userRole: "先輩" })).status).toBe(200);
    const view = await loadGroupView(local.db, groupId, "local", async () => null);
    expect(view?.group).toMatchObject({ replyCount: 3, showInner: false, userRole: "先輩" });
    expect((await patch({ userRole: "17歳" })).status).toBe(422);
  });
});
