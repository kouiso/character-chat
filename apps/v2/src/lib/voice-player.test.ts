import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { z } from "zod";

import {
  type AudioLike,
  createVoicePlayer,
  SYNTH_TIMEOUT_MS,
  type VoicePlayer,
  type VoicePlayerDeps,
  type VoiceSegment,
} from "./voice-player";

type FakeAudio = AudioLike & {
  play: ReturnType<typeof vi.fn<() => Promise<void>>>;
  pause: ReturnType<typeof vi.fn<() => void>>;
};

const ttsBody = z.object({ text: z.string() });

type Call = {
  text: string;
  signal: AbortSignal;
  resolve: (res: Response) => void;
};

// Response.blob() は数回の待ちを挟む。偽の時計の間も進むよう、マイクロタスクだけで回す。
const flush = async () => {
  for (let index = 0; index < 50; index += 1) await Promise.resolve();
};

const segment = (key: string, text = key): VoiceSegment => ({ key, characterId: "c1", text });
const keys = (...ids: string[]) => ids.map((id) => segment(`conv:1:req:0:${id}`));
const wav = () => new Response(new Blob(["RIFF"], { type: "audio/wav" }), { status: 200 });

let calls: Call[];
let audios: FakeAudio[];
let revoked: string[];
let urlCount: number;
let player: VoicePlayer;
let playImpl: () => Promise<void>;

