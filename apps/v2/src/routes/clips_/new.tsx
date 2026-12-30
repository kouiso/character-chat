// RIT-30 ギャップ（Saylo の創作センター）: 生成画像からショート動画を作る（板 ClipCreate）。
import { createFileRoute, getRouteApi, useRouter } from "@tanstack/react-router";

import { ClipCreateScreen } from "../../component/clip-create-screen";
import { ClipCreateLoading, ClipLoadError } from "../../component/clip-load-state";
import { listCharacters } from "../../server/characters";

const routeApi = getRouteApi("/clips_/new");

const ClipCreatePage = () => {
  const { characters } = routeApi.useLoaderData();
  return <ClipCreateScreen characters={characters} />;
};

const ClipCreatePending = () => {
  const router = useRouter();
  return <ClipCreateLoading onRetry={() => void router.invalidate({ forcePending: true })} />;
};

const ClipCreateError = () => {
  const router = useRouter();
  return (
    <ClipLoadError
      title="クリップをつくる"
      message="画像を読み込めませんでした。"
      onRetry={() => void router.invalidate({ forcePending: true })}
    />
  );
};

export const Route = createFileRoute("/clips_/new")({
  loader: async ({ abortController }) => ({
    characters: await listCharacters({ signal: abortController.signal }),
  }),
  pendingComponent: ClipCreatePending,
  errorComponent: ClipCreateError,
  component: ClipCreatePage,
});
