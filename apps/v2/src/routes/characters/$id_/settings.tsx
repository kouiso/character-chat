// 「〈名前〉との設定」（#319・板 TalkSettings）。会話のメニューから入る。
// 名前だけを先に読み、設定は画面の中で読む（読み込み中・失敗を板どおり出すため）。
import { createFileRoute, getRouteApi, notFound } from "@tanstack/react-router";

import {
  ChatLoadingState,
  ChatUnavailableState,
  RouteErrorState,
} from "../../../component/chat-route-state";
import { TalkSettingsScreen } from "../../../component/talk-settings-screen";
import { getCharacter } from "../../../server/characters";

const routeApi = getRouteApi("/characters/$id_/settings");

const TalkSettingsPage = () => {
  const { character } = routeApi.useLoaderData();
  return (
    <TalkSettingsScreen
      key={character.id}
      characterId={character.id}
      characterName={character.name}
    />
  );
};

export const Route = createFileRoute("/characters/$id_/settings")({
  loader: async ({ params, abortController }) => {
    const character = await getCharacter({ data: params.id, signal: abortController.signal });
    if (!character) throw notFound();
    return { character };
  },
  pendingComponent: ChatLoadingState,
  errorComponent: () => <RouteErrorState routeId="/characters/$id_/settings" />,
  notFoundComponent: ChatUnavailableState,
  component: TalkSettingsPage,
});
