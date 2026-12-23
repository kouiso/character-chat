// 出会うの一覧の上に並ぶ物（一覧の対象・札・見たい子・名前さがし）。
// 読み込み中・読めない時も同じ形で出すので、画面の本体から分けている。
import { ChevronDownIcon, SearchIcon, XIcon, CheckIcon } from "./meet-icon";
import { ATTITUDE_CHIPS, RELATION_CHIPS } from "../lib/meet-taste";

export type WantFilter = "all" | "official" | "own" | "talked" | "kept";
export type ListKind = "catalog" | "meet";

export const WANT_LABELS: Record<WantFilter, string> = {
  all: "すべての子",
  official: "公式の子",
  own: "つくった子",
  talked: "話したことがある子",
  kept: "とっておいた子",
};

const ChipRow = ({
  label,
  row,
  selected,
  onToggle,
  disabled,
}: {
  label: string;
  row: readonly string[];
  selected: readonly string[];
  onToggle: (chip: string) => void;
  disabled?: boolean;
}) => (
  <div role="group" aria-label={label} className="v2-meet-chips">
    {row.map((chip) => (
      <button
        key={chip}
        type="button"
        disabled={disabled}
        aria-pressed={selected.includes(chip)}
        className="v2-meet-chip"
        onClick={() => onToggle(chip)}
      >
        {selected.includes(chip) && (
          <span className="v2-meet-chip-check">
            <CheckIcon />
          </span>
        )}
        <span>{chip}</span>
      </button>
    ))}
  </div>
);

export const MeetChipRows = ({
  selected,
  onToggle,
  disabled,
}: {
  selected: readonly string[];
  onToggle: (chip: string) => void;
  disabled?: boolean;
}) => (
  <>
    <ChipRow
      label="状況・関係で絞る"
      row={RELATION_CHIPS}
      selected={selected}
      onToggle={onToggle}
      disabled={disabled}
    />
    <ChipRow
      label="相手の態度で絞る"
      row={ATTITUDE_CHIPS}
      selected={selected}
      onToggle={onToggle}
      disabled={disabled}
    />
  </>
);

export const MeetListKind = ({
  kind,
  onKind,
  disabled,
}: {
  kind: ListKind;
  onKind: (kind: ListKind) => void;
  disabled?: boolean;
}) => (
  <div role="group" aria-label="一覧の対象" className="v2-catalog-kind">
    <button
      type="button"
      disabled={disabled}
      aria-pressed={kind === "catalog"}
      onClick={() => onKind("catalog")}
    >
      公開キャラ
    </button>
    <button
      type="button"
      disabled={disabled}
      aria-pressed={kind === "meet"}
      onClick={() => onKind("meet")}
    >
      会える子
    </button>
  </div>
);

export const MeetListTools = ({
  searching,
  want,
  query,
  searchRef,
  onStartSearch,
  onStopSearch,
  onQuery,
  onOpenWant,
  disabled,
}: {
  searching: boolean;
  want: WantFilter;
  query: string;
  searchRef: React.RefObject<HTMLInputElement | null>;
  onStartSearch: () => void;
  onStopSearch: () => void;
  onQuery: (query: string) => void;
  onOpenWant: () => void;
  disabled?: boolean;
}) => (
  <div className="v2-meet-tools">
    {searching ? (
      <>
        <input
          ref={searchRef}
          type="text"
          aria-label="名前でさがす"
          value={query}
          onChange={(event) => onQuery(event.target.value)}
          className="v2-meet-search"
        />
        <button
          type="button"
          aria-label="さがすのをやめる"
          className="v2-meet-search-button"
          onClick={onStopSearch}
        >
          <XIcon />
        </button>
      </>
    ) : (
      <>
        <button
          type="button"
          aria-label={`見たい子を選ぶ いまは${WANT_LABELS[want]}`}
          aria-haspopup="dialog"
          className="v2-meet-want"
          disabled={disabled}
          onClick={onOpenWant}
        >
          <span>{WANT_LABELS[want]}</span>
          <ChevronDownIcon />
        </button>
        <button
          type="button"
          aria-label="名前でさがす"
          className="v2-meet-search-button"
          disabled={disabled}
          onClick={onStartSearch}
        >
          <SearchIcon />
        </button>
      </>
    )}
  </div>
);
