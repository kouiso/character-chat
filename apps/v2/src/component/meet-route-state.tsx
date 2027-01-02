// 出会うの読み込み中・読めない時（板 MeetEmpty）。見え方は URL が持つので、
// 1 人ずつと一覧のどちらで待っている・失敗したかに合わせた形を出す。
import { useNavigate, useRouter, useSearch } from "@tanstack/react-router";

import { useChatOnline } from "../lib/chat-online";
import { MeetHead, type MeetMode } from "./meet-head";
import { MeetChipRows, MeetListKind, MeetListTools } from "./meet-list-tool";
import { RouteState } from "./route-state";
import { AlertIcon, RetryFillButton, ScreenBlock, Skel } from "./screen-state";

import "./screen-state.css";
import "./meet-screen.css";

export const useMeetView = (): [MeetMode, (mode: MeetMode) => void] => {
  const search = useSearch({ strict: false });
  const navigate = useNavigate();
  return [
    "view" in search && search.view === "list" ? "list" : "deck",
    // 切り替えは戻るの履歴に積まない
    (mode) =>
      void navigate({
        to: "/catalog",
        search: mode === "list" ? { view: "list" } : {},
        replace: true,
      }),
  ];
};

const noop = () => {};

// 読み込めていない間は絞り込めないので、形だけ出して押せなくする
const MeetListFrame = ({ children }: { children: React.ReactNode }) => (
  <>
    <MeetListKind kind="meet" onKind={noop} disabled />
    <div className="v2-meet-list">
      <MeetChipRows selected={[]} onToggle={noop} disabled />
      <MeetListTools
        searching={false}
        want="all"
        query=""
        searchRef={{ current: null }}
        onStartSearch={noop}
        onStopSearch={noop}
        onQuery={noop}
        onOpenWant={noop}
        disabled
      />
      {children}
    </div>
  </>
);

const MeetDeckSkeleton = () => (
  <div className="v2-meet-deck v2-skel-anim" role="status" aria-label="読み込んでいます">
    {/* 本物のカードと同じ入れ物にして、絵の高さの割合を揃える */}
    <div className="v2-meet-stage">
      <div className="v2-meet-card">
        <div className="v2-meet-skeleton-hero" />
        <div className="v2-meet-skeleton-lines" aria-hidden="true">
          <div className="v2-meet-skeleton-name">
            <Skel width={136} height={28} hi />
          </div>
          <div className="v2-meet-skeleton-role">
            <Skel width={168} height={12} />
          </div>
          <span className="v2-skel v2-meet-skeleton-bubble" />
          <div className="v2-meet-skeleton-tags">
            <Skel width={56} height={12} />
            <Skel width={56} height={12} />
          </div>
          <div className="v2-meet-skeleton-actions">
            <span className="v2-meet-skeleton-skip" />
            <Skel width={138} height={56} pill />
            <span className="v2-skel v2-skel--hi v2-skel--pill v2-meet-skeleton-talk" />
          </div>
        </div>
      </div>
    </div>
  </div>
);

const MeetListSkeleton = () => (
  <div className="v2-meet-grid v2-skel-anim" role="status" aria-label="読み込んでいます">
    {Array.from({ length: 6 }, (_, index) => (
      <span key={index} className="v2-meet-tile" aria-hidden="true">
        <span className="v2-skel v2-meet-skeleton-tile" />
        <span className="v2-meet-skeleton-tile-text">
          <Skel width={72} height={12} hi />
          <Skel width={128} height={12} />
        </span>
      </span>
    ))}
  </div>
);

export const MeetLoadingState = () => {
  const [mode, setMode] = useMeetView();
  return (
    <div className="v2-meet">
      <MeetHead mode={mode} onMode={setMode} />
      {mode === "deck" ? (
        <MeetDeckSkeleton />
      ) : (
        <MeetListFrame>
          <MeetListSkeleton />
        </MeetListFrame>
      )}
    </div>
  );
};

export const MeetErrorState = () => {
  const router = useRouter();
  const online = useChatOnline();
  const [mode, setMode] = useMeetView();
  const retry = () => void router.invalidate();
  return (
    <div className="v2-meet">
      <MeetHead mode={mode} onMode={setMode} />
      {mode === "deck" ? (
        <div className="v2-meet-deck">
          <ScreenBlock
            role="alert"
            iconTone="danger"
            icon={<AlertIcon />}
            title={online ? "出会う子を読み込めませんでした" : "オフラインです"}
          >
            <RetryFillButton onRetry={retry} />
          </ScreenBlock>
        </div>
      ) : (
        <MeetListFrame>
          <div className="v2-meet-list-error">
            <RouteState
              state={online ? "error" : "offline"}
              title={online ? "一覧を読み込めませんでした。" : "オフラインです"}
              onRetry={retry}
            />
          </div>
        </MeetListFrame>
      )}
    </div>
  );
};
