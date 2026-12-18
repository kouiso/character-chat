import { useEffect, useState } from "react";

import { createFileRoute, getRouteApi, Link } from "@tanstack/react-router";

import { CreateCharacterEntry } from "../../component/create-character-entry";
import { ChevronIcon, PencilIcon } from "../../component/make-screen";
import { characterDraftKey, readCharacterDraft } from "../../lib/character-draft";
import { readCharacterEditorIdentity } from "../../server/character-editor-identity";

const routeApi = getRouteApi("/characters/create");

// 板 CreateCharacter。頭に戻ると題、つくりかけがあれば「つづきから」の行を出す。
export const CreateCharacterPage = () => {
  const { ownerUserId } = routeApi.useLoaderData();
  const [hasDraft, setHasDraft] = useState(false);
  useEffect(() => {
    setHasDraft(readCharacterDraft(characterDraftKey(ownerUserId)) !== null);
  }, [ownerUserId]);
  return (
    <main className="v2-make">
      <div className="v2-make-head">
        <Link to="/create" className="v2-make-icon-button" aria-label="つくるへ戻る">
          <ChevronIcon />
        </Link>
        <span className="v2-make-head-title">キャラをつくる</span>
      </div>
      {hasDraft && (
        <Link
          to="/characters/new"
          aria-label="つくりかけをつづきからつくる"
          className="v2-make-press-row"
        >
          <span className="v2-make-press-row-icon">
            <PencilIcon />
          </span>
          <span className="v2-make-row-text">
            <span className="v2-make-row-name">つくりかけ</span>
            <span className="v2-make-row-note">こだわって・始まり方</span>
          </span>
          <span className="v2-make-press-row-go">つづきから</span>
          <ChevronIcon />
        </Link>
      )}
      <CreateCharacterEntry ownerUserId={ownerUserId} />
    </main>
  );
};

export const Route = createFileRoute("/characters/create")({
  loader: () => readCharacterEditorIdentity(),
  component: CreateCharacterPage,
});
