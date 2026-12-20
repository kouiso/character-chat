// sendText が返答確定を待つ契約に直した経緯がある（RIT-213 の読み上げ欠落）。
// この検査が無いと、古い返事の読み直しや読み上げ欠落へ静かに戻る。
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useVoiceCall } from "./use-voice-call";

type Assistant = { text: string; id?: string; turn?: number } | undefined;

class FakeRecognition {
  lang = "";
  continuous = false;
  interimResults = false;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null =
    null;
  onend: (() => void) | null = null;
  onerror: ((event: { error?: string }) => void) | null = null;
  start = vi.fn();
  stop = vi.fn();
  abort = vi.fn();
}

const transcriptEvent = (text: string) => ({ results: [[{ transcript: text }]] });

describe("音声通話の送受話ループ", () => {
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
    vi.unstubAllGlobals();
  });

  const startCall = async (deps: Parameters<typeof useVoiceCall>[0]) => {
    const view = renderHook(() => useVoiceCall(deps));
    await act(async () => {
      view.result.current.start();
    });
    return view;
  };

  it("返答が確定してから新しいアシスタント文を読み上げる", async () => {
    let assistant: Assistant = { text: "前の返事", id: "m1", turn: 1 };
    const sendText = vi.fn(async () => {
      // 本物の sendText は consume 完了まで待つ。解決時には履歴へ新しい返事が載る。
      assistant = { text: "新しい返事", id: "m2", turn: 2 };
    });
    const playVoice = vi.fn();
    const view = await startCall({
      sendText,
      latestAssistant: () => assistant,
      playVoice,
    });
    const rec = recognitions[0];

    await act(async () => {
      rec.onresult?.(transcriptEvent("こんにちは"));
      await Promise.resolve();
    });

    expect(sendText).toHaveBeenCalledWith("こんにちは");
    expect(playVoice).toHaveBeenCalledTimes(1);
    expect(playVoice.mock.calls[0][1]).toBe("新しい返事");
    expect(view.result.current.state).toBe("speaking");
    view.unmount();
  });

  it("返答が載らず終わった時は古い返事を読み直さず聞き返しへ戻る", async () => {
    const assistant: Assistant = { text: "前の返事", id: "m1", turn: 1 };
    const sendText = vi.fn(async () => {});
    const playVoice = vi.fn();
    const view = await startCall({
      sendText,
      latestAssistant: () => assistant,
      playVoice,
    });
    const rec = recognitions[0];

    await act(async () => {
      rec.onresult?.(transcriptEvent("こんにちは"));
      await Promise.resolve();
    });

    expect(playVoice).not.toHaveBeenCalled();
    expect(view.result.current.state).toBe("listening");
    // 聞き返しのために新しい認識が張り直される。
    expect(recognitions.length).toBe(2);
    view.unmount();
  });

  it("マイクの許可が無い時は聞き直さずに止め、理由を返す", async () => {
    const view = await startCall({
      sendText: vi.fn(async () => {}),
      latestAssistant: () => undefined,
      playVoice: vi.fn(),
    });

    await act(async () => {
      recognitions[0].onerror?.({ error: "not-allowed" });
      await Promise.resolve();
    });

    expect(view.result.current.state).toBe("idle");
    expect(view.result.current.error).toContain("許可");
    // 許可が無いまま認識を張り直し続けない。
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 900));
    });
    expect(recognitions.length).toBe(1);

    // かけ直すと理由は消え、もう一度聞き取りを始める。
    await act(async () => {
      view.result.current.start();
    });
    expect(view.result.current.error).toBeNull();
    expect(recognitions.length).toBe(2);
    view.unmount();
  });

  it("一時的な聞き取りの失敗は理由を出さずに聞き直す", async () => {
    const view = await startCall({
      sendText: vi.fn(async () => {}),
      latestAssistant: () => undefined,
      playVoice: vi.fn(),
    });

    await act(async () => {
      recognitions[0].onerror?.({ error: "network" });
      await new Promise((resolve) => setTimeout(resolve, 900));
    });

    expect(view.result.current.error).toBeNull();
    expect(view.result.current.state).toBe("listening");
    expect(recognitions.length).toBe(2);
    view.unmount();
  });

  it("切ってすぐかけ直しても、前の回の聞き直しで認識が二本立たない", async () => {
    const view = await startCall({
      sendText: vi.fn(async () => {}),
      latestAssistant: () => undefined,
      playVoice: vi.fn(),
    });

    await act(async () => {
      recognitions[0].onerror?.({ error: "network" });
      await Promise.resolve();
    });
    // 聞き直しの時計が残っている間に切ってかけ直す。
    await act(async () => {
      view.result.current.stop();
      view.result.current.start();
    });
    expect(recognitions.length).toBe(2);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 900));
    });

    expect(recognitions.length).toBe(2);
    view.unmount();
  });
});
