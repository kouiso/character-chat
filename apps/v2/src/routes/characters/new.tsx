import { createFileRoute, getRouteApi, Link, useNavigate } from "@tanstack/react-router";
import { z } from "zod";

import { CharacterEditor } from "../../component/character-editor";
import { readCharacterEditorIdentity } from "../../server/character-editor-identity";

const routeApi = getRouteApi("/characters/new");

export const newCharacterSearchSchema = z.object({
  name: z.string().optional(),
});

const nameSegmenter = new Intl.Segmenter("und", { granularity: "grapheme" });

export const initialNameFromSearch = (name: string | undefined): string | undefined => {
  if (name === undefined) return undefined;
  return [...nameSegmenter.segment(name)]
    .slice(0, 80)
    .map((part) => part.segment)
    .join("");
};

export const NewCharacterPage = () => {
  const { ownerUserId } = routeApi.useLoaderData();
  const { name } = routeApi.useSearch();
  const navigate = useNavigate();
  return (
    <main className="v2-editor">
      <Link to="/">キャラクター一覧へ</Link>
      <CharacterEditor
        ownerUserId={ownerUserId}
        initialName={initialNameFromSearch(name)}
        onSaved={async (id) => {
          await navigate({
            to: "/chat/$id",
            params: { id },
            search: { newChat: crypto.randomUUID() },
          });
        }}
      />
    </main>
  );
};

export const Route = createFileRoute("/characters/new")({
  validateSearch: newCharacterSearchSchema,
  loader: () => readCharacterEditorIdentity(),
  component: NewCharacterPage,
});
