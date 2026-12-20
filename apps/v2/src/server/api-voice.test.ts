// @vitest-environment node
// RIT-210: 声の設定 API。決めていない子ははじめの声、5 つの種類と 5 段、元に戻すための DELETE、
// JSON でない本文は 400（500 にしない）、他人の子は 404。表は本物の migration で作る。
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createVoiceTestDb } from "./voice-test-db";

const state = vi.hoisted((): { db: unknown } => ({ db: null }));

vi.mock("./platform", () => ({
  getPlatform: vi.fn(async () => ({ env: { DB: state.db } })),
}));

const { handleVoiceDelete, handleVoiceGet, handleVoicePut } = await import("./api-voice");

let sqlite: ReturnType<typeof createVoiceTestDb>["sqlite"];

const put = (body: unknown, raw = false) =>
  new Request("http://x/", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: raw ? String(body) : JSON.stringify(body),
  });

const rows = () => sqlite.prepare("SELECT * FROM v2_character_voice").all();

beforeEach(() => {
  const created = createVoiceTestDb();
  sqlite = created.sqlite;
  state.db = created.db;
  sqlite.exec("INSERT INTO character (id, user_id) VALUES ('c1', 'local'), ('c2', 'other')");
});

describe("声の設定 API", () => {
  it("行が無い子は決めていない扱いで、はじめの声を返す", async () => {
    const res = await handleVoiceGet("c1");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      voiceType: "calm",
      speedStep: 3,
      pitchStep: 3,
      intonationStep: 3,
      isDecided: false,
      updatedAt: null,
    });
  });

  it("保存すると同じ値が読め、同じ本文を 2 度送っても行は 1 つ", async () => {
    const body = { voiceType: "soft", speedStep: 4, pitchStep: 3, intonationStep: 3 };
    const saved = await handleVoicePut("c1", put(body));
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({ ...body, isDecided: true });
    await handleVoicePut("c1", put(body));
    expect(rows()).toHaveLength(1);
    expect(await (await handleVoiceGet("c1")).json()).toMatchObject({ ...body, isDecided: true });
  });

  it("presets が無い環境でも保存でき、古い列には段から決まる値と空の話者が入る", async () => {
    await handleVoicePut(
      "c1",
      put({ voiceType: "bright", speedStep: 5, pitchStep: 3, intonationStep: 3 }),
    );
    expect(rows()[0]).toMatchObject({
      voice_type: "bright",
      engine: "voicevox",
      speaker_id: "",
      speed: 1.2,
      pitch: 0,
      intonation: 1.0,
    });
  });

  it("段の外・小数・知らない種類・JSON でない本文は 400", async () => {
    for (const body of [
      { voiceType: "calm", speedStep: 6, pitchStep: 3, intonationStep: 3 },
      { voiceType: "calm", speedStep: 0, pitchStep: 3, intonationStep: 3 },
      { voiceType: "calm", speedStep: 2.5, pitchStep: 3, intonationStep: 3 },
      { voiceType: "robot", speedStep: 3, pitchStep: 3, intonationStep: 3 },
      { voiceType: "calm", speedStep: 3, pitchStep: 3, intonationStep: 3, speakerId: "1" },
    ]) {
      const res = await handleVoicePut("c1", put(body));
      expect(res.status).toBe(400);
    }
    const broken = await handleVoicePut("c1", put("{not json", true));
    expect(broken.status).toBe(400);
    expect(await broken.json()).toEqual({ error: "invalid_body" });
    expect(rows()).toHaveLength(0);
  });

  it("DELETE で行を消し、決めていないへ戻る（行が無くても 200）", async () => {
    await handleVoicePut(
      "c1",
      put({ voiceType: "low", speedStep: 2, pitchStep: 1, intonationStep: 5 }),
    );
    const res = await handleVoiceDelete("c1");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ isDecided: false, voiceType: "calm" });
    expect(rows()).toHaveLength(0);
    expect((await handleVoiceDelete("c1")).status).toBe(200);
  });

  it("前の実装で作られた行（voice_type が NULL）は決めていないに倒す", async () => {
    sqlite.exec(
      "INSERT INTO v2_character_voice (character_id, engine, speaker_id, speed, pitch, intonation, updated_at) VALUES ('c1', 'voicevox', '1', 1, 0, 1, 1)",
    );
    expect(await (await handleVoiceGet("c1")).json()).toMatchObject({ isDecided: false });
  });

  it("他人の子は GET・PUT・DELETE とも 404 で、行を作らない", async () => {
    expect((await handleVoiceGet("c2")).status).toBe(404);
    expect(
      (
        await handleVoicePut(
          "c2",
          put({ voiceType: "calm", speedStep: 3, pitchStep: 3, intonationStep: 3 }),
        )
      ).status,
    ).toBe(404);
    expect((await handleVoiceDelete("c2")).status).toBe(404);
    expect(rows()).toHaveLength(0);
  });
});
