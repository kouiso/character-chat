import { Link } from "@tanstack/react-router";

import { ArrowIcon } from "./make-screen";

// 板 Create「新しい子をつくる」のカード。押すと板 CreateCharacter（/characters/create）へ進む。
export const NewCharacterCard = () => (
  <div className="v2-make-card">
    <div className="v2-make-card-title">新しい子をつくる</div>
    <div className="v2-make-card-text">ひとことで、あとはおまかせ。</div>
    <div className="v2-make-gap-16" aria-hidden="true" />
    <Link to="/characters/create" className="v2-make-primary" aria-label="キャラをつくる画面へ進む">
      <span>つくる</span>
      <ArrowIcon />
    </Link>
  </div>
);
