import {
  createFileRoute,
  getRouteApi,
  notFound,
  Link,
  useNavigate,
  useRouter,
} from "@tanstack/react-router";
import { useCallback } from "react";
import { z } from "zod";

import { TalkRouteError, TalkRouteGone, TalkRouteLoading } from "../../component/talk-route-state";
import { ChatView } from "../../component/chat-view";
import { useCallRoute } from "../../hook/use-call-route";
import { TalkIcon } from "../../component/talk-icon";
import { avatarUrl } from "../../lib/avatar-url";
import { getCharacter } from "../../server/characters";
import { getUserSettings } from "../../server/settings";

const routeApi = getRouteApi("/chat/$id");

class CharacterGoneError extends Error {}

const ChatPage = () => {
  const { character, handedness, replyStyle } = routeApi.useLoaderData();
  const { conversationId, newChat, storyId, call } = routeApi.useSearch();
  const navigate = useNavigate({ from: "/chat/$id" });
  const router = useRouter();
  const stripCall = useCallback(
    () => void navigate({ search: (prev) => ({ ...prev, call: undefined }), replace: true }),
    [navigate],
  );
  // 移る前に子を読めることを確かめる。先に移ると、読めなかった時に今の会話の画面まで失う。
  const restart = async () => {
    const found = await getCharacter({ data: character.id });
    if (!found) throw new CharacterGoneError();
    await navigate({ search: { newChat: crypto.randomUUID() } });
  };
  const callRoute = useCallRoute({
    call: call === true,
    push: () => void navigate({ search: (prev) => ({ ...prev, call: true }) }),
    strip: stripCall,
    back: () => router.history.back(),
  });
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
        characterTags={character.tags}
        initialConversationId={conversationId}
        newConversationKey={newChat}
        storyId={storyId}
        onRestart={restart}
        handedness={handedness}
        replyStyle={replyStyle}
        callOpen={callRoute.open}
        onCallOpen={callRoute.openCall}
        onCallClose={callRoute.closeCall}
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
  pendingComponent: TalkRouteLoading,
  errorComponent: TalkRouteError,
  notFoundComponent: TalkRouteGone,
  component: ChatPage,
});
