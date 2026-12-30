// キャラの編集。プロフィールの「…」の「編集」と、自分用にコピーした直後に開く。
import { createFileRoute, getRouteApi, useNavigate } from "@tanstack/react-router";

import { CharacterEditor } from "../../../component/character-editor";
import { PublishToggle } from "../../../component/publish-toggle";
import { ScreenBackHeader } from "../../../component/screen-state";
import { readCharacterEditorIdentity } from "../../../server/character-editor-identity";

import "../../../component/profile-screen.css";

const routeApi = getRouteApi("/characters/$id_/edit");

const EditCharacterPage = () => {
  const { ownerUserId } = routeApi.useLoaderData();
  const { id } = routeApi.useParams();
  const navigate = useNavigate();
  return (
    <main className="v2-profile-page">
      <ScreenBackHeader />
      <div className="v2-profile-sheet v2-profile-sheet--edit">
        <CharacterEditor
          key={id}
          characterId={id}
          ownerUserId={ownerUserId}
          onSaved={async (characterId) => {
            await navigate({
              to: "/chat/$id",
              params: { id: characterId },
              search: { newChat: crypto.randomUUID() },
            });
          }}
        />
        <PublishToggle characterId={id} />
      </div>
    </main>
  );
};

export const Route = createFileRoute("/characters/$id_/edit")({
  loader: () => readCharacterEditorIdentity(),
  component: EditCharacterPage,
});