const deps = (): VoicePlayerDeps => ({
  fetch: vi.fn(
    (_input: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((resolve, reject) => {
        const body = ttsBody.parse(JSON.parse(String(init?.body)));
        const signal = init?.signal ?? new AbortController().signal;
        signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
        calls.push({ text: body.text, signal, resolve });
      }),
  ),
  createAudio: () => {
    const audio: FakeAudio = {
      src: "",
      onended: null,
      onerror: null,
      play: vi.fn<() => Promise<void>>(() => playImpl()),
      pause: vi.fn<() => void>(),
    };
    audios.push(audio);
    return audio;
  },
  createObjectURL: () => {
    urlCount += 1;
    return `blob:${urlCount}`;
  },
  revokeObjectURL: (url) => revoked.push(url),
});

beforeEach(() => {
  calls = [];
  audios = [];
  revoked = [];
  urlCount = 0;
  playImpl = () => Promise.resolve();
  player = createVoicePlayer(deps());
});

afterEach(() => {
  vi.useRealTimers();
});

const answer = async (index: number, res: Response = wav()) => {
  calls[index].resolve(res);
  await flush();
};

const end = async () => {
  audios[0].onended?.(new Event("ended"));
  await flush();
};

describe("voicePlayer", () => {
  it("鳴っている間に次の 1 節を先に作る（同時に 2 つまで）", async () => {
    player.enqueue(keys("0", "1", "2"), { source: "autoplay" });
    await flush();
    expect(calls.map((call) => call.text)).toEqual(["conv:1:req:0:0", "conv:1:req:0:1"]);
    await answer(0);
    expect(player.getState().status).toBe("playing");
    await end();
    expect(calls).toHaveLength(3);
  });

  it("順番どおりに鳴らし、鳴り終えた音声を捨てる", async () => {
    player.enqueue(keys("0", "1"), { source: "autoplay" });
    await flush();
    await answer(1);
    expect(player.getState().status).toBe("preparing");
    await answer(0);
    expect(audios[0].src).toBe("blob:1");
    await end();
    expect(audios[0].src).toBe("blob:2");
    expect(revoked).toContain("blob:1");
    await end();
    expect(revoked).toContain("blob:2");
    expect(player.getState().status).toBe("idle");
  });

  it("自動再生は同じ一節を 2 度足さず、声で聞くは何度でも鳴る", async () => {
    player.enqueue(keys("0"), { source: "autoplay" });
    await flush();
    await answer(0);
    await end();
    player.enqueue(keys("0"), { source: "autoplay" });
    await flush();
    expect(calls).toHaveLength(1);
    player.enqueue(keys("0"), { source: "manual" });
    player.enqueue(keys("0"), { source: "manual" });
    await flush();
    expect(calls).toHaveLength(3);
  });

  it("止めると作りかけの要求が打ち切られ、列が空になる", async () => {
    player.enqueue(keys("0", "1"), { source: "autoplay" });
    await flush();
    player.stop();
    expect(calls.every((call) => call.signal.aborted)).toBe(true);
    expect(player.getState().status).toBe("idle");
    await answer(0);
    expect(player.getState().status).toBe("idle");
    expect(audios.at(0)?.src ?? "").toBe("");
  });

  it("声で聞くを続けて押すと、鳴るのは最後の 1 つだけ", async () => {
    for (let index = 0; index < 5; index += 1) {
      player.enqueue([segment(`conv:1:m${index}:0:0`)], { source: "manual" });
    }
    await flush();
    expect(calls.filter((call) => call.signal.aborted)).toHaveLength(4);
    calls.forEach((call) => call.resolve(wav()));
    await flush();
    expect(player.getState()).toMatchObject({ status: "playing", key: "conv:1:m4:0:0" });
  });

  it("合成が 503 なら、鳴る前の失敗として失敗した一節を持つ", async () => {
    player.enqueue(keys("0", "1"), { source: "autoplay" });
    await flush();
    await answer(0, new Response(null, { status: 503 }));
    expect(player.getState()).toEqual({
      status: "failed",
      failedKey: "conv:1:req:0:0",
      failedReplyKey: "conv:1:req",
      failedAfterStart: false,
    });
  });

  it("1 節目が鳴った後の失敗は途中で止まった事になり、もう一度で失敗した一節から鳴る", async () => {
    player.enqueue(keys("0", "1", "2"), { source: "autoplay" });
    await flush();
    await answer(0);
    await answer(1, new Response(null, { status: 503 }));
    await end();
    expect(player.getState()).toMatchObject({
      status: "failed",
      failedKey: "conv:1:req:0:1",
      failedAfterStart: true,
    });
    const before = calls.length;
    player.retry();
    await flush();
    expect(calls.slice(before).map((call) => call.text)).toEqual([
      "conv:1:req:0:1",
      "conv:1:req:0:2",
    ]);
    await answer(before);
    expect(player.getState()).toMatchObject({ status: "playing", key: "conv:1:req:0:1" });
  });

  it("15 秒で合成を打ち切り、失敗にする", async () => {
    vi.useFakeTimers();
    player.enqueue(keys("0"), { source: "autoplay" });
    await flush();
    vi.advanceTimersByTime(SYNTH_TIMEOUT_MS);
    await flush();
    expect(calls[0].signal.aborted).toBe(true);
    expect(player.getState().status).toBe("failed");
  });

  it("再生を拒まれたら失敗にする", async () => {
    playImpl = () => Promise.reject(new DOMException("no", "NotAllowedError"));
    player.enqueue(keys("0"), { source: "autoplay" });
    await flush();
    await answer(0);
    expect(player.getState()).toMatchObject({ status: "failed", failedAfterStart: false });
  });

  it("許しを取った 1 つの要素の src を差し替えて鳴らし、要素を作り直さない", async () => {
    player.unlock();
    expect(audios).toHaveLength(1);
    expect(audios[0].src.startsWith("data:audio/wav;base64,")).toBe(true);
    await flush();
    player.enqueue(keys("0", "1"), { source: "autoplay" });
    await flush();
    await answer(0);
    await answer(1);
    // 無音の許し取りの終わりの知らせは、一節の終わりとして数えない。
    expect(audios[0].src).toBe("blob:1");
    await end();
    expect(audios[0].src).toBe("blob:2");
    expect(audios).toHaveLength(1);
    player.unlock();
    expect(audios[0].src).toBe("blob:2");
  });

  it("失敗の間に届いた塊は足すだけで、もう一度の後に続けて鳴る", async () => {
    player.enqueue(keys("0"), { source: "autoplay" });
    await flush();
    await answer(0, new Response(null, { status: 502 }));
    player.enqueue(keys("1"), { source: "autoplay" });
    await flush();
    expect(calls).toHaveLength(1);
    expect(player.getState().status).toBe("failed");
    player.retry();
    await flush();
    expect(calls.slice(1).map((call) => call.text)).toEqual(["conv:1:req:0:0", "conv:1:req:0:1"]);
  });
});
