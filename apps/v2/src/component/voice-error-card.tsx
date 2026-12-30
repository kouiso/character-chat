// 返事の下に出す失敗の札。声で聞けなかった時の札は、鳴らせなかった返事の下に出す。
// 閉じる（×）は板に無い。札は「もう一度」・新しい送信・別の返事を聞く・会話を離れる時に消える。
import { useSafeModeFailure } from "../hook/use-safe-mode";
import { TalkIcon } from "./talk-icon";

import "./voice-status-bar.css";

const ErrorMark = () => (
  <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <circle cx="10" cy="10" r="8.25" stroke="currentColor" strokeWidth="1.5" />
    <path d="M10 5.75v5.5" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
    <circle cx="10" cy="14.25" r="1.1" fill="currentColor" />
  </svg>
);

const ErrorCard = ({ text, onRetry }: { text: string; onRetry: () => void }) => (
  <div className="v2-voice-error" role="alert">
    <div className="v2-voice-error-line">
      <span className="v2-voice-error-mark">
        <ErrorMark />
      </span>
      <p className="v2-voice-error-text">{text}</p>
    </div>
    <button type="button" className="v2-voice-error-retry" onClick={onRetry}>
      <TalkIcon name="retry" />
      もう一度
    </button>
  </div>
);

export const VoiceErrorCard = ({
  afterStart,
  onRetry,
}: {
  // 1 節以上鳴った後の失敗なら「途中で止まりました」。
  afterStart: boolean;
  onRetry: () => void;
}) => (
  <ErrorCard
    text={afterStart ? "声が途中で止まりました。" : "声を出せませんでした。"}
    onRetry={onRetry}
  />
);

// 心の声を出してよいかの設定を読めなかった時の札（板 TalkError「心の声を出せなかった時」）。
// 心の声の在る返事の下にだけ置く。
export const InnerVoiceErrorCard = () => {
  const { failed, retry } = useSafeModeFailure();
  return failed ? <ErrorCard text="心の声を出せませんでした。" onRetry={retry} /> : null;
};
