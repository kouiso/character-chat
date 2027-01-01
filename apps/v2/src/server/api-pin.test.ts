// @vitest-environment node
// 「いつもの子」の API。外すのは自分が留めの時だけで、断る時は留めを書き換えない。
import {
  createCharacterWithVersion,
  createDb,
  ensureLocalUser,
  readPinnedCharacterId,
} from "@v2/db";
import { characterContentSchema } from "@v2/db/character-version";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { openLocalD1, type LocalD1 } from "../../../../packages/db/src/test/local-d1";

import { handlePinRequest } from "./api-pin";
import { LOCAL_USER_ID } from "./identity";

let local: LocalD1;

vi.mock("./platform", () => ({ getPlatform: async () => ({ env: { DB: local.d1 } }) }));

const content = characterContentSchema.parse({
  name: "案内役",
  personality: "旅の案内人",
  speechStyle: "丁寧に話す",
  greeting: "こんにちは。",
});
let first = "";
let second = "";
let hidden = "";

beforeAll(async () => {
  local = await openLocalD1();
  const db = createDb(local.d1);
  await ensureLocalUser(db);
  first = (await createCharacterWithVersion(db, LOCAL_USER_ID, content)).id;
  second = (await createCharacterWithVersion(db, LOCAL_USER_ID, content)).id;
  // ほかの人の子は見えない
  await local.d1
    .prepare(
      "INSERT INTO user (id, email, created_at) VALUES ('other', 'other@example.invalid', 0)",
    )
    .run();
  hidden = (await createCharacterWithVersion(db, "other", content)).id;
}, 180_000);
afterAll(async () => {
  await local?.dispose();
});

const pin = (id: string, body: string, headers: Record<string, string> = {}) =>
  handlePinRequest(
    id,
    new Request(`https://app.example/api/characters/${id}/pin`, {
      method: "PATCH",
      headers: { "content-type": "application/json", ...headers },
      body,
    }),
  );
const on = JSON.stringify({ pinned: true });
const off = JSON.stringify({ pinned: false });
const stored = () => readPinnedCharacterId(local.d1, LOCAL_USER_ID);

describe("いつもの子の API", () => {
  beforeEach(async () => {
    await pin(first, on);
    await pin(second, on);
  });

  it("後から留めた子は、前の子を外しても残る", async () => {
    expect((await pin(first, off)).status).toBe(200);
    expect(await stored()).toBe(second);
  });

  it("留めている子を外すと空になる", async () => {
    expect((await pin(second, off)).status).toBe(200);
    expect(await stored()).toBeNull();
  });

  it.each([["{"], ['{"pinned":"yes"}'], ["{}"]])("壊れた中身 %s は 400", async (body) => {
    expect((await pin(second, body)).status).toBe(400);
    expect(await stored()).toBe(second);
  });

  it("別の出所からは 403", async () => {
    expect((await pin(second, off, { origin: "https://other.example" })).status).toBe(403);
    expect(await stored()).toBe(second);
  });

  it("見えない子は 404", async () => {
    expect((await pin(hidden, on)).status).toBe(404);
    expect(await stored()).toBe(second);
  });
});
