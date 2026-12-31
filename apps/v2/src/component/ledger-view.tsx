// いまの場面の一覧（板 Scene）。見るだけで、直すのは別の画面。
import type { ReactNode } from "react";

import type { LedgerData } from "../lib/ledger";
import { TalkIcon } from "./talk-icon";
import { moodLabel } from "./talk-mood";

const none = <span className="v2-scene-none">記録なし</span>;

const Row = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="v2-scene-row">
    <dt>{label}</dt>
    <dd>{children || none}</dd>
  </div>
);

const Pairs = ({ record }: { record: Record<string, string> }) => {
  const entries = Object.entries(record);
  if (entries.length === 0) return none;
  // 2 件までは 1 行、3 件からは積む。板の例（2・3・5 件）からの推定
  const className = entries.length > 2 ? "v2-scene-pair v2-scene-pair-stacked" : "v2-scene-pair";
  return entries.map(([what, detail]) => (
    <span key={what} className={className}>
      <span>{what}</span>
      <span>{detail}</span>
    </span>
  ));
};

export const LedgerView = ({ ledger, onEdit }: { ledger: LedgerData; onEdit: () => void }) => (
  <>
    <p className="v2-scene-lead">返事が届くたびに、自動で書き換わります。</p>
    <dl className="v2-scene-list">
      <Row label="雰囲気">{moodLabel(ledger.phase)}</Row>
      <Row label="場所">{ledger.location}</Row>
      <Row label="時刻">{ledger.time}</Row>
      <Row label="居る人">{ledger.present.join("、")}</Row>
      <Row label="服装">
        <Pairs record={ledger.clothing} />
      </Row>
      <Row label="持ち物">
        <Pairs record={ledger.items} />
      </Row>
      <Row label="姿勢">{ledger.position}</Row>
      <div className="v2-scene-row v2-scene-row-block">
        <dt>直前のできごと</dt>
        <dd>{ledger.lastEvents.at(-1) || none}</dd>
      </div>
    </dl>
    <button type="button" className="v2-surface-btn v2-scene-wide" onClick={onEdit}>
      <TalkIcon name="edit" />
      <span>直す</span>
    </button>
  </>
);
