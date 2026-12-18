import { createFileRoute, getRouteApi, Link } from "@tanstack/react-router";

import { CreateCharacterStory } from "../../component/create-character-story";
import { ChevronIcon } from "../../component/make-screen";
import { readCharacterEditorIdentity } from "../../server/character-editor-identity";

const routeApi = getRouteApi("/characters/story");

export const StoryPage = () => {
  const { ownerUserId } = routeApi.useLoaderData();
  return (
    <main className="v2-make">
      <div className="v2-make-head">
        <Link
          to="/characters/create"
          className="v2-make-icon-button"
          aria-label="キャラをつくるへ戻る"
        >
          <ChevronIcon />
        </Link>
        <span className="v2-make-head-title">物語からつくる</span>
      </div>
      <CreateCharacterStory ownerUserId={ownerUserId} />
    </main>
  );
};

export const Route = createFileRoute("/characters/story")({
  loader: () => readCharacterEditorIdentity(),
  component: StoryPage,
});
