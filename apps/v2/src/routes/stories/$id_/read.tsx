// ストーリー・リーダー（RIT-215、板 Reader）。編集画面の子にすると親に差し込み口が無く
// 編集画面が出るので、$id_ で別の画面にする。
import { createFileRoute, getRouteApi, notFound, useRouter } from "@tanstack/react-router";

import {
  ReaderError,
  ReaderLoading,
  ReaderNotFound,
  ReaderScreen,
} from "../../../component/reader-screen";
import { getStory } from "../../../server/stories";

const routeApi = getRouteApi("/stories/$id_/read");

const StoryReaderPage = () => {
  const story = routeApi.useLoaderData();
  return <ReaderScreen key={story.id} story={story} />;
};

const StoryReaderError = () => {
  const router = useRouter();
  return (
    <ReaderError
      onRetry={() => {
        void router.invalidate({
          filter: (match) => match.routeId === "/stories/$id_/read",
          forcePending: true,
        });
      }}
    />
  );
};

export const Route = createFileRoute("/stories/$id_/read")({
  loader: async ({ params }) => {
    const story = await getStory({ data: params.id });
    if (!story) throw notFound();
    return story;
  },
  pendingComponent: ReaderLoading,
  errorComponent: StoryReaderError,
  notFoundComponent: ReaderNotFound,
  component: StoryReaderPage,
});
