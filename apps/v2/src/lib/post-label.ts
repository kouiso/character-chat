// つぶやき・日記の日時の見せ方（板 CAST の暦: きょう・きのう、1 週間以内は曜日、前は日付）。
import { jstDateKey, jstDayStartMs } from "../server/jst-date";

const WEEKDAYS = ["日曜", "月曜", "火曜", "水曜", "木曜", "金曜", "土曜"] as const;
const DAY_MS = 86_400_000;

const dayParts = (day: string) => {
  const [year, month, date] = day.split("-").map(Number);
  return { month, date, weekday: WEEKDAYS[new Date(Date.UTC(year, month - 1, date)).getUTCDay()] };
};

export const clockLabel = (at: number): string => {
  const minutes = Math.floor((at - jstDayStartMs(at)) / 60_000);
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`;
};

export const postTimeLabel = (at: number, now: number = Date.now()): string => {
  const daysAgo = Math.round((jstDayStartMs(now) - jstDayStartMs(at)) / DAY_MS);
  const { month, date, weekday } = dayParts(jstDateKey(at));
  const day =
    daysAgo === 0
      ? "きょう"
      : daysAgo === 1
        ? "きのう"
        : daysAgo <= 6
          ? weekday
          : `${month}月${date}日`;
  return `${day} ${clockLabel(at)}`;
};

// 日記の見出しだけは暦の日付のまま出す
export const diaryDayLabel = (day: string): string => {
  const { month, date, weekday } = dayParts(day);
  return `${month}月${date}日 ${weekday}`;
};
