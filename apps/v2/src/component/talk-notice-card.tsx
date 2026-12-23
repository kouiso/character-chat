// 会話の中に置く知らせの札（板 TalkFirst 5・7・8・9）。何が起きたかと次の一手を 1 つ。
import { AlertIcon, RetrySurfaceButton } from "./screen-state";
import "./talk-load-state.css";

export const TalkNoticeCard = ({
  kind,
  title,
  note,
  onRetry,
}: {
  // status は長引き（印なし）、alert は失敗
  kind: "status" | "alert";
  title: string;
  note?: string;
  onRetry: () => void;
}) => (
  <div role={kind} className="v2-talk-notice">
    <div className="v2-talk-notice-body">
      {kind === "alert" && (
        <span className="v2-talk-notice-icon">
          <AlertIcon />
        </span>
      )}
      <span className="v2-talk-notice-text">
        <span>{title}</span>
        {note && <span className="v2-talk-notice-note">{note}</span>}
      </span>
    </div>
    <div>
      <RetrySurfaceButton onRetry={onRetry} />
    </div>
  </div>
);
