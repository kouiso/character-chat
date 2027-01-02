// 会話の中身を読み込んでいる間と、読み込めなかった時（板 TalkFirst 6〜9）。
// 頭と絵は呼ぶ側に残し、ここは発言の並びの場所だけを差し替える。
import { Skel, useSlowFlag } from "./screen-state";
import { TalkNoticeCard } from "./talk-notice-card";
import "./talk-load-state.css";

export type TalkLoadPhase = "idle" | "loading" | "failed" | "offline" | "missing";

// 返事の候補が来る場所の形（板 TalkFirst 3・6）。
export const TalkChipSkeleton = () => (
  <div
    className="v2-talk-chip-skeleton v2-skel-anim"
    role="status"
    aria-label="返事の候補を用意しています"
  >
    <Skel width={104} height={44} hi pill />
    <Skel width={120} height={44} hi pill />
    <Skel width={88} height={44} hi pill />
    <Skel width={104} height={44} hi pill />
  </div>
);

const LoadingShape = ({ onRetry }: { onRetry: () => void }) => {
  const slow = useSlowFlag();
  return (
    <>
      <div
        className="v2-talk-load-skeleton v2-skel-anim"
        role="status"
        aria-label="読み込んでいます"
      >
        <span className="v2-talk-load-scene" />
        <span className="v2-talk-load-own" />
        <span className="v2-talk-load-line" />
        {!slow && <span className="v2-talk-load-other" />}
      </div>
      {slow && <TalkNoticeCard kind="status" title="時間がかかっています。" onRetry={onRetry} />}
    </>
  );
};

export const TalkLoadState = ({
  phase,
  onRetry,
}: {
  phase: TalkLoadPhase;
  onRetry: () => void;
}) => {
  if (phase === "idle") return null;
  if (phase === "loading") return <LoadingShape onRetry={onRetry} />;
  if (phase === "missing") {
    return <TalkNoticeCard kind="alert" title="この会話が見つかりませんでした。" homeLink />;
  }
  if (phase === "offline") {
    return (
      <TalkNoticeCard
        kind="alert"
        title="オフラインです。"
        note="つながったら、もう一度読み込めます。"
        onRetry={onRetry}
      />
    );
  }
  return <TalkNoticeCard kind="alert" title="会話を読み込めませんでした。" onRetry={onRetry} />;
};
