// 章の編集。編集画面の子にすると親に差し込み口が無いので、$id_ で別の画面にする。
import { createFileRoute, getRouteApi, Link, notFound, useRouter } from "@tanstack/react-router";

import { StoryChapterEditor } from "../../../../component/story-chapter-editor";
import { getStory } from "../../../../server/stories";

const routeApi = getRouteApi("/stories/$id_/chapters/$cid");

const ChapterPage = () => {
  const { story, chapter, number } = routeApi.useLoaderData();
  const router = useRouter();
  return (
    <div className="v2-list v2-story-editor">
      <Link to="/stories/$id" params={{ id: story.id }}>
        戻る
      </Link>
      <StoryChapterEditor
        key={chapter.id}
        storyId={story.id}
        chapter={chapter}
        number={number}
        locked={story.characterName === null}
        onSaved={() => router.invalidate()}
        onDeleted={() => void router.navigate({ to: "/stories/$id", params: { id: story.id } })}
      />
    </div>
  );
};

export const Route = createFileRoute("/stories/$id_/chapters/$cid")({
  loader: async ({ params }) => {
    const story = await getStory({ data: params.id });
    const index = story?.chapters.findIndex((item) => item.id === params.cid) ?? -1;
    if (!story || index === -1) throw notFound();
    return { story, chapter: story.chapters[index], number: index + 1 };
  },
  component: ChapterPage,
});
