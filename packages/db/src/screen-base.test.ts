import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { getTableColumns } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { FRESH_LOCAL_D1_TIMEOUT_MS, openLocalD1, type LocalD1 } from "./test/local-d1";
import { v2AnniversaryTable } from "./v2-schema";

describe("画面の土台の欄は、古い行を既定値で読める", () => {
  let local: LocalD1;
  let persistRoot: string | undefined;

  beforeAll(async () => {
    persistRoot = await mkdtemp(join(tmpdir(), "screen-base-"));
    local = await openLocalD1({ persistRoot });
  }, FRESH_LOCAL_D1_TIMEOUT_MS);

  afterAll(async () => {
    await local?.dispose();
    if (persistRoot) await rm(persistRoot, { recursive: true, force: true });
  });

  it("グループは場面が空・おまかせ・返事 2 人・心の声あり", async () => {
    await local.d1
      .prepare(
        "INSERT INTO v2_group (id, user_id, title, prompt_version, created_at, updated_at) VALUES ('g1', 'u1', 't', 'p', 1, 1)",
      )
      .run();
    const row = await local.d1
      .prepare(
        "SELECT scene, user_role, lead, reply_count, show_inner FROM v2_group WHERE id = 'g1'",
      )
      .first();
    expect(row).toEqual({ scene: "", user_role: "", lead: "auto", reply_count: 2, show_inner: 1 });
  });

  it("設定のいつもの子は NULL", async () => {
    await local.d1
      .prepare("INSERT INTO v2_user_settings (user_id, updated_at) VALUES ('u1', 1)")
      .run();
    const row = await local.d1
      .prepare("SELECT pinned_character_id FROM v2_user_settings WHERE user_id = 'u1'")
      .first();
    expect(row).toEqual({ pinned_character_id: null });
  });

  it("日記は書いた時刻を持ち、時刻の無い行は入らない", async () => {
    await local.d1
      .prepare(
        "INSERT INTO v2_diary (user_id, character_id, day, body, created_at) VALUES ('u1', 'c1', '2026-01-01', 'b', 7)",
      )
      .run();
    const row = await local.d1
      .prepare("SELECT created_at FROM v2_diary WHERE user_id = 'u1'")
      .first();
    expect(row).toEqual({ created_at: 7 });
    await expect(
      local.d1
        .prepare(
          "INSERT INTO v2_diary (user_id, character_id, day, body) VALUES ('u1', 'c1', '2026-01-02', 'b')",
        )
        .run(),
    ).rejects.toThrow(/NOT NULL/);
  });

  // enum は型の側だけの制約で SQL に出ないので、宣言を直接確かめる
  it("おぼえている日の種類は書き換えた日を含む", () => {
    expect(getTableColumns(v2AnniversaryTable).kind.enumValues).toContain("edited");
  });
});
