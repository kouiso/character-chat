// @vitest-environment node
import { createDb, insertDiary } from "@v2/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { openLocalD1, type LocalD1 } from "../../../../packages/db/src/test/local-d1";

import { handleDiaryRequest } from "./api-feed";
import { LOCAL_USER_ID } from "./identity";

let local: LocalD1;
vi.mock("./platform", () => ({ getPlatform: async () => ({ env: { DB: local.d1 } }) }));

const characterId = `api-feed-${crypto.randomUUID()}`;

describe("日記の API", () => {
  beforeAll(async () => {
    local = await openLocalD1();
  }, 300_000);
  afterAll(() => local.dispose());

  it("書いた時刻を writtenAt で返す", async () => {
    const writtenAt = Date.parse("2026-11-07T03:02:00+09:00");
    await insertDiary(createDb(local.d1), {
      userId: LOCAL_USER_ID,
      characterId,
      day: "2026-11-06",
      body: "本文",
      inner: "",
      conversationId: null,
      createdAt: writtenAt,
    });
    const response = await handleDiaryRequest(characterId, new Request("https://test.example/"));
    await expect(response.json()).resolves.toMatchObject({ items: [{ writtenAt }] });
  });
});
