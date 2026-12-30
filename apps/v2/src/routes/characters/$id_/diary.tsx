import { createFileRoute, getRouteApi, notFound } from "@tanstack/react-router";

import {
  ChatLoadingState,
  ChatUnavailableState,
  RouteErrorState,
} from "../../../component/chat-route-state";
import { DiaryScreen } from "../../../component/diary-screen";
import { avatarUrl } from "../../../lib/avatar-url";
import { getCharacter } from "../../../server/characters";

const routeApi = getRouteApi("/characters/$id_/diary");

const DiaryPage = () => {
  const character = routeApi.useLoaderData();
  return (
    <DiaryScreen
      key={character.id}
      characterId={character.id}
      characterName={character.name}
      characterAvatar={avatarUrl(character.id, character.avatar)}
    />
  );
};

export const Route = createFileRoute("/characters/$id_/diary")({
  loader: async ({ params, abortController }) => {
    const character = await getCharacter({ data: params.id, signal: abortController.signal });
    if (!character) throw notFound();
    return character;
  },
  pendingComponent: ChatLoadingState,
  errorComponent: () => <RouteErrorState routeId="/characters/$id_/diary" />,
  notFoundComponent: ChatUnavailableState,
  component: DiaryPage,
});
