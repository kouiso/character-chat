// アプリの聞き取りは端末で区切り方が違い（Android は自分で区切り、確定が後から届く。
// iOS は止めるまで聞き続ける）、実機は CI で動かせない。区切りの時計をここで固定する。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createNativeSpeechInput,
  NATIVE_FINAL_GRACE_MS,
  NATIVE_NO_SPEECH_MS,
  NATIVE_POLL_MS,
  NATIVE_SILENCE_MS,
  SpeechInputError,
  type NativeRecognizer,
} from "./speech-input";

class FakeRecognizer implements NativeRecognizer {
  isAvailable = true;
  permitted = true;
  startError: Error | null = null;
  listening = true;
  partialListeners = new Set<(text: string) => void>();
  stoppedListeners = new Set<() => void>();
  // iOS の動き: 止めると確定の結果と終わりの知らせが続けて届く。
  onStop: (() => void) | null = null;
  start = vi.fn(async () => {
    if (this.startError) throw this.startError;
  });
  stop = vi.fn(async () => {
    this.onStop?.();
  });
  available = async () => this.isAvailable;
  isListening = async () => this.listening;
  ensurePermission = async () => this.permitted;
  onPartial = async (listener: (text: string) => void) => {
    this.partialListeners.add(listener);
    return () => void this.partialListeners.delete(listener);
  };
  onStopped = async (listener: () => void) => {
    this.stoppedListeners.add(listener);
    return () => void this.stoppedListeners.delete(listener);
  };
  emitPartial(text: string) {
    for (const listener of this.partialListeners) listener(text);
  }
  emitStopped() {
    for (const listener of this.stoppedListeners) listener();
  }
}

// listen の中の await（準備・登録・start）を流し切る。
const flush = async () => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
};

