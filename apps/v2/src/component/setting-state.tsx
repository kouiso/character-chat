// 声の画面とこの子との設定の画面で同じ形の、失敗の札と読み込みの骨組み（板 Voice・TalkSettings）。
import type { ReactNode } from "react";

import { AlertIcon, RefreshIcon } from "./screen-state";

import "./setting-state.css";

export const NoticeCard = ({
  title,
  note,
  onRetry,
}: {
  title: string;
  note?: ReactNode;
  onRetry?: () => void;
}) => (
  <div className="v2-notice-card" role="alert">
    <div className="v2-notice-card-head">
      <AlertIcon />
      <span className="v2-notice-card-text">
        <span>{title}</span>
        {note && <span className="v2-notice-card-note">{note}</span>}
      </span>
    </div>
    {onRetry && (
      <button type="button" className="v2-notice-card-retry" onClick={onRetry}>
        <RefreshIcon />
        <span>もう一度</span>
      </button>
    )}
  </div>
);

// 行ごとの棒の幅（左・右）は板の骨組みの値。画面ごとに渡す。
export const RowSkeleton = ({ rows }: { rows: ReadonlyArray<readonly [number, number]> }) => (
  <div className="v2-row-skeleton" role="status" aria-label="読み込んでいます">
    {rows.map(([label, value], index) => (
      <div key={index} aria-hidden="true">
        <span style={{ width: label }} />
        <span style={{ width: value }} />
      </div>
    ))}
  </div>
);
