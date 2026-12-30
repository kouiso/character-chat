import { createFileRoute, getRouteApi, notFound } from "@tanstack/react-router";

import {
  ChatLoadingState,
  ChatUnavailableState,
  RouteErrorState,
} from "../../../component/chat-route-state";
import { FeedScreen } from "../../../component/feed-screen";
import { getCharacter } from "../../../server/characters";

const routeApi = getRouteApi("/characters/$id_/feed");

const FeedPage = () => {
  const character = routeApi.useLoaderData();
  return (
    <FeedScreen
      key={character.id}
      characterId={character.id}
      characterName={character.name}
      role={character.tags[0]}
    />
  );
};

export const Route = createFileRoute("/characters/$id_/feed")({
  loader: async ({ params, abortController }) => {
    const character = await getCharacter({ data: params.id, signal: abortController.signal });
    if (!character) throw notFound();
    return character;
  },
  pendingComponent: ChatLoadingState,
  errorComponent: () => <RouteErrorState routeId="/characters/$id_/feed" />,
  notFoundComponent: ChatUnavailableState,
  component: FeedPage,
});