describe("アプリの聞き取り", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("iOS: 途中の結果が止んだら止め、確定の文を返す", async () => {
    const recognizer = new FakeRecognizer();
    recognizer.onStop = () => {
      recognizer.emitPartial("こんにちは、元気？");
      recognizer.emitStopped();
    };
    const input = createNativeSpeechInput(recognizer);
    const heard = input.listen();
    await flush();
    expect(recognizer.start).toHaveBeenCalledTimes(1);

    recognizer.emitPartial("こんにちは");
    await vi.advanceTimersByTimeAsync(NATIVE_SILENCE_MS - 1);
    expect(recognizer.stop).not.toHaveBeenCalled();
    recognizer.emitPartial("こんにちは、元気");
    await vi.advanceTimersByTimeAsync(NATIVE_SILENCE_MS);

    expect(recognizer.stop).toHaveBeenCalledTimes(1);
    await expect(heard).resolves.toBe("こんにちは、元気？");
    // 終わった後は知らせを受けない（次の聞き取りへ混ざらん）。
    expect(recognizer.partialListeners.size).toBe(0);
    expect(recognizer.stoppedListeners.size).toBe(0);
  });

  it("Android: 端末が区切った後に届く確定の文を返す", async () => {
    const recognizer = new FakeRecognizer();
    const input = createNativeSpeechInput(recognizer);
    const heard = input.listen();
    await flush();

    recognizer.emitPartial("今日は");
    recognizer.emitStopped();
    await vi.advanceTimersByTimeAsync(NATIVE_FINAL_GRACE_MS / 2);
    recognizer.emitPartial("今日は晴れ");

    await expect(heard).resolves.toBe("今日は晴れ");
  });

  it("Android: 区切った後に確定が届かなくても、途中の文で返す", async () => {
    const recognizer = new FakeRecognizer();
    const input = createNativeSpeechInput(recognizer);
    const heard = input.listen();
    await flush();

    recognizer.emitPartial("おはよう");
    recognizer.emitStopped();
    await vi.advanceTimersByTimeAsync(NATIVE_FINAL_GRACE_MS);

    await expect(heard).resolves.toBe("おはよう");
  });

  it("何も聞こえない時は区切って空文字を返し、通話の流れに聞き直させる", async () => {
    const recognizer = new FakeRecognizer();
    const input = createNativeSpeechInput(recognizer);
    const heard = input.listen();
    await flush();

    await vi.advanceTimersByTimeAsync(NATIVE_NO_SPEECH_MS);
    expect(recognizer.stop).toHaveBeenCalledTimes(1);
    // 部品が既に止まっていて終わりの知らせが来なくても、待ちを切る。
    await vi.advanceTimersByTimeAsync(NATIVE_FINAL_GRACE_MS);

    await expect(heard).resolves.toBe("");
  });

  it("Android: 話し出す前に端末が時間切れで止まった時は、知らせが無くても区切って聞き直させる", async () => {
    const recognizer = new FakeRecognizer();
    const input = createNativeSpeechInput(recognizer);
    const heard = input.listen();
    await flush();

    // Android は話し出す前の時間切れでは終わりの知らせを出さず、聞き取りを止めるだけ。
    await vi.advanceTimersByTimeAsync(5000);
    recognizer.listening = false;
    await vi.advanceTimersByTimeAsync(NATIVE_POLL_MS + NATIVE_FINAL_GRACE_MS);

    await expect(heard).resolves.toBe("");
    // 何も聞こえない時の区切り（10 秒）を待たずに返す。
    expect(recognizer.stop).not.toHaveBeenCalled();
  });

  it("許可が無い時は直らない失敗として理由つきで落ちる", async () => {
    const recognizer = new FakeRecognizer();
    recognizer.permitted = false;
    const input = createNativeSpeechInput(recognizer);

    const failure = await input.listen().catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(SpeechInputError);
    expect(failure).toMatchObject({ reason: "permission" });
    expect(recognizer.start).not.toHaveBeenCalled();
  });

  it("聞き取りの無い端末は対応していないと落ちる", async () => {
    const recognizer = new FakeRecognizer();
    recognizer.isAvailable = false;
    const input = createNativeSpeechInput(recognizer);

    await expect(input.listen()).rejects.toMatchObject({ reason: "unsupported" });
  });

  it("iOS がマイクを断った時の start の失敗も許可の失敗として扱う", async () => {
    const recognizer = new FakeRecognizer();
    recognizer.startError = new Error("User denied access to microphone");
    const input = createNativeSpeechInput(recognizer);

    const heard = input.listen().catch((error: unknown) => error);
    await flush();

    expect(await heard).toMatchObject({ reason: "permission" });
    expect(recognizer.partialListeners.size).toBe(0);
  });

  it("一時的な start の失敗は直る失敗として落ちる", async () => {
    const recognizer = new FakeRecognizer();
    recognizer.startError = new Error("Ongoing speech recognition");
    const input = createNativeSpeechInput(recognizer);

    const heard = input.listen().catch((error: unknown) => error);
    await flush();

    const failure = await heard;
    expect(failure).toBeInstanceOf(Error);
    expect(failure).not.toBeInstanceOf(SpeechInputError);
  });

  it("通話を切ると聞き取りを止め、知らせを外す", async () => {
    const recognizer = new FakeRecognizer();
    const input = createNativeSpeechInput(recognizer);
    const settled = vi.fn();
    void input.listen().then(settled, settled);
    await flush();

    input.abort();
    recognizer.emitPartial("切った後の声");
    await vi.advanceTimersByTimeAsync(NATIVE_NO_SPEECH_MS + NATIVE_FINAL_GRACE_MS);

    expect(recognizer.stop).toHaveBeenCalledTimes(1);
    expect(recognizer.partialListeners.size).toBe(0);
    expect(settled).not.toHaveBeenCalled();
  });

  it("許可の確かめは最初の一回だけ行う", async () => {
    const recognizer = new FakeRecognizer();
    const ensure = vi.spyOn(recognizer, "ensurePermission");
    const input = createNativeSpeechInput(recognizer);

    for (let round = 0; round < 2; round += 1) {
      const heard = input.listen();
      await flush();
      recognizer.emitPartial(`声${round}`);
      recognizer.emitStopped();
      recognizer.emitPartial(`声${round}`);
      await heard;
    }

    expect(ensure).toHaveBeenCalledTimes(1);
    expect(recognizer.start).toHaveBeenCalledTimes(2);
  });
});
