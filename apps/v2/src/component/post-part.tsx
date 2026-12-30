// つぶやきと日記の画面で共通の部品。
import { useRouter } from "@tanstack/react-router";

import { AlertIcon, BackIcon, RefreshIcon } from "./screen-state";

import "./post-screen.css";

// 通知から直接開いた時は戻る先が無いので、その子のプロフィールへ出る
export const PostBackButton = ({ characterId }: { characterId: string }) => {
  const router = useRouter();
  return (
    <button
      type="button"
      className="v2-post-icon-button"
      aria-label="戻る"
      onClick={() => {
        if (router.history.canGoBack()) router.history.back();
        else void router.navigate({ to: "/characters/$id", params: { id: characterId } });
      }}
    >
      <BackIcon />
    </button>
  );
};

export const PostRetryButton = ({ onRetry }: { onRetry: () => void }) => (
  <button type="button" className="v2-post-retry" onClick={onRetry}>
    <RefreshIcon />
    <span>もう一度</span>
  </button>
);

export const PostFailure = ({ text, onRetry }: { text: string; onRetry: () => void }) => (
  <div className="v2-post-failure" role="alert">
    <div className="v2-post-failure-line">
      <AlertIcon />
      <span>{text}</span>
    </div>
    <PostRetryButton onRetry={onRetry} />
  </div>
);

export const PostSkeleton = () => (
  <div className="v2-post-skeleton" role="status" aria-label="読み込んでいます">
    {["short", "long", "middle", "short", "long", "middle"].map((width, index) => (
      <span key={index} aria-hidden="true" className={`v2-post-skeleton--${width}`} />
    ))}
  </div>
);

export const NewMark = ({ time }: { time?: string }) => (
  <div className="v2-post-new">
    <span className="v2-post-dot" aria-hidden="true" />
    <b>新着</b>
    {time && <span className="v2-post-time">{time}</span>}
  </div>
);

type MoreProps = {
  label: string;
  state: "idle" | "loading" | "error";
  onMore: () => void;
};

export const PostMore = ({ label, state, onMore }: MoreProps) => {
  if (state === "loading") return <PostSkeleton />;
  if (state === "error") {
    return <PostFailure text="つづきを読み込めませんでした。" onRetry={onMore} />;
  }
  return (
    <div className="v2-post-more">
      <button type="button" onClick={onMore}>
        {label}
      </button>
    </div>
  );
};
