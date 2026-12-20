// 「〈名前〉 の声」（RIT-210・板 Voice）。キャラの編集の「声」から入る。
// 名前と見本の文（最初のひとこと）だけを先に読み、声の設定は画面の中で読む（読み込み中・失敗を板どおり出すため）。
import {
  createFileRoute,
  getRouteApi,
  notFound,
  useBlocker,
  useRouter,
} from "@tanstack/react-router";

import {
  ChatLoadingState,
  ChatUnavailableState,
  RouteErrorState,
} from "../../../component/chat-route-state";
import { VoiceScreen } from "../../../component/voice-screen";
import { getCharacter } from "../../../server/characters";

const routeApi = getRouteApi("/characters/$id_/voice");

// Android の戻る・ブラウザの戻るでも、保存していない変更を確かめる。
const useVoiceLeaveGuard = (shouldBlock: () => Promise<boolean>) => {
  useBlocker({ shouldBlockFn: shouldBlock });
};

const VoicePage = () => {
  const { character } = routeApi.useLoaderData();
  const router = useRouter();
  // 履歴が無い時（直接開いた時）は、その子との会話へ戻す。
  const back = () => {
    if (router.history.canGoBack()) {
      router.history.back();
      return;
    }
    void router.navigate({ to: "/chat/$id", params: { id: character.id } });
  };
  return (
    <VoiceScreen
      key={character.id}
      characterId={character.id}
      characterName={character.name}
      greeting={character.greeting}
      onBack={back}
      useLeaveGuard={useVoiceLeaveGuard}
    />
  );
};

export const Route = createFileRoute("/characters/$id_/voice")({
  loader: async ({ params, abortController }) => {
    const character = await getCharacter({ data: params.id, signal: abortController.signal });
    if (!character) throw notFound();
    return { character };
  },
  pendingComponent: ChatLoadingState,
  // 「もう一度」はこの声の画面の読み直し（会話の画面の loader ではない）。
  errorComponent: () => <RouteErrorState routeId="/characters/$id_/voice" />,
  notFoundComponent: ChatUnavailableState,
  component: VoicePage,
});
