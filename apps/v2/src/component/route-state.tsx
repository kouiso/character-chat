import { Link } from "@tanstack/react-router";

import {
  AlertIcon,
  ArrowRightIcon,
  ClockIcon,
  LampIcon,
  RetryFillButton,
  ScreenBlock,
  SearchIcon,
  SkeletonRow,
} from "./screen-state";

export type RouteStateProps = {
  state: "loading" | "error" | "offline" | "unavailable" | "empty";
  title: string;
  description?: string;
  onRetry?: () => void;
};

const STATE_ICON = {
  loading: <ClockIcon />,
  error: <AlertIcon />,
  offline: <AlertIcon />,
  unavailable: <SearchIcon />,
  empty: <LampIcon />,
};

export const RouteState = ({ state, title, description, onRetry }: RouteStateProps) => {
  if (state === "loading") {
    return (
      <section className="v2-screen" aria-label={title} data-chat-state={state}>
        <div className="v2-app-skel" role="status" aria-label={title}>
          <h1 className="v2-sr-only">{title}</h1>
          {description && <p className="v2-sr-only">{description}</p>}
          <div className="v2-skel-anim">
            <SkeletonRow nameWidth={180} lineWidth={120} />
            <SkeletonRow nameWidth={150} lineWidth={100} />
            <SkeletonRow nameWidth={168} lineWidth={112} />
          </div>
        </div>
        <Link to="/" className="v2-quiet-link">
          一覧に戻る
        </Link>
      </section>
    );
  }

  return (
    <section className="v2-screen" aria-label={title} data-chat-state={state}>
      <ScreenBlock
        role={state === "error" || state === "offline" ? "alert" : "status"}
        iconTone={state === "error" || state === "offline" ? "danger" : "sub"}
        icon={STATE_ICON[state]}
        title={title}
        note={description}
        inner
      >
        {onRetry && <RetryFillButton onRetry={onRetry} />}
        <Link to="/" className="v2-quiet-link v2-quiet-link--arrow">
          <span>一覧に戻る</span>
          <ArrowRightIcon />
        </Link>
      </ScreenBlock>
    </section>
  );
};
