import {
  createFileRoute,
  getRouteApi,
  notFound,
  Link,
  useNavigate,
  useRouter,
} from "@tanstack/react-router";
import { useEffect, useRef } from "react";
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
  // この画面で開いた通話か。開いた通話は戻る操作で閉じ、開く前の画面へ戻す。
  const openedHere = useRef(false);
  // 通話の URL をそのまま開き直した時（再読み込み・共有）は、押さずにマイクを入れんよう閉じておく。
  useEffect(() => {
    if (call && !openedHere.current) {
      void navigate({ search: (prev) => ({ ...prev, call: undefined }), replace: true });
    }
  }, [call, navigate]);
  const openCall = () => {
    openedHere.current = true;
    void navigate({ search: (prev) => ({ ...prev, call: "1" as const }) });
  };
  const closeCall = () => {
    if (openedHere.current) {
      openedHere.current = false;
      router.history.back();
      return;
    }
    void navigate({ search: (prev) => ({ ...prev, call: undefined }), replace: true });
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
        callOpen={call === "1"}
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
    call: z.literal("1").optional(),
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
