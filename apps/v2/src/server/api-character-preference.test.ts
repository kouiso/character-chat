// @vitest-environment node
// #319: この子との画像の設定 API。行が無い子は既定、同じ子は 1 行、他人の子は 404。表は本物の migration で作る。
import { readdirSync, readFileSync } from "node:fs";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { createVoiceTestDb } from "./voice-test-db";

const state = vi.hoisted((): { db: unknown } => ({ db: null }));

vi.mock("./platform", () => ({
  getPlatform: vi.fn(async () => ({ env: { DB: state.db } })),
}));

const { handleCharacterPreferenceGet, handleCharacterPreferencePut } =
  await import("./api-character-preference");

const DRIZZLE = new URL("../../../../drizzle/", import.meta.url);

let sqlite: ReturnType<typeof createVoiceTestDb>["sqlite"];

const put = (body: unknown) =>
  new Request("http://x/", { method: "PUT", body: JSON.stringify(body) });

beforeEach(() => {
  const created = createVoiceTestDb();
  sqlite = created.sqlite;
  state.db = created.db;
  const name = readdirSync(DRIZZLE).find((file) => file.endsWith("_v2_screen_base.sql"));
  if (!name) throw new Error("画面の土台の migration がありません");
  // 同じ migration は他の表も直すので、この表の文だけを流す
  for (const statement of readFileSync(new URL(name, DRIZZLE), "utf8").split(
    "--> statement-breakpoint",
  )) {
    if (statement.includes("v2_character_preference")) sqlite.exec(statement);
  }
  sqlite.exec("INSERT INTO character (id, user_id) VALUES ('c1', 'local'), ('c2', 'other')");
});

describe("この子との画像の設定 API", () => {
  it("行が無い子は混ぜる・ふつう", async () => {
    const res = await handleCharacterPreferenceGet("c1");
    expect(await res.json()).toEqual({ imageMix: true, imageFrequency: "normal" });
  });

  it("保存すると同じ値が読め、2 度保存しても行は 1 つ", async () => {
    await handleCharacterPreferencePut("c1", put({ imageMix: true, imageFrequency: "high" }));
    await handleCharacterPreferencePut("c1", put({ imageMix: false, imageFrequency: "low" }));
    expect(await (await handleCharacterPreferenceGet("c1")).json()).toEqual({
      imageMix: false,
      imageFrequency: "low",
    });
    expect(sqlite.prepare("SELECT * FROM v2_character_preference").all()).toHaveLength(1);
  });

  it("知らない値は 400、他人の子は 404", async () => {
    const bad = await handleCharacterPreferencePut(
      "c1",
      put({ imageMix: true, imageFrequency: "max" }),
    );
    expect(bad.status).toBe(400);
    expect((await handleCharacterPreferenceGet("c2")).status).toBe(404);
    const other = await handleCharacterPreferencePut(
      "c2",
      put({ imageMix: false, imageFrequency: "low" }),
    );
    expect(other.status).toBe(404);
    expect(sqlite.prepare("SELECT * FROM v2_character_preference").all()).toHaveLength(0);
  });
});
