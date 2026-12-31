import { createFileRoute, getRouteApi, useRouter } from "@tanstack/react-router";

import {
  lastTalkedMap,
  MyErrorState,
  MyLoadingState,
  MyScreen,
  type MyCharacter,
} from "../component/my-screen";
import { listCharacters, listSavedConversations } from "../server/characters";
import { getNotifyEnabled } from "../server/notifications";

const routeApi = getRouteApi("/my");

const MyPage = () => {
  const { characters, conversations, notifyEnabled } = routeApi.useLoaderData();
  const lastTalked = lastTalkedMap(conversations);
  const rows: MyCharacter[] = characters.map((character) => ({
    ...character,
    lastTalkedAt: lastTalked.get(character.id) ?? null,
  }));
  return <MyScreen characters={rows} notifyEnabled={notifyEnabled} />;
};

const MyPending = () => <MyLoadingState />;

const MyError = () => {
  const router = useRouter();
  return (
    <MyErrorState
      onRetry={() => {
        void router.invalidate({ filter: (match) => match.routeId === "/my", forcePending: true });
      }}
    />
  );
};

export const Route = createFileRoute("/my")({
  pendingComponent: MyPending,
  errorComponent: MyError,
  loader: async ({ abortController }) => {
    const [characters, conversations, notifyEnabled] = await Promise.all([
      listCharacters({ signal: abortController.signal }),
      listSavedConversations({ signal: abortController.signal }),
      // 通知の値が読めなくても、つくった子の一覧は出す
      getNotifyEnabled({ signal: abortController.signal }).catch(() => undefined),
    ]);
    return { characters, conversations, notifyEnabled };
  },
  component: MyPage,
});
