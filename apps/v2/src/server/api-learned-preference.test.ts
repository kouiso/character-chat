// /api/preferences の入力の上限・18歳未満の確認・最初に戻すを実 D1 で見る。
// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  FRESH_LOCAL_D1_TIMEOUT_MS,
  openLocalD1,
  type LocalD1,
} from "../../../../packages/db/src/test/local-d1";

const platform = vi.hoisted(() => ({ env: {} as Record<string, unknown> }));
vi.mock("./platform", () => ({ getPlatform: async () => platform }));

const {
  handlePreferenceReadRequest,
  handlePreferenceResetRequest,
  handlePreferenceUndoRequest,
  handlePreferenceWriteRequest,
} = await import("./api-learned-preference");

let local: LocalD1;

beforeAll(async () => {
  local = await openLocalD1();
  platform.env = { DB: local.d1 };
}, FRESH_LOCAL_D1_TIMEOUT_MS);

beforeEach(async () => {
  // 手で書いた項目は最初に戻しても残るので、表を直に空にする
  await local.d1.batch([
    local.d1.prepare("DELETE FROM v2_learned_preference"),
    local.d1.prepare("DELETE FROM v2_user_settings"),
  ]);
});

afterAll(async () => {
  await handlePreferenceResetRequest();
  await local?.dispose();
});

const EDIT_ID = "00000000-0000-4000-8000-000000000001";
const request = (method: "PATCH" | "POST", body: object) =>
  new Request("https://x/api/preferences", {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ editId: EDIT_ID, ...body }),
  });
const patch = (body: object) => handlePreferenceWriteRequest(request("PATCH", body));
const undo = (body: object) => handlePreferenceUndoRequest(request("POST", body));
// 会話や出会うから覚えた行は、この API では書けないので直に入れる
const learned = (key: string, value: string, source: "talk" | "meet") =>
  local.d1
    .prepare("INSERT INTO v2_learned_preference VALUES ('local', ?, ?, ?, 5)")
    .bind(key, value, source)
    .run();
const read = async () => (await handlePreferenceReadRequest()).json();
const EMPTY = {
  callName: null,
  persona: null,
  likedTags: null,
  avoidedTags: null,
  scenes: null,
  voice: null,
};

