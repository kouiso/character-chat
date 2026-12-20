// 通話の画面の状態の表（板 Call）。どの出来事でどの状態へ移るかが崩れると、
// 固まった画面や、押せない「もう一度」がそのまま出る。
import { describe, expect, it } from "vitest";

import {
  callReducer,
  callView,
  initialCallModel,
  shouldListen,
  type CallEvent,
  type CallModel,
} from "./call-machine";

const run = (events: CallEvent[], from: CallModel = initialCallModel): CallModel =>
  events.reduce(callReducer, from);

const opened: CallEvent = { type: "OPEN", supported: true, online: true, line: "「ん、起きてる」" };
const inCall = run([opened, { type: "LISTENING" }]);

describe("通話の状態の表", () => {
  it("開くとつなぎ、聞き始めたら直前の台詞を残して聞いている", () => {
    const model = run([opened]);
    expect(model.phase).toBe("connecting");
    expect(model.line).toBe("「ん、起きてる」");
    expect(callView(inCall)).toBe("listening");
    expect(inCall.line).toBe("「ん、起きてる」");
  });

  it("使えない端末とオフラインは、開いた時からその画面を出す", () => {
    expect(run([{ type: "OPEN", supported: false, online: true }]).phase).toBe("unsupported");
    expect(run([{ type: "OPEN", supported: true, online: false }]).phase).toBe("offline");
  });

  it("つなぐのが遅いと知らせ、時間切れでつながらなかったにする", () => {
    expect(run([opened, { type: "CONNECT_SLOW" }]).phase).toBe("connecting_slow");
    expect(run([opened, { type: "CONNECT_SLOW" }, { type: "CONNECT_TIMEOUT" }]).phase).toBe(
      "connect_failed",
    );
    // 聞き始めた後の時間切れは無視する。
    expect(run([{ type: "CONNECT_TIMEOUT" }], inCall).phase).toBe("listening");
  });

  it("聞き取った文で考え、返事で話し、読み終えたら聞き直す", () => {
    const thinking = run([{ type: "HEARD", text: " 今日あったこと " }], inCall);
    expect(thinking.phase).toBe("thinking");
    expect(thinking.heard).toBe("今日あったこと");
    expect(shouldListen(thinking)).toBe(false);
    expect(run([{ type: "REPLY_SLOW" }], thinking).phase).toBe("thinking_slow");
    const speaking = run([{ type: "REPLY_OK", line: "「いいよ」" }], thinking);
    expect(speaking.phase).toBe("speaking");
    expect(speaking.line).toBe("「いいよ」");
    expect(run([{ type: "SPEAK_DONE" }], speaking).phase).toBe("listening");
  });

  it("消音は自分のマイクだけを止め、聞いている段でだけ消音中と見せる", () => {
    const muted = run([{ type: "MUTE" }], inCall);
    expect(callView(muted)).toBe("muted");
    expect(shouldListen(muted)).toBe(false);
    // 消音中は聞き取った文を受けない。
    expect(run([{ type: "HEARD", text: "聞こえた" }], muted).phase).toBe("listening");
    // 話している間に消音しても、キャラの声は止めない。
    const speaking = run(
      [{ type: "HEARD", text: "a" }, { type: "REPLY_OK", line: "b" }, { type: "MUTE" }],
      inCall,
    );
    expect(callView(speaking)).toBe("speaking");
    expect(callView(run([{ type: "SPEAK_DONE" }], speaking))).toBe("muted");
    expect(callView(run([{ type: "MUTE" }], muted))).toBe("listening");
  });

  it("聞き取れなかった知らせは少し出して聞いているへ戻る", () => {
    const failed = run([{ type: "NO_SPEECH" }], inCall);
    expect(failed.phase).toBe("recognize_failed");
    expect(shouldListen(failed)).toBe(true);
    expect(run([{ type: "RECOVER" }], failed).phase).toBe("listening");
    expect(run([{ type: "HEARD", text: "もう一回" }], failed).phase).toBe("thinking");
  });

  it("返事が届かなかった時は自分の文を残し、もう一度で考え直す", () => {
    const failed = run([{ type: "HEARD", text: "聞いて" }, { type: "REPLY_FAIL" }], inCall);
    expect(failed.phase).toBe("reply_failed");
    expect(failed.heard).toBe("聞いて");
    expect(run([{ type: "RETRY", online: true }], failed).phase).toBe("thinking");
  });

  it("声を出せなかった時は、もう一度で同じ台詞を話し直す", () => {
    const failed = run(
      [{ type: "HEARD", text: "a" }, { type: "REPLY_OK", line: "「…」" }, { type: "SPEAK_FAIL" }],
      inCall,
    );
    expect(failed.phase).toBe("voice_failed");
    const again = run([{ type: "RETRY", online: true }], failed);
    expect(again.phase).toBe("speaking");
    expect(again.line).toBe("「…」");
  });

  it("車やイヤホンが外れたら止め、続けると元の段へ戻る", () => {
    const speaking = run(
      [
        { type: "HEARD", text: "a" },
        { type: "REPLY_OK", line: "b" },
      ],
      inCall,
    );
    const lost = run([{ type: "OUTPUT_LOST" }], speaking);
    expect(lost.phase).toBe("output_lost");
    expect(run([{ type: "CONTINUE" }], lost).phase).toBe("speaking");
  });

  it("外れている間に返事が決まったら、続けた後に話す", () => {
    const thinking = run([{ type: "HEARD", text: "a" }], inCall);
    const lost = run(
      [{ type: "OUTPUT_LOST" }, { type: "REPLY_OK", line: "「おかえり」" }],
      thinking,
    );
    expect(lost.phase).toBe("output_lost");
    const resumed = run([{ type: "CONTINUE" }], lost);
    expect(resumed.phase).toBe("speaking");
    expect(resumed.line).toBe("「おかえり」");
  });

  it("マイクの拒否・切断・オフラインは、もう一度でつなぎ直す", () => {
    expect(run([opened, { type: "MIC_DENIED" }]).phase).toBe("mic_blocked");
    expect(run([{ type: "INPUT_LOST" }], inCall).phase).toBe("dropped");
    expect(run([opened, { type: "INPUT_LOST" }]).phase).toBe("connect_failed");
    const offline = run([{ type: "OFFLINE" }], inCall);
    expect(offline.phase).toBe("offline");
    // オフラインのまま押しても画面は変わらない。
    expect(run([{ type: "RETRY", online: false }], offline).phase).toBe("offline");
    for (const phase of ["mic_blocked", "dropped", "connect_failed", "offline"] as const) {
      expect(run([{ type: "RETRY", online: true }], { ...inCall, phase }).phase).toBe("connecting");
    }
  });

  it("つなぐ途中は消音を受けず、つなぎ直しは消音を外す", () => {
    expect(run([opened, { type: "MUTE" }]).muted).toBe(false);
    const mutedThenDropped = run([{ type: "MUTE" }, { type: "INPUT_LOST" }], inCall);
    expect(mutedThenDropped.muted).toBe(true);
    const again = run([{ type: "RETRY", online: true }], mutedThenDropped);
    expect(again.phase).toBe("connecting");
    expect(again.muted).toBe(false);
  });

  it("使えない画面は何を受けても変わらない", () => {
    const unsupported = run([{ type: "OPEN", supported: false, online: true }]);
    for (const event of [
      { type: "MIC_DENIED" },
      { type: "RETRY", online: true },
      { type: "OFFLINE" },
      { type: "LISTENING" },
    ] satisfies CallEvent[]) {
      expect(run([event], unsupported).phase).toBe("unsupported");
    }
  });
});
