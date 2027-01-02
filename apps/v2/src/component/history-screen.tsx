// 履歴（板 History の 19 状態）。会話とグループを日付で束ね、探す・名前を変える・消す。
import { useState } from "react";

import { Link } from "@tanstack/react-router";

import { useHistoryList, useHistorySearch } from "../hook/use-history";
import { groupByDay, historyTime } from "../lib/history";
import { HISTORY_QUERY_MAX } from "../lib/history-limit";

import { HistoryRow, MoreIcon } from "./history-row";
import { HistoryFailure, HistoryResults } from "./history-search";
import { HistorySheet, type HistorySheetTarget } from "./history-sheet";
import {
  ArrowRightIcon,
  LampIcon,
  ScreenBackHeader,
  ScreenBlock,
  SearchIcon,
  Skel,
} from "./screen-state";

import "./history-screen.css";

const CloseIcon = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <path d="M6 6l12 12M18 6L6 18" />
  </svg>
);

const SKELETON_ROWS = [
  [72, 168, 200],
  [56, 120, 152],
  [96, 144, 184],
] as const;

const Loading = () => (
  <div
    role="status"
    aria-label="読み込んでいます"
    className="v2-history-list v2-history-loading v2-skel-anim"
  >
    <div className="v2-history-skel-day">
      <Skel width={48} height={12} hi />
    </div>
    {SKELETON_ROWS.map(([name, title, last]) => (
      <div key={name} className="v2-history-skel-row">
        <Skel width={44} height={44} hi circle />
        <span>
          <Skel width={name} height={12} hi />
          <Skel width={title} height={12} />
          <Skel width={last} height={12} />
        </span>
      </div>
    ))}
  </div>
);

const SearchBar = ({ value, onChange }: { value: string; onChange: (value: string) => void }) => (
  <div className="v2-history-search">
    <div>
      <SearchIcon />
      <input
        type="text"
        inputMode="search"
        aria-label="会話を探す"
        placeholder="名前や会話の中身で探す"
        maxLength={HISTORY_QUERY_MAX}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
    {value !== "" && (
      <button type="button" aria-label="検索をやめる" onClick={() => onChange("")}>
        <CloseIcon />
      </button>
    )}
  </div>
);

export const HistoryScreen = ({ now }: { now?: number }) => {
  // 開いている間は同じ日で束ねる
  const [openedAt] = useState(() => now ?? Date.now());
  const { items, failed, reload, removeDeleted } = useHistoryList();
  const [value, setValue] = useState("");
  const query = value.trim();
  const { search, retry } = useHistorySearch(query, items);
  const [sheet, setSheet] = useState<HistorySheetTarget | null>(null);
  const empty = items?.length === 0;
  const openMenu = (item: Extract<HistorySheetTarget, { kind: "row" }>["item"]) =>
    setSheet({ kind: "row", item });

  return (
    <div className="v2-screen v2-history">
      <ScreenBackHeader>
        <h1>履歴</h1>
        {/* グループはすべて削除では消えないので、1 対 1 の会話がある時だけ出す */}
        {items?.some((item) => item.kind === "chat") && (
          <button
            type="button"
            aria-label="もっと（履歴をすべて削除）"
            onClick={() => setSheet({ kind: "all" })}
          >
            <MoreIcon />
          </button>
        )}
      </ScreenBackHeader>
      {failed ? (
        <div className="v2-history-load-failed">
          <HistoryFailure message="履歴を読み込めませんでした。" onRetry={reload} />
        </div>
      ) : empty ? (
        <ScreenBlock
          role="status"
          iconTone="peach"
          icon={<LampIcon />}
          title="まだ、会話はありません"
          note="話した会話は、ここに全部残ります。"
        >
          <Link to="/catalog" className="v2-fill-btn">
            <span>出会うへ</span>
            <ArrowRightIcon />
          </Link>
        </ScreenBlock>
      ) : (
        <>
          <SearchBar value={value} onChange={setValue} />
          {items === null ? (
            <Loading />
          ) : query ? (
            <HistoryResults
              items={items}
              query={query}
              search={search}
              now={openedAt}
              onRetry={retry}
              onMenu={openMenu}
            />
          ) : (
            <div className="v2-history-list">
              {groupByDay(items, openedAt).map((day) => (
                <section key={day.label}>
                  <h2>{day.label}</h2>
                  <ul>
                    {day.items.map((item) => (
                      <HistoryRow
                        key={`${item.kind}:${item.id}`}
                        item={item}
                        when={historyTime(item.updatedAt)}
                        onMenu={() => openMenu(item)}
                      />
                    ))}
                  </ul>
                </section>
              ))}
            </div>
          )}
        </>
      )}
      {sheet && (
        <HistorySheet
          target={sheet}
          onClose={() => setSheet(null)}
          onChanged={reload}
          onDeleted={(deleted) => {
            removeDeleted(deleted);
            reload();
          }}
        />
      )}
    </div>
  );
};
