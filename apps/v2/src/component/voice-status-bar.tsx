// 声の帯（板 TalkMore「声を用意している時」「声で聞いている時」）。入力の帯のすぐ上に出し、
// 用意している・鳴っている間だけ見せる。失敗は返事の下の札が持つので帯は出さない。
import { useEffect, useState } from "react";

import type { VoicePlayerState } from "../lib/voice-player";

import "./voice-status-bar.css";

// これを超えて用意が続いたら「少し時間がかかっています」を足す（板 Voice の試し聞きと同じ文と秒数）。
export const VOICE_SLOW_MS = 5_000;

const useSlow = (key: string | null) => {
  const [slowKey, setSlowKey] = useState<string | null>(null);
  useEffect(() => {
    if (key === null) return;
    const timer = setTimeout(() => setSlowKey(key), VOICE_SLOW_MS);
    // 用意を離れたら判定を捨てる。同じ一節を「もう一度」で用意し直した時に、すぐ遅れの文を出さない。
    return () => {
      clearTimeout(timer);
      setSlowKey(null);
    };
  }, [key]);
  return key !== null && slowKey === key;
};

export const VoiceStatusBar = ({
  state,
  name,
  onStop,
}: {
  state: VoicePlayerState;
  // 短い名前（shortCharacterName の戻り値）。
  name: string;
  // 吹き出しの側に「声を止める」が出ている時は、帯にボタンを重ねない。
  onStop?: () => void;
}) => {
  const slow = useSlow(state.status === "preparing" ? state.key : null);
  if (state.status !== "preparing" && state.status !== "playing") return null;
  const preparing = state.status === "preparing";

  return (
    <div className="v2-voice-status" role="status">
      <div className="v2-voice-bar">
        <span className="v2-voice-bar-text">
          {preparing ? `${name}の声を用意しています` : `${name}の声で聞いています`}
        </span>
        {slow && (
          <>
            {" "}
            <span className="v2-voice-bar-slow">少し時間がかかっています</span>
          </>
        )}
        {onStop && (
          <button
            type="button"
            className="v2-voice-bar-stop"
            aria-label={preparing ? "声で聞くのを止める" : "声を止める"}
            onClick={onStop}
          >
            止める
          </button>
        )}
      </div>
    </div>
  );
};
