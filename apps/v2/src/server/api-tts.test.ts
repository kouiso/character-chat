// @vitest-environment node
// RIT-210: 読み上げ API。試し聞きの値・保存値で話者と合成の値が決まる／none と空の接続先は
// 合成せず 503（localhost へ倒れない）／読み上げ機の失敗・打ち切り・届かないを符号で分ける。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { createVoiceTestDb } from "./voice-test-db";

const PRESETS = JSON.stringify({
  calm: { engine: "voicevox", speakerId: "8" },
  soft: { engine: "voicevox", speakerId: "14" },
  bright: { engine: "voicevox", speakerId: "3" },
  low: { engine: "aivisspeech", speakerId: "888753760" },
  crisp: { engine: "voicevox", speakerId: "2" },
});

const state = vi.hoisted((): { db: unknown; env: Record<string, string | undefined> } => ({
  db: null,
  env: {},
}));

vi.mock("./platform", () => ({
  getPlatform: vi.fn(async () => ({ env: { DB: state.db, ...state.env } })),
}));

const { handleTtsRequest } = await import("./api-tts");
const { handleTtsStatus } = await import("./api-tts-status");

type Call = { url: string; init?: RequestInit };
let calls: Call[];
let engine: "ok" | "query_fail" | "throw" | "hang" | "stall_body";

const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit): Promise<Response> => {
  calls.push({ url: String(url), init });
  if (engine === "throw") throw new TypeError("fetch failed");
  if (engine === "hang") {
    return new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener("abort", () =>
        reject(new DOMException("timed out", "TimeoutError")),
      );
    });
  }
  const u = String(url);
  if (u.endsWith("/version")) return Response.json("0.21.0");
  if (u.includes("/audio_query")) {
    if (engine === "query_fail") return new Response("x", { status: 500 });
    return Response.json({ speedScale: 1, pitchScale: 0, intonationScale: 1, accent_phrases: [] });
  }
  if (u.includes("/synthesis")) {
    if (engine === "stall_body") {
      // 頭は返したが、本文の途中で止まる読み上げ機。
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array([82, 73]));
          init?.signal?.addEventListener("abort", () =>
            controller.error(new DOMException("timed out", "TimeoutError")),
          );
        },
      });
      return new Response(body, { headers: { "content-type": "audio/wav" } });
    }
    return new Response(new Uint8Array([82, 73, 70, 70]), {
      headers: { "content-type": "audio/wav" },
    });
  }
  return new Response("?", { status: 404 });
});

const post = (body: unknown) =>
  new Request("http://x/", { method: "POST", body: JSON.stringify(body) });

const synthBody = () => {
  const call = calls.find((c) => c.url.includes("/synthesis"));
  // 合成の本文には読み上げ機の他の項目も入る。試験が見る 3 つの数だけを確かめて取り出す。
  return z
    .object({ speedScale: z.number(), pitchScale: z.number(), intonationScale: z.number() })
    .parse(JSON.parse(String(call?.init?.body)));
};

let sqlite: ReturnType<typeof createVoiceTestDb>["sqlite"];

