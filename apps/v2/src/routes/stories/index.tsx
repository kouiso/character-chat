// ストーリー一覧＋新規作成（RIT-214・板 Stories）。画面は component/story-list-screen。
import { createFileRoute, getRouteApi } from "@tanstack/react-router";

import {
  StoryListError,
  StoryListLoading,
  StoryListScreen,
} from "../../component/story-list-screen";
import { listCharacters } from "../../server/characters";
import { listStories } from "../../server/stories";

const routeApi = getRouteApi("/stories/");

const StoriesPage = () => {
  const { characters, stories } = routeApi.useLoaderData();
  return <StoryListScreen characters={characters} stories={stories} />;
};

export const Route = createFileRoute("/stories/")({
  loader: async ({ abortController }) => {
    const signal = abortController.signal;
    const [characters, stories] = await Promise.all([listCharacters({ signal }), listStories()]);
    return { characters, stories };
  },
  // 削除や編集のあとに古い一覧を一瞬も出さない
  gcTime: 0,
  pendingComponent: StoryListLoading,
  errorComponent: StoryListError,
  component: StoriesPage,
});
