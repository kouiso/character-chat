// パーティモード: グループ一覧＋作成（RIT-216・板 Groups）。2人以上のキャラ選択が要る。
import { useState } from "react";

import { createFileRoute, getRouteApi, useNavigate, useRouter } from "@tanstack/react-router";

import { GroupCreateScreen } from "../../component/group-create-screen";
import { GroupListScreen } from "../../component/group-list-screen";
import { GroupLoadError, GroupLoading } from "../../component/group-load-state";
import { listCharacters } from "../../server/characters";
import { listSavedGroups } from "../../server/groups";

const routeApi = getRouteApi("/groups/");

const GroupsPage = () => {
  const { characters, groups } = routeApi.useLoaderData();
  const [making, setMaking] = useState(false);
  const router = useRouter();
  const navigate = useNavigate();

  if (making) {
    return (
      <GroupCreateScreen
        characters={characters}
        onBack={() => setMaking(false)}
        onCreated={(id) => void navigate({ to: "/groups/$id", params: { id } })}
      />
    );
  }
  return (
    <GroupListScreen
      groups={groups}
      characters={characters}
      onCreate={() => setMaking(true)}
      onDeleted={() => void router.invalidate()}
    />
  );
};

const GroupsPending = () => {
  const router = useRouter();
  return <GroupLoading onRetry={() => void router.invalidate({ forcePending: true })} />;
};

const GroupsError = () => {
  const router = useRouter();
  return <GroupLoadError onRetry={() => void router.invalidate({ forcePending: true })} />;
};

export const Route = createFileRoute("/groups/")({
  loader: async ({ abortController }) => {
    const signal = abortController.signal;
    const [characters, groups] = await Promise.all([
      listCharacters({ signal }),
      listSavedGroups({ signal }),
    ]);
    return { characters, groups };
  },
  pendingComponent: GroupsPending,
  errorComponent: GroupsError,
  component: GroupsPage,
});
