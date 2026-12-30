// @vitest-environment node
// RIT-216: 場一覧と表示データ（発言者名つき履歴）の検証。
import {
  addGroupMember,
  createGroup,
  listGroups,
  readGroupSetting,
  saveGroupMessage,
} from "@v2/db";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

const mocks = vi.hoisted((): { env: Record<string, unknown> } => ({ env: {} }));

vi.mock("cloudflare:workers", () => ({ waitUntil: () => undefined }));
vi.mock("./platform", () => ({ getPlatform: async () => ({ env: mocks.env }) }));
vi.mock("./character-data.server", () => ({
  readCharacter: async (id: string) => ({ ok: { name: id, systemPrompt: "" } }),
}));

import { openLocalD1, type LocalD1 } from "../../../../packages/db/src/test/local-d1";

import { readGroupEvents } from "../lib/group-events";

import {
  handleCreateGroup,
  handleGroupMessages,
  handleGroupSetting,
  loadGroupView,
} from "./api-group";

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
    const { groupId } = await setup(local);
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
    const view = await loadGroupView(local.db, groupId, async (id) => NAMES[id] ?? null);
    expect(view?.members.map((m) => m.name)).toEqual(["爺や", "小娘"]);
    expect(view?.messages.map((m) => m.speakerName)).toEqual([null, "爺や"]);
  });

  it("抜けた（削除された）子の発言は、ユーザーの発言にしない", async () => {
    const { groupId } = await setup(local);
    await saveGroupMessage(local.db, {
      groupId,
      speakerCharacterId: "gone",
      content: "またね",
      now: 2,
    });
    const view = await loadGroupView(local.db, groupId, async (id) => NAMES[id] ?? null);
    expect(view?.messages.map((m) => m.speakerName)).toContain("削除された子");
  });

  it("存在しない場は null", async () => {
    expect(await loadGroupView(local.db, "nope", async () => null)).toBeNull();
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
    (await loadGroupView(local.db, groupId, async (id) => NAMES[id] ?? null))?.messages ?? [];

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
    const view = await loadGroupView(local.db, groupId, async () => null);
    expect(view?.group).toMatchObject({ replyCount: 3, showInner: false, userRole: "先輩" });
    expect((await patch({ userRole: "17歳" })).status).toBe(422);
  });
});
