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

const { handlePreferenceReadRequest, handlePreferenceResetRequest, handlePreferenceWriteRequest } =
  await import("./api-learned-preference");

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

const patch = (body: unknown) =>
  handlePreferenceWriteRequest(
    new Request("https://x/api/preferences", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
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

  it("「元に戻す」は前の日時のまま戻す", async () => {
    await patch({ key: "callName", value: "ユウ", source: "talk", updatedAt: 5 });
    await expect(read()).resolves.toMatchObject({
      callName: { value: "ユウ", source: "talk", updatedAt: 5 },
    });
  });

  it("DELETE の後の GET は、手で書いた項目だけが残る", async () => {
    await patch({ key: "callName", value: "ユウ" });
    await patch({ key: "persona", value: "会社員" });
    await patch({ key: "scenes", value: "夜の店", source: "talk" });
    await patch({ key: "voice", value: "低め" });
    await patch({ key: "likedTags", value: "再会", source: "meet" });
    expect((await handlePreferenceResetRequest()).status).toBe(200);
    await expect(read()).resolves.toMatchObject({
      ...EMPTY,
      callName: { value: "ユウ", source: "manual" },
      persona: { value: "会社員", source: "manual" },
      voice: { value: "低め", source: "manual" },
    });
  });
});
