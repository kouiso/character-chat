// 「いまの場面を直す」の入力欄の形と、台帳との行き来。
import type { LedgerData } from "../lib/ledger";

export const EVENT_MAX_LENGTH = 200;

// 服は「なにを・どんなふうに」、持ち物は「なにを・どこに」。
export type PairRow = { what: string; detail: string };

export type LedgerDraft = {
  location: string;
  time: string;
  present: string;
  clothing: PairRow[];
  items: PairRow[];
  position: string;
  events: string[];
};

const toRows = (record: Record<string, string>): PairRow[] => {
  const rows = Object.entries(record).map(([what, detail]) => ({ what, detail }));
  return rows.length > 0 ? rows : [{ what: "", detail: "" }];
};

export const toDraft = (ledger: LedgerData): LedgerDraft => ({
  location: ledger.location ?? "",
  time: ledger.time ?? "",
  present: ledger.present.join("、"),
  clothing: toRows(ledger.clothing),
  items: toRows(ledger.items),
  position: ledger.position ?? "",
  events: ledger.lastEvents.length > 0 ? [...ledger.lastEvents] : [""],
});

export const isBlankRow = (row: PairRow): boolean => !row.what.trim() && !row.detail.trim();

// 「どんなふうに」だけ入った行は、何のことか決まらないので保存できない。
export const lacksWhat = (row: PairRow): boolean => !row.what.trim() && !isBlankRow(row);

// 同じ名前の行は台帳では 1 つになる。片方を黙って消さないようにつなぐ。
const toRecord = (rows: readonly PairRow[]): Record<string, string> => {
  const merged = new Map<string, string>();
  for (const row of rows) {
    const what = row.what.trim();
    if (!what) continue;
    const before = merged.get(what);
    merged.set(what, [before, row.detail.trim()].filter(Boolean).join("、"));
  }
  return Object.fromEntries(merged);
};

export const fromDraft = (draft: LedgerDraft, phase: LedgerData["phase"]): LedgerData => ({
  phase,
  location: draft.location.trim() || null,
  time: draft.time.trim() || null,
  present: draft.present
    .split(/[、,]/)
    .map((name) => name.trim())
    .filter(Boolean),
  clothing: toRecord(draft.clothing),
  items: toRecord(draft.items),
  position: draft.position.trim() || null,
  lastEvents: draft.events.map((event) => event.trim()).filter(Boolean),
});
