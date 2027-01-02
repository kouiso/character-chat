// グループの会話（板 GroupTalk）。
import { createFileRoute, getRouteApi, useRouter } from "@tanstack/react-router";

import { GroupLoadError, GroupLoading } from "../../component/group-load-state";
import { GroupTalk } from "../../component/group-talk";
import { getGroupView } from "../../server/groups";
import { getUserSettings } from "../../server/settings";

const routeApi = getRouteApi("/groups/$id");

const GroupTalkPage = () => {
  const { id } = routeApi.useParams();
  const { view, handedness } = routeApi.useLoaderData();
  // 別のグループへ移ったら、会話の状態を持ち越さない
  return <GroupTalk key={id} groupId={id} view={view} handedness={handedness} />;
};

const GroupPending = () => {
  const router = useRouter();
  return (
    <GroupLoading
      talk
      back="/groups"
      onRetry={() => void router.invalidate({ forcePending: true })}
    />
  );
};

const GroupError = () => {
  const router = useRouter();
  return (
    <GroupLoadError back="/groups" onRetry={() => void router.invalidate({ forcePending: true })} />
  );
};

export const Route = createFileRoute("/groups/$id")({
  loader: async ({ params, abortController }) => {
    const [view, settings] = await Promise.all([
      getGroupView({ data: params.id, signal: abortController.signal }),
      // 持つ手は 1対1の会話と同じ読み元。読めない時は右で進める
      getUserSettings().catch(() => null),
    ]);
    return { view, handedness: settings?.handedness ?? ("right" as const) };
  },
  // 一覧へ戻って入り直した時に、古い会話で開かない
  gcTime: 0,
  pendingComponent: GroupPending,
  errorComponent: GroupError,
  component: GroupTalkPage,
});
