// 板 Groups の読み込み中・長引いた・読めない・オフライン。
import { useChatOnline } from "../lib/chat-online";

import { ErrorCard, RetryIcon, SubHeader } from "./make-screen";
import { useSlowFlag } from "./screen-state";

import "./clip-screen.css";
import "./group-screen.css";
import "./group-talk.css";

type Back = "/create" | "/groups";

export const GroupLoadError = ({
  onRetry,
  back = "/create",
}: {
  onRetry: () => void;
  back?: Back;
}) => {
  const online = useChatOnline();
  return (
    <main className="v2-make">
      <SubHeader title="グループ" back={back} />
      <div className="v2-clip-body">
        <ErrorCard
          message={online ? "グループを読み込めませんでした。" : "オフラインです。"}
          note={online ? undefined : "つながったら、もう一度読み込めます。"}
          onRetry={onRetry}
        />
      </div>
    </main>
  );
};

const ListSkeleton = () => (
  <div role="status" aria-label="読み込んでいます" className="v2-clip-skeleton">
    {[0, 1, 2].map((key) => (
      <span key={key} className="v2-clip-skeleton-row">
        <span className="v2-group-skeleton-faces" />
        <span className="v2-clip-skeleton-lines">
          <span className="v2-clip-skeleton-line name" />
          <span className="v2-clip-skeleton-line" />
        </span>
      </span>
    ))}
  </div>
);

// 板 GroupTalk「読み込みが長引いた時」の骨組み
const TalkSkeleton = () => (
  <div role="status" aria-label="読み込んでいます" className="v2-group-talk-skeleton">
    <div className="v2-group-talk-skeleton-pictures">
      <span />
      <span />
    </div>
    <div className="v2-group-talk-skeleton-name">
      <span />
      <span />
    </div>
    <span className="v2-group-talk-skeleton-line" />
    <span className="v2-group-talk-skeleton-line own" />
  </div>
);

export const GroupLoading = ({
  onRetry,
  back = "/create",
  talk = false,
}: {
  onRetry: () => void;
  back?: Back;
  // 会話の画面の骨組み。指定が無ければ一覧の形
  talk?: boolean;
}) => {
  const online = useChatOnline();
  const slow = useSlowFlag();
  if (!online) return <GroupLoadError onRetry={onRetry} back={back} />;
  return (
    <main className="v2-make">
      <SubHeader title="グループ" back={back} />
      <div className="v2-clip-body">
        {talk ? <TalkSkeleton /> : <ListSkeleton />}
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
