// 通話の画面の動き（RIT-213）。sendText が返答確定を待つ契約に頼っているので、古い返事の
// 読み直し・読み上げ欠落・切った後の読み上げへ静かに戻らんよう、聞く→送る→話す→聞くの順を見る。
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { VoiceResult } from "../lib/tts";
import { useVoiceCall, type SendOutcome, type VoiceCallDeps } from "./use-voice-call";

type Assistant = { text: string; id?: string; turn?: number } | undefined;

class FakeRecognition {
  lang = "";
  continuous = false;
  interimResults = false;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null =
    null;
  onstart: (() => void) | null = null;
  onend: (() => void) | null = null;
  onerror: ((event: { error?: string }) => void) | null = null;
  start = vi.fn();
  stop = vi.fn();
  abort = vi.fn();
}

const transcriptEvent = (text: string) => ({ results: [[{ transcript: text }]] });

const flush = async () => {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
};

describe("通話の画面の動き", () => {
  let recognitions: FakeRecognition[];

  beforeEach(() => {
    recognitions = [];
    (window as unknown as { SpeechRecognition: unknown }).SpeechRecognition = class {
      constructor() {
        const rec = new FakeRecognition();
        recognitions.push(rec);
        return rec;
      }
    };
    // 通話は残り時間を照会せずに始まる（課金の無料枠は外した）。照会が戻れば検査で落ちる。
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("音声通話は fetch を呼ばない");
      }),
    );
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    delete (window as unknown as { SpeechRecognition?: unknown }).SpeechRecognition;
  });

  const makeDeps = (overrides: Partial<VoiceCallDeps> = {}) => {
    let assistant: Assistant = { text: "「ん、起きてる」", id: "m1", turn: 1 };
    let failed = false;
    const plays: Array<(result: VoiceResult) => void> = [];
    const deps: VoiceCallDeps = {
      sendText: vi.fn(async (): Promise<SendOutcome> => {
        // 本物の sendText は consume 完了まで待つ。解決時には履歴へ新しい返事が載る。
        assistant = { text: "「いいよ」<action>笑う</action>", id: "m2", turn: 2 };
        return "sent";
      }),
      retryReply: vi.fn(async (): Promise<SendOutcome> => "sent"),
      replyFailed: () => failed,
      latestAssistant: () => assistant,
      playVoice: vi.fn((_key: string, _text: string, onDone: (result: VoiceResult) => void) => {
        plays.push(onDone);
      }),
      stopVoice: vi.fn(),
      onRemoteHangUp: vi.fn(),
      ...overrides,
    };
    return {
      deps,
      plays,
      setAssistant: (next: Assistant) => {
        assistant = next;
      },
      setFailed: (next: boolean) => {
        failed = next;
      },
    };
  };

  const openCall = async (deps: VoiceCallDeps) => {
    const view = renderHook(() => useVoiceCall(deps));
    await act(async () => {
      view.result.current.open();
    });
    return view;
  };

  const startListening = async (rec: FakeRecognition | undefined) => {
    await act(async () => {
      rec?.onstart?.();
    });
  };

  const speak = async (rec: FakeRecognition | undefined, text: string) => {
    await act(async () => {
      rec?.onresult?.(transcriptEvent(text));
      await flush();
    });
  };

  it("つないで聞き、返事が確定してから台詞を読み上げ、読み終えたら聞き直す", async () => {
    const { deps, plays } = makeDeps();
    const view = await openCall(deps);
    expect(view.result.current.view).toBe("connecting");
    expect(view.result.current.model.line).toBe("「ん、起きてる」");

    await startListening(recognitions[0]);
    expect(view.result.current.view).toBe("listening");

    await speak(recognitions[0], "こんにちは");
    expect(deps.sendText).toHaveBeenCalledWith("こんにちは");
    expect(view.result.current.view).toBe("speaking");
    // 画面には台詞だけ、読み上げには全文を渡す（台詞の選び出しは読み上げ側）。
    expect(view.result.current.model.line).toBe("「いいよ」");
    expect(vi.mocked(deps.playVoice).mock.calls[0]?.[1]).toBe("「いいよ」<action>笑う</action>");

    await act(async () => {
      plays[0]?.("ended");
    });
    expect(view.result.current.view).toBe("listening");
    expect(recognitions).toHaveLength(2);
  });

  it("新しい返事が無ければ読み上げず、そのまま聞き直す", async () => {
    const { deps } = makeDeps({ sendText: vi.fn(async (): Promise<SendOutcome> => "sent") });
    const view = await openCall(deps);
    await startListening(recognitions[0]);
    await speak(recognitions[0], "ねえ");
    expect(deps.playVoice).not.toHaveBeenCalled();
    expect(view.result.current.view).toBe("listening");
    expect(recognitions).toHaveLength(2);
  });

  it("返事が失敗の段で終わったら届かなかったと出し、もう一度は同じ文で送り直す", async () => {
    const harness = makeDeps();
    harness.setFailed(true);
    const view = await openCall(harness.deps);
    await startListening(recognitions[0]);
    await speak(recognitions[0], "聞いて");
    expect(view.result.current.view).toBe("reply_failed");
    expect(view.result.current.model.heard).toBe("聞いて");

    harness.setFailed(false);
    harness.setAssistant({ text: "「うん」", id: "m3", turn: 3 });
    await act(async () => {
      view.result.current.retry();
      await flush();
    });
    expect(harness.deps.retryReply).toHaveBeenCalledWith("聞いて");
  });

  it("送信が例外で落ちても、返事が届かなかったにしてもう一度を押せる", async () => {
    const { deps } = makeDeps({
      sendText: vi.fn(async (): Promise<SendOutcome> => {
        throw new Error("boom");
      }),
    });
    const view = await openCall(deps);
    await startListening(recognitions[0]);
    await speak(recognitions[0], "ねえ");
    expect(view.result.current.view).toBe("reply_failed");
  });

  it("オフラインで送れなかった時はオフラインの画面にする", async () => {
    const { deps } = makeDeps({ sendText: vi.fn(async (): Promise<SendOutcome> => "offline") });
    const view = await openCall(deps);
    await startListening(recognitions[0]);
    await speak(recognitions[0], "ねえ");
    expect(view.result.current.view).toBe("offline");
  });

  it("マイクを断られたら止められた画面にし、もう一度で口を作り直してつなぎ直す", async () => {
    const { deps } = makeDeps();
    const view = await openCall(deps);
    await act(async () => {
      recognitions[0]?.onerror?.({ error: "not-allowed" });
      await flush();
    });
    expect(view.result.current.view).toBe("mic_blocked");

    await act(async () => {
      view.result.current.retry();
    });
    expect(view.result.current.view).toBe("connecting");
    expect(recognitions).toHaveLength(2);
    expect(recognitions[1]?.start).toHaveBeenCalled();
  });

  it("黙っていた知らせは失敗にせず、同じ認識を張り直して聞き続ける", async () => {
    const { deps } = makeDeps();
    const view = await openCall(deps);
    await startListening(recognitions[0]);
    await act(async () => {
      recognitions[0]?.onerror?.({ error: "no-speech" });
      recognitions[0]?.onend?.();
      await flush();
    });
    expect(view.result.current.view).toBe("listening");
    expect(recognitions[0]?.start).toHaveBeenCalledTimes(2);
  });

  it("一時的な失敗は聞き取れなかったと出し、少し置いて聞き直す", async () => {
    vi.useFakeTimers();
    const { deps } = makeDeps();
    const view = await openCall(deps);
    await startListening(recognitions[0]);
    await act(async () => {
      recognitions[0]?.onerror?.({ error: "network" });
      await flush();
    });
    expect(view.result.current.view).toBe("recognize_failed");
    // すぐには張り直さず、間を置いてから聞き直す。
    expect(recognitions).toHaveLength(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(800);
    });
    expect(recognitions).toHaveLength(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3200);
    });
    expect(view.result.current.view).toBe("listening");
    expect(recognitions.length).toBeGreaterThanOrEqual(2);
  });

  it("消音の間はマイクを止め、戻すと聞き直す", async () => {
    const { deps } = makeDeps();
    const view = await openCall(deps);
    await startListening(recognitions[0]);
    await act(async () => {
      view.result.current.toggleMute();
    });
    expect(view.result.current.view).toBe("muted");
    expect(recognitions[0]?.abort).toHaveBeenCalled();
    // 止めた認識に後から結果が来ても送らない。
    await speak(recognitions[0], "聞こえてる？");
    expect(deps.sendText).not.toHaveBeenCalled();

    await act(async () => {
      view.result.current.toggleMute();
    });
    expect(view.result.current.view).toBe("listening");
    expect(recognitions).toHaveLength(2);
  });

  it("声を出せなかったら知らせ、もう一度で同じ返事を読み直す", async () => {
    const { deps, plays } = makeDeps();
    const view = await openCall(deps);
    await startListening(recognitions[0]);
    await speak(recognitions[0], "こんにちは");
    await act(async () => {
      plays[0]?.("failed");
    });
    expect(view.result.current.view).toBe("voice_failed");
    await act(async () => {
      view.result.current.retry();
    });
    expect(view.result.current.view).toBe("speaking");
    expect(deps.playVoice).toHaveBeenCalledTimes(2);
    expect(vi.mocked(deps.playVoice).mock.calls[1]?.[1]).toBe("「いいよ」<action>笑う</action>");
  });

  it("つながらないまま 15 秒たつと、つながらなかったにする", async () => {
    vi.useFakeTimers();
    const { deps } = makeDeps();
    const view = await openCall(deps);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(view.result.current.view).toBe("connecting_slow");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(view.result.current.view).toBe("connect_failed");
    expect(recognitions[0]?.abort).toHaveBeenCalled();
  });

  it("返事を 120 秒待っても届かなければ、届かなかったにして後から来た返事は読まない", async () => {
    vi.useFakeTimers();
    let resolveSend: (value: SendOutcome) => void = () => {};
    const harness = makeDeps({
      sendText: vi.fn(
        () =>
          new Promise<SendOutcome>((resolve) => {
            resolveSend = resolve;
          }),
      ),
    });
    const view = await openCall(harness.deps);
    await startListening(recognitions[0]);
    await speak(recognitions[0], "こんにちは");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    expect(view.result.current.view).toBe("thinking_slow");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(105_000);
    });
    expect(view.result.current.view).toBe("reply_failed");
    harness.setAssistant({ text: "遅れた返事", id: "m9", turn: 9 });
    await act(async () => {
      resolveSend("sent");
      await flush();
    });
    expect(harness.deps.playVoice).not.toHaveBeenCalled();
    expect(view.result.current.view).toBe("reply_failed");
  });

  it("返事を待つ間に切ったら、後から届いた返事を読み上げない", async () => {
    let resolveSend: (value: SendOutcome) => void = () => {};
    const harness = makeDeps({
      sendText: vi.fn(
        () =>
          new Promise<SendOutcome>((resolve) => {
            resolveSend = resolve;
          }),
      ),
    });
    const view = await openCall(harness.deps);
    await startListening(recognitions[0]);
    await speak(recognitions[0], "こんにちは");
    expect(view.result.current.view).toBe("thinking");

    act(() => {
      view.result.current.hangUp();
    });
    harness.setAssistant({ text: "遅れた返事", id: "m9", turn: 9 });
    await act(async () => {
      resolveSend("sent");
      await flush();
    });
    expect(harness.deps.playVoice).not.toHaveBeenCalled();
    expect(recognitions[0]?.abort).toHaveBeenCalled();
  });

  it("話している途中で外れたら声を止め、続けるとスマホから読み直す", async () => {
    const { deps } = makeDeps();
    const outputs = [2, 1];
    const listeners: Array<() => void> = [];
    vi.stubGlobal("navigator", {
      ...navigator,
      onLine: true,
      mediaDevices: {
        enumerateDevices: vi.fn(async () =>
          Array.from({ length: outputs[0] ?? 0 }, () => ({ kind: "audiooutput" })),
        ),
        addEventListener: (_: string, listener: () => void) => listeners.push(listener),
        removeEventListener: vi.fn(),
      },
    });
    const view = await openCall(deps);
    await act(async () => {
      await flush();
    });
    await startListening(recognitions[0]);
    await speak(recognitions[0], "こんにちは");
    expect(view.result.current.view).toBe("speaking");

    outputs.shift();
    await act(async () => {
      for (const listener of listeners) listener();
      await flush();
    });
    expect(view.result.current.view).toBe("output_lost");
    expect(deps.stopVoice).toHaveBeenCalled();

    await act(async () => {
      view.result.current.continueCall();
    });
    expect(view.result.current.view).toBe("speaking");
    expect(deps.playVoice).toHaveBeenCalledTimes(2);
  });
});
