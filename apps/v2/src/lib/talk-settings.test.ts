import { describe, expect, it } from "vitest";

import { nextAtLabel, stepIdle } from "./talk-settings";

describe("stepIdle", () => {
  it.each([
    [30, -1, 30],
    [30, 1, 60],
    [1440, 1, 1440],
    [1440, -1, 720],
    [90, -1, 60],
    [90, 1, 120],
  ] as const)("%i 分から %i へ動かすと %i 分", (minutes, direction, expected) => {
    expect(stepIdle(minutes, direction)).toBe(expected);
  });
});

describe("nextAtLabel", () => {
  it.each([
    // UTC では同じ日でも、日本では 0 時をまたぐ
    ["2026-01-10T14:50:00Z", "2026-01-10T15:10:00Z", "あした 0:10 ごろ"],
    // UTC では日が違っても、日本では同じ日
    ["2026-01-10T23:50:00Z", "2026-01-11T00:10:00Z", "きょう 9:10 ごろ"],
    ["2026-01-10T14:50:00Z", "2026-01-11T15:10:00Z", "1月12日 0:10 ごろ"],
  ])("いま %s、予定 %s は %s", (now, dueAt, expected) => {
    expect(nextAtLabel(Date.parse(dueAt), Date.parse(now))).toBe(expected);
  });
});
