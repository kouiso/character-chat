// トーク画面を開く前の状態（板 TalkFirst 6〜10）。子の名前と絵はまだ読めていないので、
// 頭は戻るだけにして、中身は会話の中の読み込みと同じ形を使う。
import { Link, useRouter } from "@tanstack/react-router";

import { useChatOnline } from "../lib/chat-online";

import { ArrowRightIcon, BackIcon } from "./screen-state";
import { TalkLoadState, type TalkLoadPhase } from "./talk-load-state";
import "./talk-load-state.css";

const Header = ({ title }: { title?: string }) => (
  <header className="v2-talk-route-head">
    <Link to="/" aria-label="戻る">
      <BackIcon />
    </Link>
    {title && <h1>{title}</h1>}
  </header>
);

const Shell = ({ phase }: { phase: Exclude<TalkLoadPhase, "idle"> }) => {
  const router = useRouter();
  // その画面の loader だけを読み直す（会話の送信は起こさない）。
  const retry = () => {
    void router.invalidate({ filter: (match) => match.routeId === "/chat/$id" });
  };
  return (
    <section className="v2-screen" data-chat-state={phase}>
      <Header />
      <div className="v2-talk-route-body">
        <TalkLoadState phase={phase} onRetry={retry} />
      </div>
    </section>
  );
};

export const TalkRouteLoading = () => <Shell phase={useChatOnline() ? "loading" : "offline"} />;

export const TalkRouteError = () => <Shell phase={useChatOnline() ? "failed" : "offline"} />;

const PersonIcon = () => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.75"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <circle cx="12" cy="9" r="3.5" />
    <path d="M5.5 19.5c1-3.5 3.5-5 6.5-5s5.5 1.5 6.5 5" />
  </svg>
);

export const TalkRouteGone = () => (
  <section className="v2-screen" data-chat-state="unavailable">
    <Header title="トーク" />
    <div className="v2-talk-gone">
      <span className="v2-screen-badge v2-screen-badge--sub" aria-hidden="true">
        <PersonIcon />
      </span>
      <h2>この子は、もういません</h2>
      <p>ホームから、ほかの子と話せます。</p>
      <Link to="/" className="v2-fill-btn">
        <span>ホームへ</span>
        <ArrowRightIcon />
      </Link>
    </div>
  </section>
);
