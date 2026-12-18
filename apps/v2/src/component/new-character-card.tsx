import { Link, useNavigate } from "@tanstack/react-router";

import { CharacterQuickDraft } from "./character-quick-draft";
import { ArrowIcon } from "./make-screen";

export const NewCharacterCard = ({
  ownerUserId,
  hasDraft,
}: {
  ownerUserId: string | null;
  hasDraft: boolean;
}) => {
  const navigate = useNavigate();
  return (
    <div className="v2-make-card">
      <div className="v2-make-card-title">新しい子をつくる</div>
      <div className="v2-make-card-text">ひとことで、あとはおまかせ。</div>
      <div className="v2-make-gap-16" aria-hidden="true" />
      {ownerUserId !== null && (
        <CharacterQuickDraft
          ownerUserId={ownerUserId}
          hasDraft={hasDraft}
          onGenerated={() => navigate({ to: "/characters/new" })}
        />
      )}
      <div className="v2-make-gap-12" aria-hidden="true" />
      <Link to="/characters/wizard" className="v2-make-surface-button">
        <span>こだわってつくる</span>
        <ArrowIcon />
      </Link>
    </div>
  );
};
