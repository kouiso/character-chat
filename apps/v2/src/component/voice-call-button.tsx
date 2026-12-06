// 音声通話モードの切替・状態表示（RIT-213）。非対応端末ではボタンを出さない。
import { useVoiceCallSupported, type VoiceCallState } from "../hook/use-voice-call";
import { TalkIcon } from "./talk-icon";

const STATE_LABELS: Record<VoiceCallState, string> = {
  idle: "電話する",
  listening: "聞いています",
  thinking: "返事を待っています",
  speaking: "声で聞いています",
};

export const VoiceCallButton = ({
  state,
  onStart,
  onStop,
}: {
  state: VoiceCallState;
  onStart: () => void;
  onStop: () => void;
}) => {
  const supported = useVoiceCallSupported();
  if (!supported) return null;
  const inCall = state !== "idle";
  return (
    <span className="v2-voice-call">
      <button
        type="button"
        className="v2-voice-call-toggle"
        aria-label={inCall ? "通話を終える" : STATE_LABELS[state]}
        title={STATE_LABELS[state]}
        aria-pressed={inCall}
        onClick={() => (inCall ? onStop() : onStart())}
      >
        <TalkIcon name="phone" />
      </button>
    </span>
  );
};
