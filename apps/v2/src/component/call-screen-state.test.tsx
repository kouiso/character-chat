// 板 Call の 15 状態を 1 つずつ画面に出し、板の文言と押せる操作を確かめる。
// 段の移りだけを見る試験では、文や「もう一度」が画面から抜けても気づけないため。
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { VoiceResult } from "../lib/tts";
import { CallScreen, type CallScreenProps } from "./call-screen";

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

const HINT = "車やイヤホンのボタンでも、消音と終了ができます";

describe("通話の画面の状態（板 Call）", () => {
  let recognitions: FakeRecognition[];
  let plays: Array<(result: VoiceResult) => void>;

  beforeEach(() => {
    vi.useFakeTimers();
    recognitions = [];
    plays = [];
    vi.stubGlobal(
      "SpeechRecognition",
      class {
        constructor() {
          const rec = new FakeRecognition();
          recognitions.push(rec);
          return rec;
        }
      },
    );
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const open = (overrides: Partial<CallScreenProps["deps"]> = {}) => {
    let latest = { text: "「ん、起きてる」", id: "m1", turn: 1 };
    const deps: CallScreenProps["deps"] = {
      sendText: vi.fn(async () => {
        latest = { text: "「いいよ、ゆっくりで」", id: "m2", turn: 2 };
        return "sent" as const;
      }),
      retryReply: vi.fn(async () => "sent" as const),
      replyFailed: () => false,
      latestAssistant: () => latest,
      playVoice: vi.fn((_key: string, _text: string, onDone: (result: VoiceResult) => void) => {
        plays.push(onDone);
      }),
      stopVoice: vi.fn(),
      ...overrides,
    };
    const onClose = vi.fn();
    render(<CallScreen characterName="霜月 鈴" deps={deps} onClose={onClose} />);
    return { deps, onClose };
  };

  const run = async (event: () => void) => {
    await act(async () => {
      event();
      for (let i = 0; i < 5; i += 1) await Promise.resolve();
    });
  };
  const listening = () => run(() => recognitions.at(-1)?.onstart?.());
  const say = (text: string) =>
    run(() => recognitions.at(-1)?.onresult?.({ results: [[{ transcript: text }]] }));
  const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
  const click = (name: string) => run(() => fireEvent.click(screen.getByRole("button", { name })));

  // 見出しと副の文はまとめて読み上げる欄にある。
  const status = () => screen.getByRole("status").textContent;
  const buttons = () => screen.getAllByRole("button").map((button) => button.textContent);
  const hasLiveMark = () => screen.queryByText("通話中") !== null;
  const hasHint = () => screen.queryByText(HINT) !== null;
  const inCallButtons = ["消音", "通話を終える"];

  it("開いた時（すぐ聞き取り）: 聞いていますと直前の台詞を出す", async () => {
    open();
    await listening();
    expect(status()).toBe("聞いていますどうぞ、話しかけてください。");
    expect(screen.getByText("「ん、起きてる」")).toBeTruthy();
    expect(buttons()).toEqual(inCallButtons);
    expect(hasLiveMark()).toBe(true);
    expect(hasHint()).toBe(true);
  });

  it("消音中: 聞こえていないと出し、もう一度押すと聞き直す", async () => {
    open();
    await listening();
    await click("消音");
    expect(status()).toBe("消音中鈴には聞こえていません。");
    expect(buttons()).toEqual(["消音中", "通話を終える"]);
    await click("消音中");
    expect(status()).toContain("聞いています");
  });

  it("返事を考えている時: 自分の文を見せる", async () => {
    open({ sendText: vi.fn(() => new Promise<never>(() => {})) });
    await listening();
    await say("今日あったこと、聞いてくれる？");
    expect(status()).toBe("考えていますことばを探しています。");
    expect(screen.getByText("今日あったこと、聞いてくれる？")).toBeTruthy();
    expect(buttons()).toEqual(inCallButtons);
  });

  it("返事に時間がかかっている時: 15 秒で知らせを差し替える", async () => {
    open({ sendText: vi.fn(() => new Promise<never>(() => {})) });
    await listening();
    await say("今日あったこと、聞いてくれる？");
    await wait(15_000);
    expect(status()).toBe("考えています少し時間がかかっています");
    expect(screen.getByText("今日あったこと、聞いてくれる？")).toBeTruthy();
    expect(buttons()).toEqual(inCallButtons);
  });

  it("鈴が話している時: 呼び名の見出しと台詞を出す", async () => {
    open();
    await listening();
    await say("ねえ");
    expect(status()).toBe("鈴が話しています");
    expect(screen.getByText("「いいよ、ゆっくりで」")).toBeTruthy();
    expect(buttons()).toEqual(inCallButtons);
    expect(hasHint()).toBe(true);
  });

  it("つなぐのに時間がかかっている時: 終えるだけを出す", async () => {
    const { onClose } = open();
    await wait(5_000);
    expect(status()).toBe("つないでいます少し時間がかかっています");
    expect(buttons()).toEqual(["通話を終える"]);
    expect(hasLiveMark()).toBe(false);
    expect(hasHint()).toBe(false);
    await click("通話を終える");
    expect(onClose).toHaveBeenCalled();
  });

  it("マイクが止められている時: もう一度でつなぎ直す", async () => {
    open();
    await run(() => recognitions[0]?.onerror?.({ error: "not-allowed" }));
    expect(status()).toBe("マイクが止められていますスマホの設定で許可すると、話せます。");
    expect(buttons()).toEqual(["もう一度", "通話を終える"]);
    await click("もう一度");
    expect(status()).toBe("つないでいます");
    expect(recognitions).toHaveLength(2);
  });

  it("聞き取れなかった時: 話し直しを頼み、4 秒で聞いていますに戻る", async () => {
    open();
    await listening();
    await run(() => recognitions[0]?.onerror?.({ error: "network" }));
    expect(status()).toBe("聞き取れませんでしたもう一度、話しかけてください。");
    expect(screen.getByText("「ん、起きてる」")).toBeTruthy();
    expect(buttons()).toEqual(inCallButtons);
    await wait(4_000);
    expect(status()).toContain("聞いています");
  });

  it("車やイヤホンが外れた時: 声を止め、続けるで戻る", async () => {
    const outputs = [{ kind: "audiooutput" }, { kind: "audiooutput" }];
    const devices = Object.assign(new EventTarget(), {
      enumerateDevices: vi.fn(async () => [...outputs]),
    });
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: devices });
    try {
      open();
      await listening();
      outputs.pop();
      await run(() => devices.dispatchEvent(new Event("devicechange")));
      expect(status()).toBe(
        "車やイヤホンが外れました鈴の声を止めています。\n続けると、スマホから声が出ます。",
      );
      expect(buttons()).toEqual(["続ける", "通話を終える"]);
      expect(hasLiveMark()).toBe(true);
      expect(hasHint()).toBe(false);
      await click("続ける");
      expect(status()).toContain("聞いています");
    } finally {
      Reflect.deleteProperty(navigator, "mediaDevices");
    }
  });

  it("オフラインの時: もう一度でつなぎ直す", async () => {
    open();
    await listening();
    await run(() => window.dispatchEvent(new Event("offline")));
    expect(status()).toBe("オフラインですつながったら、もう一度話せます。");
    expect(buttons()).toEqual(["もう一度", "通話を終える"]);
    await click("もう一度");
    expect(status()).toBe("つないでいます");
  });

  it("通話を使えない時: トークに戻るだけを出す", async () => {
    vi.stubGlobal("SpeechRecognition", undefined);
    const { onClose } = open();
    expect(status()).toBe("ここでは通話を使えません文字のトークは、そのまま使えます。");
    expect(buttons()).toEqual(["トークに戻る"]);
    await click("トークに戻る");
    expect(onClose).toHaveBeenCalled();
  });

  it("つながらなかった時: 15 秒であきらめ、もう一度でつなぎ直す", async () => {
    open();
    await wait(15_000);
    expect(status()).toBe("通話がつながりませんでした");
    expect(buttons()).toEqual(["もう一度", "通話を終える"]);
    await click("もう一度");
    expect(status()).toBe("つないでいます");
  });

  it("途中で切れた時: 話がトークに残ると出し、もう一度でつなぎ直す", async () => {
    open();
    await listening();
    await run(() => recognitions[0]?.onerror?.({ error: "audio-capture" }));
    expect(status()).toBe("通話が切れましたここまでの話は、トークに残っています。");
    expect(buttons()).toEqual(["もう一度", "通話を終える"]);
    expect(hasLiveMark()).toBe(false);
    await click("もう一度");
    expect(status()).toBe("つないでいます");
  });

  it("返事が届かなかった時: 自分の文を残し、もう一度で送り直す", async () => {
    let failed = true;
    const retryReply = vi.fn(() => new Promise<never>(() => {}));
    open({ replyFailed: () => failed, retryReply });
    await listening();
    await say("今日あったこと、聞いてくれる？");
    expect(status()).toBe("返事が届きませんでした");
    expect(screen.getByText("今日あったこと、聞いてくれる？")).toBeTruthy();
    expect(buttons()).toEqual(["もう一度", ...inCallButtons]);
    failed = false;
    await click("もう一度");
    expect(retryReply).toHaveBeenCalledWith("今日あったこと、聞いてくれる？");
    expect(status()).toContain("考えています");
  });

  it("鈴の声を出せなかった時: 台詞を残し、もう一度で読み上げ直す", async () => {
    const { deps } = open();
    await listening();
    await say("ねえ");
    await run(() => plays[0]?.("failed"));
    expect(status()).toBe("声を出せませんでした");
    expect(screen.getByText("「いいよ、ゆっくりで」")).toBeTruthy();
    expect(buttons()).toEqual(["もう一度", ...inCallButtons]);
    await click("もう一度");
    expect(deps.playVoice).toHaveBeenCalledTimes(2);
    expect(status()).toBe("鈴が話しています");
  });
});
