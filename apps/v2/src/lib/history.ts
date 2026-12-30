// 履歴の画面の取得と日付の束ね方。日付と時刻は JST で揃える（束と時刻がずれないように）。
import { dayLabel } from "./day-label";

import type { HistoryHit, HistoryItem } from "../server/api-history";

const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

export const historyTime = (epochMs: number) => {
  const date = new Date(epochMs + JST_OFFSET_MS);
  return `${date.getUTCHours()}:${String(date.getUTCMinutes()).padStart(2, "0")}`;
};

export const groupByDay = (items: HistoryItem[], now: number) => {
  const days: { label: string; items: HistoryItem[] }[] = [];
  for (const item of items) {
    const label = dayLabel(item.updatedAt, now);
    const last = days.at(-1);
    if (last?.label === label) last.items.push(item);
    else days.push({ label, items: [item] });
  }
  return days;
};

export const matchesName = (item: HistoryItem, query: string) => {
  const needle = query.toLowerCase();
  return [item.names, item.title].some((value) => value.toLowerCase().includes(needle));
};

const get = async (url: string, signal?: AbortSignal): Promise<unknown> => {
  const response = await fetch(url, { signal, cache: "no-store" });
  if (!response.ok) throw new Error(`history ${response.status}`);
  return response.json();
};

export const fetchHistory = async (signal?: AbortSignal): Promise<HistoryItem[]> =>
  ((await get("/api/history", signal)) as { items: HistoryItem[] }).items;

export const searchHistory = async (query: string, signal?: AbortSignal): Promise<HistoryHit[]> =>
  ((await get(`/api/history?q=${encodeURIComponent(query)}`, signal)) as { hits: HistoryHit[] })
    .hits;
