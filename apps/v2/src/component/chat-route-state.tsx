import { Link, useRouter } from "@tanstack/react-router";

import { useChatOnline } from "../lib/chat-online";

import { ChatState } from "./chat-state";

export const ChatLoadingState = () => {
  const online = useChatOnline();
  return <ChatState state={online ? "loading" : "offline"} />;
};

// 読み込みの失敗。「もう一度」はその画面の loader だけを読み直す（会話 POST の二重送信を避ける）。
export const RouteErrorState = ({ routeId }: { routeId: string }) => {
  const router = useRouter();
  const online = useChatOnline();
  return (
    <ChatState
      state={online ? "error" : "offline"}
      onRetry={() => {
        void router.invalidate({ filter: (match) => match.routeId === routeId });
      }}
    />
  );
};

export const ChatErrorState = () => <RouteErrorState routeId="/chat/$id" />;

export const ChatUnavailableState = () => <ChatState state="unavailable" />;

// 会話を開いたあとの移動口。オフラインでも「一覧に戻る」は押せるままにする（RIT-65:
// オフラインの知らせは会話の中の失敗の枠だけに絞り、ここの 1 画面の表示は出さん）。
export const ChatConnectionState = () => (
  <nav className="v2-list" aria-label="会話の移動">
    <Link to="/">一覧に戻る</Link>
  </nav>
);