beforeEach(() => {
  const created = createVoiceTestDb();
  sqlite = created.sqlite;
  state.db = created.db;
  sqlite.exec("INSERT INTO character (id, user_id) VALUES ('c1', 'local'), ('c2', 'other')");
  state.env = {
    V2_TTS_PROVIDER: "voicevox",
    V2_TTS_VOICEVOX_URL: "https://tts.example.test/",
    V2_TTS_AIVIS_URL: "https://aivis.example.test",
    V2_TTS_VOICE_PRESETS: PRESETS,
  };
  calls = [];
  engine = "ok";
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("読み上げ API", () => {
  it("試し聞きの値で話者と速さが決まり、wav を返す", async () => {
    const res = await handleTtsRequest(
      post({
        characterId: "c1",
        text: "こんにちは",
        preview: { voiceType: "bright", speedStep: 2, pitchStep: 3, intonationStep: 3 },
      }),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("audio/wav");
    expect(calls[0]?.url).toBe(
      "https://tts.example.test/audio_query?text=%E3%81%93%E3%82%93%E3%81%AB%E3%81%A1%E3%81%AF&speaker=3",
    );
    expect(synthBody()).toMatchObject({ speedScale: 0.9, pitchScale: 0, intonationScale: 1 });
  });

  it("保存した声の種類と段で合成し、声の種類のエンジンの接続先へ送る", async () => {
    sqlite.exec(
      "INSERT INTO v2_character_voice (character_id, engine, speaker_id, speed, pitch, intonation, updated_at, voice_type, speed_step, pitch_step, intonation_step) VALUES ('c1', 'voicevox', '', 1, 0, 1, 1, 'low', 3, 1, 5)",
    );
    const res = await handleTtsRequest(post({ characterId: "c1", text: "やあ" }));
    expect(res.status).toBe(200);
    expect(calls[0]?.url).toContain("https://aivis.example.test/audio_query");
    expect(calls[0]?.url).toContain("speaker=888753760");
    expect(synthBody()).toMatchObject({ speedScale: 1, pitchScale: -0.06, intonationScale: 1.3 });
  });

  it("決めていない子は、はじめの声（落ち着いた・全部ふつう）で読む", async () => {
    await handleTtsRequest(post({ characterId: "c1", text: "やあ" }));
    expect(calls[0]?.url).toContain("speaker=8");
    expect(synthBody()).toMatchObject({ speedScale: 1, pitchScale: 0, intonationScale: 1 });
  });

  it("札は剥がして読み、札だけの文は 400 empty_text", async () => {
    await handleTtsRequest(post({ characterId: "c1", text: "<dialogue>ね</dialogue>" }));
    expect(calls[0]?.url).toContain(`text=${encodeURIComponent("ね")}&`);
    const empty = await handleTtsRequest(post({ characterId: "c1", text: "<action></action>" }));
    expect(empty.status).toBe(400);
    expect(await empty.json()).toEqual({ error: "empty_text" });
  });

  it("none の時と接続先が無い・空の時は 503 tts_not_configured で、fetch しない", async () => {
    for (const env of [
      { V2_TTS_PROVIDER: "none" },
      { V2_TTS_PROVIDER: undefined },
      { V2_TTS_VOICEVOX_URL: undefined },
      { V2_TTS_VOICEVOX_URL: "  " },
      { V2_TTS_VOICE_PRESETS: undefined },
      { V2_TTS_VOICE_PRESETS: "{broken" },
    ]) {
      state.env = { ...state.env, ...env };
      const res = await handleTtsRequest(post({ characterId: "c1", text: "やあ" }));
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ error: "tts_not_configured" });
      state.env = {
        V2_TTS_PROVIDER: "voicevox",
        V2_TTS_VOICEVOX_URL: "https://tts.example.test",
        V2_TTS_VOICE_PRESETS: PRESETS,
      };
    }
    expect(calls).toHaveLength(0);
  });

  it("読み上げ機の失敗は 502、届かないは 503、15 秒で 504", async () => {
    engine = "query_fail";
    const failed = await handleTtsRequest(post({ characterId: "c1", text: "a" }));
    expect([failed.status, await failed.json()]).toEqual([502, { error: "tts_engine_failed" }]);
    engine = "throw";
    const unreachable = await handleTtsRequest(post({ characterId: "c1", text: "a" }));
    expect([unreachable.status, await unreachable.json()]).toEqual([
      503,
      { error: "tts_unreachable" },
    ]);
    engine = "hang";
    vi.useFakeTimers();
    const pending = handleTtsRequest(post({ characterId: "c1", text: "a" }));
    await vi.advanceTimersByTimeAsync(15_000);
    const timeout = await pending;
    expect([timeout.status, await timeout.json()]).toEqual([504, { error: "tts_timeout" }]);
  });

  it("音声の本文の途中で 15 秒を過ぎても 504 にする", async () => {
    engine = "stall_body";
    vi.useFakeTimers();
    const pending = handleTtsRequest(post({ characterId: "c1", text: "a" }));
    await vi.advanceTimersByTimeAsync(15_000);
    const timeout = await pending;
    expect([timeout.status, await timeout.json()]).toEqual([504, { error: "tts_timeout" }]);
  });

  it("本文の誤り・6 語に無い調子は 400、他人の子は 404", async () => {
    expect((await handleTtsRequest(post({ characterId: "c1" }))).status).toBe(400);
    expect(
      (await handleTtsRequest(post({ characterId: "c1", text: "a", tone: "甘え" }))).status,
    ).toBe(400);
    expect(
      (await handleTtsRequest(new Request("http://x/", { method: "POST", body: "{x" }))).status,
    ).toBe(400);
    expect((await handleTtsRequest(post({ characterId: "c2", text: "a" }))).status).toBe(404);
    expect(calls).toHaveLength(0);
  });

  it("声の調子は受け付ける（差分は RIT-212）", async () => {
    const res = await handleTtsRequest(post({ characterId: "c1", text: "a", tone: "whisper" }));
    expect(res.status).toBe(200);
  });

  it("Access の鍵が在る時だけ、読み上げ機への要求に付ける", async () => {
    await handleTtsRequest(post({ characterId: "c1", text: "a" }));
    expect(new Headers(calls[0]?.init?.headers).has("CF-Access-Client-Id")).toBe(false);
    calls = [];
    state.env = {
      ...state.env,
      V2_TTS_ACCESS_CLIENT_ID: "id",
      V2_TTS_ACCESS_CLIENT_SECRET: "secret",
    };
    await handleTtsRequest(post({ characterId: "c1", text: "a" }));
    for (const call of calls) {
      expect(new Headers(call.init?.headers).get("CF-Access-Client-Id")).toBe("id");
    }
  });

  it("Access の鍵を付ける接続先が http なら、鍵を送らず未設定として断る", async () => {
    state.env = {
      ...state.env,
      V2_TTS_VOICEVOX_URL: "http://tts.example.test",
      V2_TTS_ACCESS_CLIENT_ID: "id",
      V2_TTS_ACCESS_CLIENT_SECRET: "secret",
    };
    const res = await handleTtsRequest(post({ characterId: "c1", text: "a" }));
    expect([res.status, await res.json()]).toEqual([503, { error: "tts_not_configured" }]);
    expect(calls).toHaveLength(0);
  });

  it("合成する文をログに出さない", async () => {
    const spies = (["log", "info", "warn", "error"] as const).map((name) =>
      vi.spyOn(console, name).mockImplementation(() => {}),
    );
    engine = "query_fail";
    await handleTtsRequest(post({ characterId: "c1", text: "ないしょのはなし" }));
    for (const spy of spies) {
      expect(JSON.stringify(spy.mock.calls)).not.toContain("ないしょのはなし");
      spy.mockRestore();
    }
  });
});

describe("読み上げ機に届くか", () => {
  it("/version が返れば使える、投げれば届かない、none は置いていない", async () => {
    expect(await (await handleTtsStatus()).json()).toEqual({ available: true });
    expect(calls[0]?.url).toBe("https://tts.example.test/version");
    engine = "throw";
    expect(await (await handleTtsStatus()).json()).toEqual({
      available: false,
      reason: "unreachable",
    });
    state.env = { V2_TTS_PROVIDER: "none" };
    expect(await (await handleTtsStatus()).json()).toEqual({
      available: false,
      reason: "not_configured",
    });
  });

  it("話者が使う読み上げ機ごとに確かめ、AivisSpeech の接続先が無ければ使えないと答える", async () => {
    await handleTtsStatus();
    expect(calls.map((call) => call.url).sort()).toEqual([
      "https://aivis.example.test/version",
      "https://tts.example.test/version",
    ]);
    state.env = { ...state.env, V2_TTS_AIVIS_URL: undefined };
    expect(await (await handleTtsStatus()).json()).toEqual({
      available: false,
      reason: "not_configured",
    });
  });

  it("声の種類の話者が欠けていれば、届いても使えないと答える", async () => {
    state.env = { ...state.env, V2_TTS_VOICE_PRESETS: undefined };
    expect(await (await handleTtsStatus()).json()).toEqual({
      available: false,
      reason: "not_configured",
    });
    expect(calls).toHaveLength(0);
  });

  it("3 秒で答えなければ届かないとする", async () => {
    engine = "hang";
    vi.useFakeTimers();
    const pending = handleTtsStatus();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(await (await pending).json()).toEqual({ available: false, reason: "unreachable" });
  });
});

describe("読み上げ API の声の調子（RIT-212）", () => {
  const preview = { voiceType: "calm", speedStep: 3, pitchStep: 3, intonationStep: 3 };

  it("sorrow は 速さ 1.0・高さ 0・抑揚 1.0 の声を 0.9・-0.03・0.8 にする", async () => {
    const res = await handleTtsRequest(
      post({ characterId: "c1", text: "行っちゃうの？", tone: "sorrow", preview }),
    );
    expect(res.status).toBe(200);
    expect(synthBody()).toMatchObject({ speedScale: 0.9, pitchScale: -0.03, intonationScale: 0.8 });
  });

  it("normal と調子無しは差分 0", async () => {
    await handleTtsRequest(post({ characterId: "c1", text: "a", tone: "normal", preview }));
    expect(synthBody()).toMatchObject({ speedScale: 1, pitchScale: 0, intonationScale: 1 });
    calls = [];
    await handleTtsRequest(post({ characterId: "c1", text: "a", preview }));
    expect(synthBody()).toMatchObject({ speedScale: 1, pitchScale: 0, intonationScale: 1 });
  });

  it("toneSpeakers に調子の話者が在れば、その番号で audio_query を呼ぶ", async () => {
    state.env = {
      ...state.env,
      V2_TTS_VOICE_PRESETS: JSON.stringify({
        calm: { engine: "voicevox", speakerId: "8", toneSpeakers: { whisper: "36" } },
      }),
    };
    await handleTtsRequest(post({ characterId: "c1", text: "a", tone: "whisper", preview }));
    expect(calls[0]?.url).toContain("speaker=36");
    expect(calls.find((call) => call.url.includes("/synthesis"))?.url).toContain("speaker=36");
    // 話者の型が調子を出すので、差分は重ねない。
    expect(synthBody()).toMatchObject({ speedScale: 1, pitchScale: 0, intonationScale: 1 });
  });

  it("toneSpeakers に無い調子は元の話者に差分を当てる", async () => {
    state.env = {
      ...state.env,
      V2_TTS_VOICE_PRESETS: JSON.stringify({
        calm: { engine: "voicevox", speakerId: "8", toneSpeakers: { whisper: "36" } },
      }),
    };
    await handleTtsRequest(post({ characterId: "c1", text: "a", tone: "joy", preview }));
    expect(calls[0]?.url).toContain("speaker=8");
    expect(synthBody()).toMatchObject({
      speedScale: 1.05,
      pitchScale: 0.02,
      intonationScale: 1.15,
    });
  });

  it("差分を当てた後に範囲へ切り詰める（速さ 1.2 の声に fun で 1.296、2.0 を超えない）", async () => {
    await handleTtsRequest(
      post({
        characterId: "c1",
        text: "a",
        tone: "fun",
        preview: { voiceType: "calm", speedStep: 5, pitchStep: 5, intonationStep: 5 },
      }),
    );
    const body = synthBody();
    expect(body.speedScale).toBeCloseTo(1.296, 6);
    expect(body.pitchScale).toBeCloseTo(0.09, 6);
    expect(body.intonationScale).toBeCloseTo(1.56, 6);
  });

  it("古い画面が送る layer は無視して合成する（400 にしない）", async () => {
    const res = await handleTtsRequest(
      post({ characterId: "c1", text: "a", layer: "inner", tone: "sorrow", preview }),
    );
    expect(res.status).toBe(200);
    expect(synthBody()).toMatchObject({ speedScale: 0.9, pitchScale: -0.03, intonationScale: 0.8 });
  });
});
