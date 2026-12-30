// @vitest-environment node
// 資料の添付で、18 歳未満を思わせる中身が置き場にも表にも残らないことを見る。
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  characterContentSchema,
  createCharacterWithVersion,
  ensureLocalUser,
  listCharacterDocuments,
} from "@v2/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { openLocalD1, type LocalD1 } from "../../../../packages/db/src/test/local-d1";

import { LOCAL_USER_ID } from "./identity";

const platform = vi.hoisted((): { env: Record<string, unknown> } => ({ env: {} }));

vi.mock("./platform", () => ({ getPlatform: async () => platform }));

const { handleDocumentsRequest } = await import("./api-documents");

const put = vi.fn();

describe("資料の添付 API の 18 歳未満の確認", () => {
  let local: LocalD1;
  let persistRoot: string;
  let characterId: string;

  const upload = (title: string, text: string) => {
    const form = new FormData();
    form.set("title", title);
    form.set("file", new File([text], "note.txt", { type: "text/plain" }));
    return handleDocumentsRequest(
      characterId,
      new Request("https://example.com/api/characters/c/documents", { method: "POST", body: form }),
    );
  };

  beforeAll(async () => {
    persistRoot = await mkdtemp(join(tmpdir(), "v2-api-documents-"));
    local = await openLocalD1({ persistRoot });
    await ensureLocalUser(local.db);
    platform.env = { DB: local.d1, BUCKET: { put, delete: vi.fn() } };
    const character = await createCharacterWithVersion(
      local.db,
      LOCAL_USER_ID,
      characterContentSchema.parse({
        name: "紬",
        personality: "穏やか。",
        speechStyle: "簡潔な日本語。",
        greeting: "こんにちは。",
      }),
    );
    characterId = character.id;
  }, 300_000);

  afterAll(async () => {
    await local.dispose();
    await rm(persistRoot, { recursive: true, force: true });
  });

  it.each([
    ["題", "17歳の記録", "本文です。"],
    ["本文", "資料", `${"本文です。".repeat(300)}17歳`],
  ])("%sが違反する添付は 422 で、何も残さない", async (_label, title, text) => {
    const response = await upload(title, text);
    expect(response.status).toBe(422);
    expect(put).not.toHaveBeenCalled();
    expect(await listCharacterDocuments(local.db, characterId, LOCAL_USER_ID)).toEqual([]);
  });

  it("成人の資料は添付できる", async () => {
    expect((await upload("資料", "25歳の店主。")).status).toBe(201);
  });
});
