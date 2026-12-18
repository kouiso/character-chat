import { createFileRoute, getRouteApi, Link } from "@tanstack/react-router";

import { CreateCharacterInterview } from "../../component/create-character-interview";
import { ChevronIcon } from "../../component/make-screen";
import { readCharacterEditorIdentity } from "../../server/character-editor-identity";

const routeApi = getRouteApi("/characters/interview");

export const InterviewPage = () => {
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
        <span className="v2-make-head-title">話しながら決める</span>
      </div>
      <CreateCharacterInterview ownerUserId={ownerUserId} />
    </main>
  );
};

export const Route = createFileRoute("/characters/interview")({
  loader: () => readCharacterEditorIdentity(),
  component: InterviewPage,
});
