// クリップの 2 画面の読み込み中・長引いた・読めない・オフライン。
import { ErrorCard, RetryIcon, SubHeader } from "./make-screen";
import { useSlowFlag } from "./screen-state";
import { useChatOnline } from "../lib/chat-online";

import "./clip-screen.css";

const OFFLINE_NOTE = "つながったら、もう一度読み込めます。";

export const ClipLoadError = ({
  title,
  message,
  onRetry,
}: {
  title: string;
  message: string;
  onRetry: () => void;
}) => {
  const online = useChatOnline();
  return (
    <main className="v2-make">
      <SubHeader title={title} back="/create" />
      <div className="v2-clip-body">
        <ErrorCard
          message={online ? message : "オフラインです。"}
          note={online ? undefined : OFFLINE_NOTE}
          onRetry={onRetry}
        />
      </div>
    </main>
  );
};

const Pending = ({
  title,
  onRetry,
  children,
}: {
  title: string;
  onRetry: () => void;
  children: React.ReactNode;
}) => {
  const online = useChatOnline();
  const slow = useSlowFlag();
  if (!online) return <ClipLoadError title={title} message="" onRetry={onRetry} />;
  return (
    <main className="v2-make">
      <SubHeader title={title} back="/create" />
      <div className="v2-clip-body list">
        <div role="status" aria-label="読み込んでいます" className="v2-clip-skeleton">
          {children}
        </div>
        {slow && (
          <div role="status" className="v2-make-error">
            <span>時間がかかっています。</span>
            <button type="button" className="v2-make-surface-button small" onClick={onRetry}>
              <RetryIcon />
              <span>もう一度</span>
            </button>
          </div>
        )}
      </div>
    </main>
  );
};

export const ClipListLoading = ({ onRetry }: { onRetry: () => void }) => (
  <Pending title="クリップ" onRetry={onRetry}>
    <span className="v2-clip-skeleton-stage" />
    <span className="v2-clip-skeleton-row">
      <span className="v2-clip-skeleton-face" />
      <span className="v2-clip-skeleton-lines">
        <span className="v2-clip-skeleton-line name" />
        <span className="v2-clip-skeleton-line" />
      </span>
    </span>
  </Pending>
);

export const ClipCreateLoading = ({ onRetry }: { onRetry: () => void }) => (
  <Pending title="クリップをつくる" onRetry={onRetry}>
    <span className="v2-clip-skeleton-lines">
      <span className="v2-clip-skeleton-line lead" />
      <span className="v2-clip-skeleton-line short" />
    </span>
    <span className="v2-clip-skeleton-faces">
      {[0, 1, 2, 3, 4].map((key) => (
        <span key={key} className="v2-clip-skeleton-face" />
      ))}
    </span>
    <span className="v2-make-tiles">
      {[0, 1, 2].map((key) => (
        <span key={key} className="v2-clip-image skeleton" />
      ))}
    </span>
  </Pending>
);
