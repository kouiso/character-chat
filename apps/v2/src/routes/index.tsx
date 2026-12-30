import { createFileRoute, getRouteApi, useRouter } from "@tanstack/react-router";

import {
  HomeEmptyScreen,
  HomeErrorScreen,
  HomeLoadingScreen,
  HomeScreen,
  type HomeContinuation,
  type HomeHeroData,
} from "../component/home-screen";
import { ScreenBand, useSlowFlag } from "../component/screen-state";
import { useChatOnline } from "../lib/chat-online";
import { getPinnedCharacterId, listCharacters, listSavedConversations } from "../server/characters";
import { listSavedGroups } from "../server/groups";

import "../component/home-screen.css";

const routeApi = getRouteApi("/");

const useRetryHome = () => {
  const router = useRouter();
  return () => {
    // 「もう一度」で取り直す。forcePending は付けない（付けると読み込み済みの
    // 中身まで骨組みに置き換わる。板のオフラインは中身を残したまま帯だけ出す）。
    void router.invalidate({ filter: (match) => match.routeId === "/" });
  };
};

// 帯の「もう一度」。圏外のまま取り直すと失敗の画面に入れ替わって中身が消えるので、
// サーバに届く時だけ取り直す。
const useRetryShownHome = () => {
  const retry = useRetryHome();
  return async () => {
    const reachable = await fetch("/api/health", { cache: "no-store" }).then(
      (response) => response.ok,
      () => false,
    );
    if (reachable) retry();
  };
};

// 読み込み中（骨組み）。長引いた時は帯、まだ何も出ていない時のオフラインは題つきの形
const HomePendingState = () => {
  const online = useChatOnline();
  const slow = useSlowFlag();
  const retry = useRetryHome();
  return online ? (
    <HomeLoadingScreen slow={slow} onRetry={retry} />
  ) : (
    <HomeErrorScreen offline onRetry={retry} />
  );
};

const HomeErrorState = () => {
  const online = useChatOnline();
  const retry = useRetryHome();
  return <HomeErrorScreen offline={!online} onRetry={retry} />;
};

const HomePage = () => {
  const { characters, conversations, groups, pinnedId } = routeApi.useLoaderData();
  const online = useChatOnline();
  const retry = useRetryShownHome();
  const byId = new Map(characters.map((c) => [c.id, c]));

  // プロフィールで留めた「いつもの子」を主役にする。居らん時だけ、いちばん新しく話した子
  // （板 HomeEmpty「留めた子がいない時」の「さいきん話した子」）。
  const pinned = pinnedId ? byId.get(pinnedId) : undefined;
  const latest = conversations.find((conversation) =>
    pinned ? conversation.characterId === pinned.id : byId.has(conversation.characterId),
  );
  const heroCharacter = pinned ?? (latest ? byId.get(latest.characterId) : undefined);
  const hero: HomeHeroData | undefined = heroCharacter
    ? { character: heroCharacter, pinned: pinned !== undefined, latest }
    : undefined;

  // つづきからは会話と場を新しい順に混ぜる。主役にした会話は除く（板 Main）。
  const continuations: HomeContinuation[] = [
    ...conversations.flatMap((conversation) => {
      const character = byId.get(conversation.characterId);
      return character && conversation.id !== latest?.id
        ? [{ kind: "chat" as const, conversation, character }]
        : [];
    }),
    ...groups.map((group) => ({
      kind: "group" as const,
      group,
      speaker: group.speakerCharacterId ? byId.get(group.speakerCharacterId) : undefined,
      faces: group.memberIds.flatMap((id) => {
        const character = byId.get(id);
        return character ? [character] : [];
      }),
    })),
  ].sort((a, b) => {
    const at = a.kind === "chat" ? a.conversation.updatedAt : a.group.updatedAt;
    const bt = b.kind === "chat" ? b.conversation.updatedAt : b.group.updatedAt;
    return bt - at;
  });

  return (
    <div className={online ? "v2-home" : "v2-home v2-home--band"}>
      {/* 主役もつづきも無い時だけ空の画面。場だけある時は主役無しの一覧を出す */}
      {hero || continuations.length > 0 ? (
        <HomeScreen hero={hero} continuations={continuations} />
      ) : (
        <HomeEmptyScreen />
      )}
      {!online && (
        <ScreenBand kind="alert" text="オフラインです" onRetry={() => void retry()} tab />
      )}
    </div>
  );
};

export const Route = createFileRoute("/")({
  pendingComponent: HomePendingState,
  errorComponent: HomeErrorState,
  loader: async ({ abortController }) => {
    const [characters, conversations, groups, pinnedId] = await Promise.all([
      listCharacters({ signal: abortController.signal }),
      listSavedConversations({ signal: abortController.signal }),
      listSavedGroups({ signal: abortController.signal }),
      getPinnedCharacterId({ signal: abortController.signal }),
    ]);
    return { characters, conversations, groups, pinnedId };
  },
  component: HomePage,
});
