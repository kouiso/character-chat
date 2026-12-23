// RIT-30 ギャップ（Saylo のクリップフィード）: 作ったショート動画を新しい順に流す（板 Clips）。
import { createFileRoute, getRouteApi, useRouter } from "@tanstack/react-router";

import { ClipListScreen } from "../component/clip-list-screen";
import { ClipListLoading, ClipLoadError } from "../component/clip-load-state";
import { listCharacters } from "../server/characters";
import { listClips } from "../server/clips";

const routeApi = getRouteApi("/clips");

const ClipsPage = () => {
  const router = useRouter();
  const { clips, characters } = routeApi.useLoaderData();
  return (
    <ClipListScreen clips={clips} characters={characters} onReload={() => router.invalidate()} />
  );
};

const ClipsPending = () => {
  const router = useRouter();
  return <ClipListLoading onRetry={() => void router.invalidate({ forcePending: true })} />;
};

const ClipsError = () => {
  const router = useRouter();
  return (
    <ClipLoadError
      title="クリップ"
      message="クリップを読み込めませんでした。"
      onRetry={() => void router.invalidate({ forcePending: true })}
    />
  );
};

export const Route = createFileRoute("/clips")({
  loader: async ({ abortController }) => {
    const [clips, characters] = await Promise.all([
      listClips(),
      listCharacters({ signal: abortController.signal }),
    ]);
    return { clips, characters };
  },
  pendingComponent: ClipsPending,
  errorComponent: ClipsError,
  component: ClipsPage,
});
