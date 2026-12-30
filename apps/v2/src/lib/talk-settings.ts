// この子との設定の API の口と、値の見せ方（#319）。
import { z } from "zod";

import { jstDateKey } from "../server/jst-date";

const settingsSchema = z.object({
  enabled: z.boolean(),
  dailyLimit: z.number(),
  idleMinutes: z.number(),
  quietHours: z.object({ startMinute: z.number(), endMinute: z.number() }).nullable(),
});
export type ProactiveSettings = z.infer<typeof settingsSchema>;

const proactiveSchema = z.object({
  settings: settingsSchema.nullable(),
  nextAt: z.number().nullish(),
});

const preferenceSchema = z.object({
  imageMix: z.boolean(),
  imageFrequency: z.enum(["low", "normal", "high"]),
});
export type ImagePreference = z.infer<typeof preferenceSchema>;

const notifySchema = z.object({ notifyHideText: z.boolean() });

const characterPath = (characterId: string) => encodeURIComponent(characterId);
const proactiveUrl = (characterId: string) =>
  `/api/proactive/characters/${characterPath(characterId)}/settings`;
const preferenceUrl = (characterId: string) =>
  `/api/characters/${characterPath(characterId)}/preference`;

const readJson = async (url: string): Promise<unknown> => {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`read ${res.status}`);
  return res.json();
};

export const getProactive = async (characterId: string) =>
  proactiveSchema.parse(await readJson(proactiveUrl(characterId)));

export const getPreference = async (characterId: string) =>
  preferenceSchema.parse(await readJson(preferenceUrl(characterId)));

// 「通知の文を隠す」。読めない時は既定（隠す）とみなす。
export const getHideText = async (): Promise<boolean> => {
  try {
    return notifySchema.parse(await readJson("/api/settings")).notifyHideText;
  } catch {
    return true;
  }
};

export type SaveResult = "saved" | "failed" | "offline";

const put = async (url: string, body: unknown): Promise<SaveResult> => {
  try {
    const res = await fetch(url, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return res.ok ? "saved" : "failed";
  } catch {
    // fetch が投げるのは通信が届かない時だけ
    return "offline";
  }
};

export const putProactive = (characterId: string, settings: ProactiveSettings) =>
  put(proactiveUrl(characterId), { settings });

export const putPreference = (characterId: string, preference: ImagePreference) =>
  put(preferenceUrl(characterId), preference);

// 静かな時間も予定の時刻も、話しかけの仕組みに合わせて日本時間で見せる。
const JAPAN_OFFSET_MS = 9 * 60 * 60_000;
const DAY_MS = 24 * 60 * 60_000;

export const clockLabel = (minute: number): string =>
  `${Math.floor(minute / 60)}:${String(minute % 60).padStart(2, "0")}`;

export const timeInputValue = (minute: number): string => clockLabel(minute).padStart(5, "0");

export const minuteOfTimeInput = (value: string): number | null => {
  const matched = /^(\d{2}):(\d{2})/.exec(value);
  return matched ? Number(matched[1]) * 60 + Number(matched[2]) : null;
};

export const nextAtLabel = (dueAt: number, now = Date.now()): string => {
  const local = new Date(dueAt + JAPAN_OFFSET_MS);
  const time = clockLabel(local.getUTCHours() * 60 + local.getUTCMinutes());
  const key = jstDateKey(dueAt);
  if (key === jstDateKey(now)) return `きょう ${time} ごろ`;
  if (key === jstDateKey(now + DAY_MS)) return `あした ${time} ごろ`;
  return `${local.getUTCMonth() + 1}月${local.getUTCDate()}日 ${time} ごろ`;
};

export const idleLabel = (minutes: number): string =>
  minutes % 60 === 0 ? `${minutes / 60} 時間` : `${minutes} 分`;

const IDLE_STEPS = [30, 60, 120, 180, 240, 360, 480, 720, 1440];

// 刻みに無い値（ほかの口で入れた値）からも、隣の刻みへ動けるようにする。
export const stepIdle = (minutes: number, direction: 1 | -1): number =>
  (direction === 1
    ? IDLE_STEPS.find((step) => step > minutes)
    : IDLE_STEPS.findLast((step) => step < minutes)) ?? minutes;
