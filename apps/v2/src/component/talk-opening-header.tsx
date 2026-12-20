import { TalkIcon } from "./talk-icon";

export type OpeningHeader = {
  scene?: string;
  relation?: string;
  bio?: string;
};

// 板 TalkFirst「はじめての会話」のヘッダ。場面の行と 役割＋#関係 の行。
// ふつうに話しかけた会話は開き口が無いので出さない。
export const openingHeaderOf = (input: {
  openingScene?: string;
  openingRelation?: string;
  characterBio?: string;
}): OpeningHeader | null => {
  if (!input.openingScene && !input.openingRelation && !input.characterBio) return null;
  return {
    scene: input.openingScene,
    relation: input.openingRelation,
    bio: input.characterBio,
  };
};

export const TalkOpeningHeader = ({ header }: { header: OpeningHeader | null }) => {
  if (header === null || (!header.scene && !header.relation)) return null;
  return (
    <div className="v2-talk-opening">
      {header.scene && (
        <div className="v2-talk-opening-scene">
          <TalkIcon name="pin" />
          <span>{header.scene}</span>
        </div>
      )}
      {(header.bio || header.relation) && (
        <div className="v2-talk-opening-role">
          {header.bio && <span>{header.bio}</span>}
          {header.relation && <span># {header.relation}</span>}
        </div>
      )}
    </div>
  );
};