describe("/api/preferences", () => {
  it.each([
    { key: "callName", length: 10, status: 200 },
    { key: "callName", length: 11, status: 400 },
    { key: "persona", length: 500, status: 200 },
    { key: "persona", length: 501, status: 400 },
  ])("$key は $length 文字で $status", async ({ key, length, status }) => {
    expect((await patch({ key, value: "あ".repeat(length) })).status).toBe(status);
  });

  it("知らない key は 400", async () => {
    expect((await patch({ key: "unknown", value: "a" })).status).toBe(400);
  });

  it("18 歳未満を思わせる文は 422 で残らん", async () => {
    expect((await patch({ key: "persona", value: "17歳" })).status).toBe(422);
    await expect(read()).resolves.toEqual(EMPTY);
  });

  it("「元に戻す」は前の値と日時のまま戻し、戻した後の好みを返す", async () => {
    await learned("callName", "ユウ", "talk");
    await patch({ key: "callName", value: "ハル" });
    const response = await undo({ key: "callName" });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      ...EMPTY,
      callName: { value: "ユウ", source: "talk", updatedAt: 5 },
    });
  });

  it("「最初に戻す」の後に遅れて届いた「元に戻す」は 409 で、古い好みは戻らない", async () => {
    await learned("callName", "ユウ", "talk");
    await patch({ key: "callName", value: "" });
    expect((await handlePreferenceResetRequest()).status).toBe(200);
    expect((await undo({ key: "callName" })).status).toBe(409);
    await expect(read()).resolves.toEqual(EMPTY);
  });

  it("30秒を過ぎた「元に戻す」は 409 で、控えの本文は好みを読むだけでも消える", async () => {
    const undoRows = async () =>
      (
        await local.d1
          .prepare("SELECT value FROM v2_learned_preference WHERE \"key\" LIKE 'undo%'")
          .all<{ value: string }>()
      ).results.map((row) => row.value);
    const clock = vi.spyOn(Date, "now");
    try {
      const start = Date.now();
      clock.mockReturnValue(start);
      await patch({ key: "persona", value: "本名は見本太郎。", editId: crypto.randomUUID() });
      await patch({ key: "persona", value: "" });
      clock.mockReturnValue(start + 30_000);
      await read();
      expect(await undoRows()).toContain("本名は見本太郎。");
      clock.mockReturnValue(start + 30_001);
      await expect(read()).resolves.toEqual(EMPTY);
      await expect(undoRows()).resolves.toEqual([]);
      expect((await undo({ key: "persona" })).status).toBe(409);
      await expect(read()).resolves.toEqual(EMPTY);
    } finally {
      clock.mockRestore();
    }
  });

  // 値が変わらん保存は控えが番号だけになるので、画面に「元に戻す」を出させない
  it.each([{ key: "callName" }, { key: "persona" }])(
    "手で書いた $key をそのまま別の番号で保存すると、戻せないと返して「元に戻す」は 409",
    async ({ key }) => {
      const first = await patch({ key, value: "見本", editId: crypto.randomUUID() });
      await expect(first.json()).resolves.toMatchObject({ undoable: true });
      const again = await patch({ key, value: "見本" });
      await expect(again.json()).resolves.toMatchObject({ undoable: false });
      expect((await undo({ key })).status).toBe(409);
    },
  );

  // 値が同じに見えても戻す物がある書き換え
  it.each([
    {
      name: "AI がおぼえた呼ばれ方をそのまま保存",
      key: "callName",
      before: "ユウ",
      value: "ユウ",
      restored: { value: "ユウ", source: "talk", updatedAt: 5 },
    },
    {
      name: "まだ何も無い欄を初めて空にする",
      key: "callName",
      before: null,
      value: "",
      restored: null,
    },
  ])("$name と「元に戻す」が効く", async ({ key, before, value, restored }) => {
    if (before !== null) await learned(key, before, "talk");
    await expect((await patch({ key, value })).json()).resolves.toMatchObject({ undoable: true });
    const response = await undo({ key });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ [key]: restored });
  });

  it("人物像の下に隠れた行がある時は、同じ文の保存でも戻せる", async () => {
    await patch({ key: "persona", value: "見本", editId: crypto.randomUUID() });
    await learned("persona", "隠れた行", "talk");
    await expect((await patch({ key: "persona", value: "見本" })).json()).resolves.toMatchObject({
      undoable: true,
    });
    expect((await undo({ key: "persona" })).status).toBe(200);
    await expect(
      local.d1.prepare("SELECT value FROM v2_learned_preference WHERE \"key\" = 'persona'").first(),
    ).resolves.toEqual({ value: "隠れた行" });
  });

  // 保存の応答が届かず「もう一度」を押すと、同じ番号で送り直す
  it.each([
    { to: "", purged: false, status: 200, shown: { value: "大事な文" } },
    { to: "手書き", purged: false, status: 200, shown: { value: "大事な文" } },
    { to: "", purged: true, status: 409, shown: null },
    { to: "手書き", purged: true, status: 409, shown: { value: "手書き" } },
  ])(
    "30秒を過ぎて「$to」を送り直した後の「元に戻す」は、間に掃除が入ったか($purged)で $status",
    async ({ to, purged, status, shown }) => {
      const clock = vi.spyOn(Date, "now");
      try {
        const start = Date.now();
        clock.mockReturnValue(start);
        await patch({ key: "persona", value: "大事な文", editId: crypto.randomUUID() });
        await patch({ key: "persona", value: to });
        clock.mockReturnValue(start + 40_000);
        if (purged) await read();
        const resent = await patch({ key: "persona", value: to });
        await expect(resent.json()).resolves.toMatchObject({ undoable: status === 200 });
        expect((await undo({ key: "persona" })).status).toBe(status);
        await expect(read()).resolves.toMatchObject({ persona: shown });
      } finally {
        clock.mockRestore();
      }
    },
  );

  it.each([
    { how: "30秒の掃除", wait: 40_000, between: read },
    { how: "「最初に戻す」", wait: 1_000, between: handlePreferenceResetRequest },
  ])(
    "$how の後に会話から覚え、同じ保存を送り直すと、覚えた分を返して「元に戻す」は 409",
    async ({ wait, between }) => {
      const clock = vi.spyOn(Date, "now");
      try {
        const start = Date.now();
        clock.mockReturnValue(start);
        await patch({ key: "callName", value: "ユウ", editId: crypto.randomUUID() });
        await patch({ key: "callName", value: "" });
        clock.mockReturnValue(start + wait);
        await between();
        await learned("callName", "タケ", "talk");
        const shown = { callName: { value: "タケ", source: "talk" } };
        await expect((await patch({ key: "callName", value: "" })).json()).resolves.toMatchObject({
          ...shown,
          undoable: false,
        });
        const response = await undo({ key: "callName" });
        expect(response.status).toBe(409);
        await expect(response.json()).resolves.toEqual({ message: "もう元に戻せません。" });
        await expect(read()).resolves.toMatchObject(shown);
      } finally {
        clock.mockRestore();
      }
    },
  );

  it.each([
    { key: "unknown" },
    { key: "callName", editId: "1" },
    { key: "callName", editId: undefined },
  ])("「元に戻す」の形が違えば 400: %o", async (body) => {
    expect((await undo(body)).status).toBe(400);
  });

  it("DELETE の後の GET は、手で書いた項目だけが残る", async () => {
    await patch({ key: "callName", value: "ユウ" });
    await patch({ key: "persona", value: "会社員" });
    await learned("scenes", "夜の店", "talk");
    await patch({ key: "voice", value: "低め" });
    await learned("likedTags", "再会", "meet");
    expect((await handlePreferenceResetRequest()).status).toBe(200);
    await expect(read()).resolves.toMatchObject({
      ...EMPTY,
      callName: { value: "ユウ", source: "manual" },
      persona: { value: "会社員", source: "manual" },
      voice: { value: "低め", source: "manual" },
    });
  });
});
