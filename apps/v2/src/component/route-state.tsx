import { AlertIcon, LampIcon, RetrySurfaceButton, SearchIcon, SkeletonRow } from "./screen-state";

import type { ReactNode } from "react";

export type RouteStateProps = {
  state: "loading" | "error" | "offline" | "unavailable" | "empty";
  title: string;
  description?: string;
  onRetry?: () => void;
  // 同じ画面に「もう一度」が並ぶ時の、読み上げの名前
  retryLabel?: string;
  action?: ReactNode;
};

const EMPTY_ICON = {
  empty: <LampIcon />,
  unavailable: <SearchIcon />,
};

export const RouteState = ({
  state,
  title,
  description,
  onRetry,
  retryLabel,
  action,
}: RouteStateProps) => {
  if (state === "loading") {
    return (
      <div
        className="v2-route-state v2-route-loading"
        role="status"
        aria-label={title}
        data-chat-state={state}
      >
        <h1 className="v2-sr-only">{title}</h1>
        {description && <p className="v2-sr-only">{description}</p>}
        <div className="v2-skel-anim">
          <SkeletonRow nameWidth={96} lineWidth={200} />
          <SkeletonRow nameWidth={72} lineWidth={168} />
        </div>
      </div>
    );
  }

  if (state === "error" || state === "offline") {
    return (
      <div className="v2-route-state v2-route-error" role="alert" data-chat-state={state}>
        <div className="v2-route-error-line">
          <span className="v2-route-error-icon" aria-hidden="true">
            <AlertIcon />
          </span>
          <h1>{title}</h1>
        </div>
        {description && <div className="v2-route-error-note">{description}</div>}
        {onRetry && <RetrySurfaceButton onRetry={onRetry} label={retryLabel} />}
      </div>
    );
  }

  return (
    <div className="v2-route-state v2-route-empty" role="status" data-chat-state={state}>
      <span className="v2-screen-badge v2-screen-badge--peach" aria-hidden="true">
        {EMPTY_ICON[state]}
      </span>
      <h1>{title}</h1>
      {description && <div className="v2-route-empty-note">{description}</div>}
      {action}
    </div>
  );
};
