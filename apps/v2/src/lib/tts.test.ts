// /api/tts が応答しない環境（本番の Cloudflare Workers では localhost エンジンへ
// 届かない）でもブラウザ内蔵 TTS へ倒れて音声が出ることの回帰テスト。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const utterances: { text: string; lang: string }[] = [];

class FakeUtterance {
  text: string;
  lang = "";
  voice: unknown = null;
  onend: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(text: string) {
    this.text = text;
    utterances.push(this);
  }
}

const fakeSpeech = {
  speaking: true,
  pending: false,
  getVoices: () => [],
  speak: vi.fn((u: FakeUtterance) => {
    setTimeout(() => {
      fakeSpeech.speaking = false;
      u.onend?.();
    }, 0);
  }),
  cancel: vi.fn(),
};

const loadTts = async () => {
  vi.resetModules();
  return import("./tts");
};

beforeEach(() => {
  utterances.length = 0;
  fakeSpeech.speaking = true;
  fakeSpeech.speak.mockClear();
  fakeSpeech.cancel.mockClear();
  vi.stubGlobal("speechSynthesis", fakeSpeech);
  vi.stubGlobal("SpeechSynthesisUtterance", FakeUtterance);
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("playVoiceText fallback", () => {
  it("falls back to browser speechSynthesis when /api/tts fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 503 })),
    );
    const { playVoiceText } = await loadTts();
    playVoiceText("char-1", "<dialogue>こんにちは</dialogue>", () => {});
    await vi.advanceTimersByTimeAsync(10);
    expect(utterances).toHaveLength(1);
    expect(utterances[0].text).toBe("こんにちは");
    expect(utterances[0].lang).toBe("ja-JP");
    expect(fakeSpeech.speak).toHaveBeenCalled();
  });

  it("skips server retry within cooldown and speaks further layers via browser TTS", async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 503 }));
    vi.stubGlobal("fetch", fetchMock);
    const { playVoiceText } = await loadTts();
    playVoiceText("char-1", "<dialogue>一つ目</dialogue><dialogue>二つ目</dialogue>", () => {});
    await vi.advanceTimersByTimeAsync(10);
    // 1回目の /api/tts 失敗でダウン判定 → 2レイヤ目はサーバへ投げない
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(utterances.map((u) => u.text)).toEqual(["一つ目", "二つ目"]);
  });

  it("treats tts_not_configured like other 5xx: waits the cooldown, then asks /api/tts again", async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({ error: "tts_not_configured" }, { status: 503 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const { playVoiceText } = await loadTts();
    playVoiceText("char-1", "<dialogue>一発目</dialogue>", () => {});
    await vi.advanceTimersByTimeAsync(10);
    playVoiceText("char-1", "<dialogue>二発目</dialogue>", () => {});
    await vi.advanceTimersByTimeAsync(10);
    // 声の種類 1 つの話者が欠けただけでも返るので、ずっとは止めない。
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(30_000);
    playVoiceText("char-1", "<dialogue>三発目</dialogue>", () => {});
    await vi.advanceTimersByTimeAsync(10);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(utterances.map((u) => u.text)).toEqual(["一発目", "二発目", "三発目"]);
  });

  it("does not speak narration or inner layers", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 503 })),
    );
    const { playVoiceText } = await loadTts();
    playVoiceText(
      "char-1",
      "<action>微笑む</action><dialogue>台詞</dialogue><inner>心の声</inner>",
      () => {},
    );
    await vi.advanceTimersByTimeAsync(10);
    expect(utterances.map((u) => u.text)).toEqual(["台詞"]);
  });
});
