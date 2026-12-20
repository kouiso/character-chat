import {
  createFileRoute,
  getRouteApi,
  notFound,
  Link,
  useNavigate,
  useRouter,
} from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { z } from "zod";

import {
  ChatErrorState,
  ChatLoadingState,
  ChatUnavailableState,
} from "../../component/chat-route-state";
import { ChatView } from "../../component/chat-view";
import { TalkIcon } from "../../component/talk-icon";
import { avatarUrl } from "../../lib/avatar-url";
import { getCharacter } from "../../server/characters";
import { getUserSettings } from "../../server/settings";

const routeApi = getRouteApi("/chat/$id");

const ChatPage = () => {
  const { character, handedness, replyStyle } = routeApi.useLoaderData();
  const { conversationId, newChat, storyId, call } = routeApi.useSearch();
  const navigate = useNavigate({ from: "/chat/$id" });
  const router = useRouter();
  // この画面で押して開いた通話か。押さずに開いた URL（再読み込み・共有・進む操作）では
  // 画面を重ねず、マイクも入れない。サーバーの描画でも重ねないので hydrate とずれない。
  const [callArmed, setCallArmed] = useState(false);
  // 戻る操作などで印が外れたら、押した記録も消す（描画中に揃える）。
  if (!call && callArmed) setCallArmed(false);
  // 押さずに開いた URL の印は消しておく。
  useEffect(() => {
    if (call && !callArmed) {
      void navigate({ search: (prev) => ({ ...prev, call: undefined }), replace: true });
    }
  }, [call, callArmed, navigate]);
  const openCall = () => {
    setCallArmed(true);
    void navigate({ search: (prev) => ({ ...prev, call: true }) });
  };
  // 開いた時に積んだ履歴を戻して閉じる。開く前の画面へ戻るので、戻る操作と同じ結果になる。
  const closeCall = () => {
    setCallArmed(false);
    router.history.back();
  };
  return (
    <div className="v2-chat-page">
      <ChatView
        key={`${character.id}:${conversationId ?? newChat ?? "saved"}`}
        backSlot={
          <Link to="/" aria-label="戻る">
            <TalkIcon name="back" />
          </Link>
        }
        characterId={character.id}
        characterName={character.name}
        characterAvatar={avatarUrl(character.id, character.avatar)}
        characterGreeting={character.greeting}
        initialConversationId={conversationId}
        newConversationKey={newChat}
        storyId={storyId}
        handedness={handedness}
        replyStyle={replyStyle}
        callOpen={call === true && callArmed}
        onCallOpen={openCall}
        onCallClose={closeCall}
      />
    </div>
  );
};

export const Route = createFileRoute("/chat/$id")({
  validateSearch: z.object({
    conversationId: z.string().min(1).max(120).optional(),
    newChat: z.string().uuid().optional(),
    storyId: z.string().min(1).max(120).optional(),
    // 全画面の通話を開いている印（RIT-213）。戻る操作で閉じられるよう URL に持つ。
    // URL の値は JSON として読まれるので真偽で持つ（?call=true）。壊れた値で画面ごと落とさず、無視する。
    call: z.boolean().optional().catch(undefined),
  }),
  loader: async ({ params, abortController }) => {
    const character = await getCharacter({ data: params.id, signal: abortController.signal });
    if (!character) throw notFound();
    // 持つ手（板 TalkLeft）と返答スタイル。読めん時は従来どおり右・ふつうで進める。
    const settings = await getUserSettings().catch(() => null);
    return {
      character,
      handedness: settings?.handedness ?? ("right" as const),
      replyStyle: settings?.replyStyle ?? ("normal" as const),
    };
  },
  pendingComponent: ChatLoadingState,
  errorComponent: ChatErrorState,
  notFoundComponent: ChatUnavailableState,
  component: ChatPage,
});
