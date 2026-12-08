import { createFileRoute, getRouteApi, notFound, Link } from "@tanstack/react-router";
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
  const { conversationId, newChat, storyId } = routeApi.useSearch();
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
      />
    </div>
  );
};

export const Route = createFileRoute("/chat/$id")({
  validateSearch: z.object({
    conversationId: z.string().min(1).max(120).optional(),
    newChat: z.string().uuid().optional(),
    storyId: z.string().min(1).max(120).optional(),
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
