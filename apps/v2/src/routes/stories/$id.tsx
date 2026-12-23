// ストーリーの編集（RIT-214・板 StoryEdit）。画面は component/story-edit-screen。
import { createFileRoute, getRouteApi, notFound } from "@tanstack/react-router";

import {
  StoryEditError,
  StoryEditLoading,
  StoryEditNotFound,
  StoryEditScreen,
} from "../../component/story-edit-screen";
import { listCharacters } from "../../server/characters";
import { getStory } from "../../server/stories";

const routeApi = getRouteApi("/stories/$id");

const StoryEditorPage = () => {
  const { story, character } = routeApi.useLoaderData();
  return <StoryEditScreen key={story.id} story={story} character={character} />;
};

export const Route = createFileRoute("/stories/$id")({
  loader: async ({ params, abortController }) => {
    const signal = abortController.signal;
    const [story, characters] = await Promise.all([
      getStory({ data: params.id }),
      listCharacters({ signal }),
    ]);
    if (!story) throw notFound();
    return { story, character: characters.find((item) => item.id === story.characterId) };
  },
  // 章の画面から戻った時に、古い章の並びで開かない
  gcTime: 0,
  pendingComponent: StoryEditLoading,
  errorComponent: StoryEditError,
  notFoundComponent: StoryEditNotFound,
  component: StoryEditorPage,
});
