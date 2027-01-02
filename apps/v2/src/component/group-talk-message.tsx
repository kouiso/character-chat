// グループの会話の発言の並び。誰の発言かを名前で分ける。
import { GoneFace } from "./gone-face";
import { messageLayers } from "../lib/message-layers";
import { splitVoiceSegments } from "../lib/voice-segments";

import { Face } from "./make-screen";
import { TalkIcon } from "./talk-icon";

import type { GroupViewMember } from "../server/api-group";

export const GroupMessageBody = ({
  content,
  showInner,
  action,
}: {
  content: string;
  showInner: boolean;
  // 最後の台詞の吹き出しの横に置く
  action?: React.ReactNode;
}) => {
  const layers = messageLayers(content, false).filter(
    (layer) => showInner || layer.kind !== "inner",
  );
  const spoken = layers.findLastIndex((layer) => layer.kind === "dialogue");
  const body = layers.map((layer, index) => {
    const bubble = (
      <div key={index} className={`v2-group-talk-layer ${layer.kind}`}>
        {layer.kind === "inner" && (
          <div className="v2-group-talk-inner-caption">
            <TalkIcon name="heart" />
            <span>心の声</span>
          </div>
        )}
        {layer.text.trim()}
      </div>
    );
    return action && index === spoken ? (
      <div key={index} className="v2-group-talk-spoken">
        {bubble}
        <span className="v2-group-talk-spoken-action">{action}</span>
      </div>
    ) : (
      bubble
    );
  });
  return (
    <>
      {body}
      {spoken < 0 && action}
    </>
  );
};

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
  member,
  content,
  showInner,
  gone,
  onListen,
  children,
}: {
  name: string;
  // 居る子は、名前の前に顔を置く
  member?: GroupViewMember;
  // 削除した子は、名前の前に人の図像を置く
  gone: boolean;
  content: string;
  showInner: boolean;
  // 台詞が無い・参加していない子の発言は鳴らせない
  onListen?: () => void;
  children?: React.ReactNode;
}) => (
  <div className="v2-group-talk-reply">
    <div className={gone ? "v2-group-talk-name gone" : "v2-group-talk-name"}>
      {gone && <GoneFace className="v2-group-talk-face" />}
      {member && <Face id={member.characterId} name={name} avatar={member.avatar} />}
      {name}
    </div>
    <GroupMessageBody
      content={content}
      showInner={showInner}
      action={
        onListen &&
        splitVoiceSegments(content).length > 0 && (
          <button
            type="button"
            className="v2-group-talk-icon"
            aria-label="この返事を声で聞く"
            onClick={onListen}
          >
            <TalkIcon name="speaker" />
          </button>
        )
      }
    />
    {children}
  </div>
);
