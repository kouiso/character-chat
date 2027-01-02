// 出会うの空の状態（板 MeetEmpty の一覧 3 つと、ひととおり会った時）。
import { Link } from "@tanstack/react-router";

import { ArrowRightIcon, ChevronRightIcon } from "./meet-icon";
import { LampIcon, RefreshIcon, ScreenBlock } from "./screen-state";

import type { WantFilter } from "./meet-list-tool";

const MakeLink = () => (
  <Link to="/characters/new" className="v2-quiet-link">
    <span>自分でつくる</span>
    <ChevronRightIcon />
  </Link>
);

export const MeetListEmpty = ({
  searching,
  query,
  want,
  keptCount,
  hiddenByFilters,
  onClear,
  onShowDeck,
}: {
  searching: boolean;
  query: string;
  want: WantFilter;
  keptCount: number;
  hiddenByFilters: boolean;
  onClear: () => void;
  onShowDeck: () => void;
}) => {
  // とっておいた子がいるのに札で外れただけの時は「まだいません」と言わない
  const noneKept = want === "kept" && keptCount === 0;
  // 名前は合うのに札や見たい子で隠れている時は、その子が居ないかのような文にしない
  const searchMissesAll = searching && !hiddenByFilters;
  return (
    <ScreenBlock
      role="status"
      iconTone="peach"
      icon={<LampIcon />}
      title={
        searchMissesAll
          ? `「${query}」に合う子は、まだいません`
          : noneKept
            ? "まだ、とっておいた子はいません"
            : "見つかりませんでした"
      }
      note={
        searchMissesAll
          ? "この言葉のまま、つくれます。"
          : noneKept
            ? "1 人ずつ見ている時に、とっておけます。"
            : "絞り込みを外すか、自分でつくれます。"
      }
    >
      {searchMissesAll ? (
        <Link to="/characters/new" search={{ name: query }} className="v2-surface-btn">
          <span>「{query}」のままつくる</span>
          <ArrowRightIcon />
        </Link>
      ) : noneKept ? (
        <button type="button" className="v2-surface-btn" onClick={onShowDeck}>
          <span>1 人ずつ見る</span>
          <ArrowRightIcon />
        </button>
      ) : (
        <>
          <button type="button" className="v2-surface-btn" onClick={onClear}>
            絞り込みを外す
          </button>
          <MakeLink />
        </>
      )}
    </ScreenBlock>
  );
};

export const MeetDeckEmpty = ({
  onReset,
  onTaste,
}: {
  onReset: () => void;
  onTaste: () => void;
}) => (
  <div className="v2-meet-deck">
    <ScreenBlock
      role="status"
      iconTone="peach"
      icon={<LampIcon />}
      title="ひととおり会いました"
      note="はじめから見るか、自分でつくれます。"
    >
      <button type="button" className="v2-fill-btn" onClick={onReset}>
        <RefreshIcon />
        <span>はじめから見る</span>
      </button>
      <MakeLink />
      <button type="button" className="v2-meet-text-button" onClick={onTaste}>
        好みを選びなおす
      </button>
    </ScreenBlock>
  </div>
);
