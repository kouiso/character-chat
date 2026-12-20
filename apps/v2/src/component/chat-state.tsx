import { Link } from "@tanstack/react-router";

import { RouteState } from "./route-state";
import { ArrowRightIcon } from "./screen-state";

export type ChatStateKind = "loading" | "error" | "offline" | "unavailable";

// 文言は板 TalkFirst と一字一句同じにする（読み込めなかった時・オフライン・もう居ない時）。
const STATE_COPY: Record<ChatStateKind, { title: string; description?: string }> = {
  loading: {
    title: "会話を読み込んでいます",
  },
  error: {
    title: "会話を読み込めませんでした。",
  },
  offline: {
    title: "オフラインです。",
    description: "つながったら、もう一度読み込めます。",
  },
  unavailable: {
    title: "この子は、もういません",
    description: "ホームから、ほかの子と話せます。",
  },
};

export type ChatStateProps = {
  state: ChatStateKind;
  onRetry?: () => void;
  // 読み込みが長引いた時（板 TalkFirst）。目安の秒数を超えたら知らせと「もう一度」を足す。
  prolonged?: boolean;
};

export const ChatState = ({ state, onRetry, prolonged }: ChatStateProps) => {
  const copy = STATE_COPY[state];
  return (
    <section className="v2-screen v2-route-screen" aria-label={copy.title} data-chat-state={state}>
      <div className="v2-route-screen-header">
        <Link to="/" className="v2-quiet-link v2-quiet-link--arrow">
          <span>一覧に戻る</span>
          <ArrowRightIcon />
        </Link>
      </div>
      {state === "unavailable" ? (
        <RouteState
          state={state}
          {...copy}
          action={
            <Link to="/" className="v2-fill-btn">
              <span>ホームへ</span>
              <ArrowRightIcon />
            </Link>
          }
        />
      ) : state === "loading" && prolonged ? (
        <RouteState
          state="error"
          title="時間がかかっています。"
          onRetry={onRetry}
        />
      ) : (
        <RouteState state={state} {...copy} onRetry={onRetry} />
      )}
    </section>
  );
};
