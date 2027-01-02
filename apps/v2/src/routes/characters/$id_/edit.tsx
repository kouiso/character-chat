// キャラの編集。プロフィールの「…」、マイ、つくる、章の画面と、自分用にコピーした直後に開く。
import { createFileRoute, getRouteApi, useNavigate } from "@tanstack/react-router";
import { z } from "zod";

import { CharacterEditor } from "../../../component/character-editor";
import { PublishToggle } from "../../../component/publish-toggle";
import { readCharacterEditorIdentity } from "../../../server/character-editor-identity";

const routeApi = getRouteApi("/characters/$id_/edit");

const EditCharacterPage = () => {
  const { ownerUserId } = routeApi.useLoaderData();
  const { id } = routeApi.useParams();
  const { copied } = routeApi.useSearch();
  const navigate = useNavigate();
  return (
    <main className="v2-edit-page">
      <CharacterEditor
        key={id}
        characterId={id}
        ownerUserId={ownerUserId}
        copied={copied}
        otherRows={
          <div className="v2-edit-row">
            <PublishToggle characterId={id} />
          </div>
        }
        onSaved={async (characterId) => {
          await navigate({
            to: "/chat/$id",
            params: { id: characterId },
            search: { newChat: crypto.randomUUID() },
          });
        }}
      />
    </main>
  );
};

export const Route = createFileRoute("/characters/$id_/edit")({
  validateSearch: z.object({ copied: z.boolean().optional() }),
  loader: () => readCharacterEditorIdentity(),
  component: EditCharacterPage,
});
