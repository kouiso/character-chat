import { Link } from "@tanstack/react-router";

import { TalkIcon } from "./talk-icon";

export type OpeningHeader = {
  scene?: string;
  relation?: string;
  bio?: string;
  continuation?: { conversationId: string; preview: string };
};

// 板 TalkFirst「はじめての会話」のヘッダ。場面の行と 役割＋#関係 の行。
// ふつうに話しかけた会話は開き口が無いので出さない。
// 前に話した子との会話は「ゆうべのつづき」カードが役割行へ置き換わる。
export const openingHeaderOf = (input: {
  openingScene?: string;
  openingRelation?: string;
  characterBio?: string;
  continuation?: { conversationId: string; preview: string };
}): OpeningHeader | null => {
  if (!input.openingScene && !input.openingRelation && !input.characterBio && !input.continuation)
    return null;
  return {
    scene: input.openingScene,
    relation: input.openingRelation,
    bio: input.characterBio,
    continuation: input.continuation,
  };
};

// カードの引用は長いと破綻するので頭を省略する（板は「…起きてる？鍵、開」の形）
const previewOf = (text: string): string => {
  const compact = text.replace(/\s+/g, " ").trim();
  if (compact.length <= 20) return compact;
  return `…${compact.slice(-20)}`;
};

export const TalkOpeningHeader = ({
  header,
  characterName,
}: {
  header: OpeningHeader | null;
  characterName?: string;
}) => {
  if (header === null || (!header.scene && !header.relation && !header.continuation)) return null;
  return (
    <div className="v2-talk-opening">
      {header.scene && (
        <div className="v2-talk-opening-scene">
          <TalkIcon name="pin" />
          <span>{header.scene}</span>
        </div>
      )}
      {header.continuation ? (
        <ContinuationCard continuation={header.continuation} characterName={characterName} />
      ) : (
        <RoleLine bio={header.bio} relation={header.relation} />
      )}
    </div>
  );
};

// 「ゆうべのつづき」カード（板 TalkFirst「前に話した子と、新しく話し始めた時」）。
// 複雑さの上限の切り分けで本体から出している。
const ContinuationCard = ({
  continuation,
  characterName,
}: {
  continuation: { conversationId: string; preview: string };
  characterName?: string;
}) => (
  <Link
    to="/chat/$id"
    params={{ id: continuation.conversationId }}
    aria-label={`${characterName ?? "この子"}と、ゆうべのつづきを話す`}
    className="v2-talk-opening-continuation"
  >
    <TalkIcon name="clock" />
    <span className="v2-talk-opening-continuation-text">
      <span className="v2-talk-opening-continuation-title">ゆうべのつづき</span>
      <span className="v2-talk-opening-continuation-preview">
        「{previewOf(continuation.preview)}」
      </span>
    </span>
  </Link>
);

// 役割と #関係 の行。開き口経由で続きでない会話に出る。
const RoleLine = ({ bio, relation }: { bio?: string; relation?: string }) => {
  if (!bio && !relation) return null;
  return (
    <div className="v2-talk-opening-role">
      {bio && <span>{bio}</span>}
      {relation && <span># {relation}</span>}
    </div>
  );
};
