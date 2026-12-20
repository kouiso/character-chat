import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { shortCharacterName } from "../lib/character-name";
import { VoiceErrorCard } from "./voice-error-card";
import { VOICE_SLOW_MS, VoiceStatusBar } from "./voice-status-bar";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const preparing = {
  status: "preparing",
  key: "c:1:r:0:0",
  replyKey: "c:1:r",
  characterId: "a",
} as const;

describe("声の帯（板 TalkMore）", () => {
  it("用意している間は短い名前で「声を用意しています」、5 秒を超えたら「少し時間がかかっています」を足す", () => {
    vi.useFakeTimers();
    const name = shortCharacterName("クラウディア・フォン・ローゼンベルク");
    render(<VoiceStatusBar state={preparing} name={name} onStop={() => {}} />);
    expect(screen.getByRole("status")).toHaveTextContent("クラウディアの声を用意しています");
    expect(screen.getByRole("button", { name: "声で聞くのを止める" })).toHaveTextContent("止める");
    act(() => {
      vi.advanceTimersByTime(VOICE_SLOW_MS);
    });
    expect(screen.getByRole("status")).toHaveTextContent(
      "クラウディアの声を用意しています 少し時間がかかっています",
    );
  });

  it("失敗の後に同じ一節を用意し直したら、遅れの文は 5 秒たつまで出さない", () => {
    vi.useFakeTimers();
    const { rerender } = render(<VoiceStatusBar state={preparing} name="鈴" onStop={() => {}} />);
    act(() => {
      vi.advanceTimersByTime(VOICE_SLOW_MS);
    });
    expect(screen.getByRole("status")).toHaveTextContent("少し時間がかかっています");
    rerender(
      <VoiceStatusBar
        state={{
          status: "failed",
          failedKey: preparing.key,
          failedReplyKey: preparing.replyKey,
          failedAfterStart: false,
        }}
        name="鈴"
        onStop={() => {}}
      />,
    );
    rerender(<VoiceStatusBar state={preparing} name="鈴" onStop={() => {}} />);
    expect(screen.getByRole("status")).not.toHaveTextContent("少し時間がかかっています");
    act(() => {
      vi.advanceTimersByTime(VOICE_SLOW_MS);
    });
    expect(screen.getByRole("status")).toHaveTextContent("少し時間がかかっています");
  });

  it("鳴っている間は「声で聞いています」、止めるで止める", () => {
    const onStop = vi.fn();
    render(
      <VoiceStatusBar
        state={{ ...preparing, status: "playing" }}
        name={shortCharacterName("霜月 鈴")}
        onStop={onStop}
      />,
    );
    expect(screen.getByRole("status")).toHaveTextContent("鈴の声で聞いています");
    fireEvent.click(screen.getByRole("button", { name: "声を止める" }));
    expect(onStop).toHaveBeenCalledOnce();
  });

  it("鳴っていない時と失敗の時は帯を出さない", () => {
    const { rerender } = render(
      <VoiceStatusBar state={{ status: "idle" }} name="鈴" onStop={() => {}} />,
    );
    expect(screen.queryByRole("status")).toBeNull();
    rerender(
      <VoiceStatusBar
        state={{
          status: "failed",
          failedKey: "c:1:r:0:0",
          failedReplyKey: "c:1:r",
          failedAfterStart: false,
        }}
        name="鈴"
        onStop={() => {}}
      />,
    );
    expect(screen.queryByRole("status")).toBeNull();
  });
});

describe("声で聞けなかった時の札（板 TalkError）", () => {
  it("鳴る前の失敗と途中の失敗で文を分け、もう一度を出し、閉じるは無い", () => {
    const onRetry = vi.fn();
    const { rerender } = render(<VoiceErrorCard afterStart={false} onRetry={onRetry} />);
    expect(screen.getByRole("alert")).toHaveTextContent("声を出せませんでした。");
    rerender(<VoiceErrorCard afterStart onRetry={onRetry} />);
    expect(screen.getByRole("alert")).toHaveTextContent("声が途中で止まりました。");
    expect(screen.getAllByRole("button")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "もう一度" }));
    expect(onRetry).toHaveBeenCalledOnce();
  });
});
