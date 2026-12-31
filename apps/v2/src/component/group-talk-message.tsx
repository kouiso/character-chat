// グループの会話の発言の並び。誰の発言かを名前で分ける。
import { GoneFace } from "./gone-face";
import { messageLayers } from "../lib/message-layers";
import { splitVoiceSegments } from "../lib/voice-segments";

import { TalkIcon } from "./talk-icon";

export const GroupMessageBody = ({
  content,
  showInner,
}: {
  content: string;
  showInner: boolean;
}) => (
  <>
    {messageLayers(content, false)
      .filter((layer) => showInner || layer.kind !== "inner")
      .map((layer, index) => (
        <div key={index} className={`v2-group-talk-layer ${layer.kind}`}>
          {layer.kind === "inner" && <div className="v2-group-talk-caption">心の声</div>}
          {layer.text.trim()}
        </div>
      ))}
  </>
);

export const OwnMessage = ({ content, onAction }: { content: string; onAction?: () => void }) => (
  <div className="v2-group-talk-own">
    {onAction && (
      <button
        type="button"
        className="v2-turn-message-action"
        aria-label="自分の発言の操作（書き直す・ここから戻る）"
        onClick={onAction}
      >
        <TalkIcon name="more" />
      </button>
    )}
    <div className="v2-group-talk-own-bubble">{content}</div>
  </div>
);

export const MemberMessage = ({
  name,
  content,
  showInner,
  gone,
  onListen,
  children,
}: {
  name: string;
  // 削除した子は、名前の前に人の図像を置く
  gone: boolean;
  content: string;
  showInner: boolean;
  // 台詞が無い・参加していない子の発言は鳴らせない
  onListen?: () => void;
  children?: React.ReactNode;
}) => (
  <div className="v2-group-talk-reply">
    <div className="v2-group-talk-name">
      {gone && <GoneFace className="v2-group-talk-face" />}
      {name}
    </div>
    <GroupMessageBody content={content} showInner={showInner} />
    {onListen && splitVoiceSegments(content).length > 0 && (
      <button
        type="button"
        className="v2-group-talk-icon"
        aria-label="この返事を声で聞く"
        onClick={onListen}
      >
        <TalkIcon name="speaker" />
      </button>
    )}
    {children}
  </div>
);
