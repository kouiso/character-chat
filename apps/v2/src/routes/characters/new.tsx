import { createFileRoute, getRouteApi, useNavigate } from "@tanstack/react-router";
import { z } from "zod";

import { CharacterEditor } from "../../component/character-editor";
import { CHARACTER_LIMIT } from "../../lib/character-limit";
import { readCharacterEditorIdentity } from "../../server/character-editor-identity";

const routeApi = getRouteApi("/characters/new");

export const newCharacterSearchSchema = z.object({
  name: z.string().optional(),
});

export const initialNameFromSearch = (name: string | undefined): string | undefined => {
  if (name === undefined) return undefined;
  let utf16Length = 0;
  let result = "";
  for (const char of name) {
    if (utf16Length + char.length > CHARACTER_LIMIT.name) break;
    utf16Length += char.length;
    result += char;
  }
  return result;
};

export const NewCharacterPage = () => {
  const { ownerUserId } = routeApi.useLoaderData();
  const { name } = routeApi.useSearch();
  const navigate = useNavigate();
  return (
    <main className="v2-edit-page">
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
