// 検索の結果（板 History「検索した時」から「検索して見つからない時」まで）。
import { Link } from "@tanstack/react-router";

import { dayLabel } from "../lib/day-label";
import { matchesName } from "../lib/history";

import { HistoryRow } from "./history-row";
import { RetrySurfaceButton, AlertIcon, ScreenBlock, SearchIcon, Skel } from "./screen-state";

import type { HistorySearch } from "../hook/use-history";
import type { HistoryHit, HistoryItem } from "../server/api-history";

// 読めなかった札（板 History「本文の中を探せなかった時」「履歴を読めなかった時」）
export const HistoryFailure = ({ message, onRetry }: { message: string; onRetry: () => void }) => (
  <div className="v2-route-error" role="alert">
    <div className="v2-route-error-line">
      <span className="v2-route-error-icon">
        <AlertIcon />
      </span>
      <p>{message}</p>
    </div>
    <RetrySurfaceButton onRetry={onRetry} />
  </div>
);

const Hit = ({ hit }: { hit: HistoryHit }) => {
  const { item } = hit;
  const body = (
    <>
      <span className="v2-history-hit-from">
        {item.names ? `${item.names} ・ ${item.title}` : item.title}
      </span>
      <span className="v2-history-hit-text">
        {hit.before}
        <mark>{hit.match}</mark>
        {hit.after}
      </span>
    </>
  );
  return item.characterId === null ? (
    <Link to="/groups/$id" params={{ id: item.id }} className="v2-history-hit">
      {body}
    </Link>
  ) : (
    <Link
      to="/chat/$id"
      params={{ id: item.characterId }}
      search={{ conversationId: item.id }}
      className="v2-history-hit"
    >
      {body}
    </Link>
  );
};

const Searching = () => (
  <div role="status" aria-label="本文の中を探しています" className="v2-skel-anim">
    <div className="v2-history-hit-skel">
      <Skel width={168} height={12} hi />
      <Skel width={264} height={12} />
    </div>
    <div className="v2-history-hit-skel">
      <Skel width={120} height={12} hi />
      <Skel width={232} height={12} />
    </div>
  </div>
);

export const HistoryResults = ({
  items,
  query,
  search,
  now,
  onRetry,
  onMenu,
}: {
  items: HistoryItem[];
  query: string;
  search: HistorySearch;
  now: number;
  onRetry: () => void;
  onMenu: (item: HistoryItem) => void;
}) => {
  const named = items.filter((item) => matchesName(item, query));
  const hits = search.status === "done" ? search.hits : [];
  if (named.length === 0 && search.status === "done" && hits.length === 0) {
    return (
      <ScreenBlock
        role="status"
        iconTone="peach"
        icon={<SearchIcon />}
        title="見つかりませんでした"
      >
        <p className="v2-history-note">
          <span>名前・会話の名前・本文から探しました。</span>
          <span>別の言葉でも試せます。</span>
        </p>
      </ScreenBlock>
    );
  }
  return (
    <div className="v2-history-list v2-history-results">
      {named.length > 0 && (
        <>
          <h2>会話</h2>
          <ul>
            {named.map((item) => (
              <HistoryRow
                key={`${item.kind}:${item.id}`}
                item={item}
                when={dayLabel(item.updatedAt, now)}
                onMenu={() => onMenu(item)}
              />
            ))}
          </ul>
        </>
      )}
      {(search.status !== "done" || hits.length > 0) && (
        <>
          <h2 className="v2-history-body-head">本文の中から</h2>
          {search.status === "searching" && <Searching />}
          {search.status === "failed" && (
            <HistoryFailure message="本文の中を探せませんでした。" onRetry={onRetry} />
          )}
          {hits.map((hit) => (
            <Hit key={`${hit.item.kind}:${hit.item.id}`} hit={hit} />
          ))}
        </>
      )}
    </div>
  );
};
