// 章の編集（板 ChapterEdit）。編集画面の子にすると親に差し込み口が無いので、$id_ で別の画面にする。
// 画面は component/chapter-edit-screen。
import { createFileRoute, getRouteApi, notFound } from "@tanstack/react-router";

import {
  ChapterEditScreen,
  ChapterError,
  ChapterLoading,
  ChapterNotFound,
} from "../../../../component/chapter-edit-screen";
import { getStory } from "../../../../server/stories";

const routeApi = getRouteApi("/stories/$id_/chapters/$cid");

const ChapterPage = () => {
  const { story, chapter, number } = routeApi.useLoaderData();
  return <ChapterEditScreen key={chapter.id} story={story} chapter={chapter} number={number} />;
};

export const Route = createFileRoute("/stories/$id_/chapters/$cid")({
  loader: async ({ params }) => {
    const story = await getStory({ data: params.id });
    const index = story?.chapters.findIndex((item) => item.id === params.cid) ?? -1;
    if (!story || index === -1) throw notFound();
    return { story, chapter: story.chapters[index], number: index + 1 };
  },
  // 戻って開き直した時に、古い本文を欄へ入れない
  gcTime: 0,
  pendingComponent: ChapterLoading,
  errorComponent: ChapterError,
  notFoundComponent: ChapterNotFound,
  component: ChapterPage,
});
