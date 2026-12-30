// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FakeProactiveStorage } from "../test/proactive-notification-fixture";

import { ProactiveScheduler } from "./proactive-scheduler";

import type * as DailyPost from "./daily-post";
import type { ProactiveAlarm, ProactiveNotificationSink } from "./proactive-notification-store";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    ctx: unknown;
    env: unknown;
    constructor(ctx: unknown, env: unknown) {
      this.ctx = ctx;
      this.env = env;
    }
  },
}));

const daily = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("./daily-post", async (importOriginal) => ({
  ...(await importOriginal<typeof DailyPost>()),
  runDailyPosts: daily,
}));

const settings = (over: Record<string, unknown> = {}) => ({
  enabled: true,
  dailyLimit: 2,
  idleMinutes: 60,
  quietHours: null,
  ...over,
});

const call = (scheduler: ProactiveScheduler, path: string, init: RequestInit = {}) =>
  scheduler.fetch(new Request(`https://proactive.internal${path}`, init));

const putSettings = (scheduler: ProactiveScheduler, characterId: string, body = settings()) =>
  call(scheduler, "/settings", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ characterId, settings: body }),
  });

const readSchedule = async (scheduler: ProactiveScheduler) => {
  const body: {
    schedule: { characterId: string; dueAt: number | null; trigger?: "idle" | "recall" }[];
  } = await (await call(scheduler, "/schedule")).json();
  return body.schedule;
};

describe("ProactiveScheduler DO", () => {
  let storage: FakeProactiveStorage;
  let now: Date;
  let notifications: (ProactiveAlarm & { idempotencyKey: string })[];
  let scheduler: ProactiveScheduler;

  beforeEach(() => {
    vi.useFakeTimers();
    now = new Date("2026-11-08T03:00:00.000Z");
    vi.setSystemTime(now);
    storage = new FakeProactiveStorage();
    notifications = [];
    const sink: ProactiveNotificationSink = {
      send: (n) => {
        notifications.push(n);
        return Promise.resolve();
      },
    };
    scheduler = new ProactiveScheduler(
      { storage } as unknown as DurableObjectState,
      {} as Cloudflare.Env,
      () => Promise.resolve(sink),
      () => new Date(now),
      () => Promise.resolve({} as DailyPost.DailyPostDeps),
    );
    daily.mockClear();
  });
  afterEach(() => vi.useRealTimers());

  it("設定を保存して読み返せる。予定表にも載る", async () => {
    expect((await putSettings(scheduler, "char-1")).status).toBe(200);
    const res = await call(scheduler, "/settings?characterId=char-1");
    expect(await res.json()).toEqual({ settings: settings() });
    const schedule = await readSchedule(scheduler);
    // RIT-198: idle と recall の2本がキャラごとに立つ。
    expect(schedule).toHaveLength(2);
    const idle = schedule.find((entry) => (entry.trigger ?? "idle") === "idle");
    expect(idle?.dueAt).toBe(now.getTime() + 60 * 60_000);
  });

  it("発言すると予定が後ろへずれる", async () => {
    await putSettings(scheduler, "char-1");
    now = new Date(now.getTime() + 30 * 60_000);
    await call(scheduler, "/activity", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ characterId: "char-1" }),
    });
    const schedule = await readSchedule(scheduler);
    const idle = schedule.find((entry) => (entry.trigger ?? "idle") === "idle");
    expect(idle?.dueAt).toBe(now.getTime() + 60 * 60_000);
  });

  it("OFF にしたら予定が消える", async () => {
    await putSettings(scheduler, "char-1");
    await call(scheduler, "/enabled", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ characterId: "char-1", enabled: false }),
    });
    const schedule = await readSchedule(scheduler);
    expect(schedule.every((entry) => entry.dueAt === null)).toBe(true);
  });

  it("話しかけるを入にすると予定が立ち、切っても他の子は入のまま", async () => {
    const toggle = (characterId: string, enabled: boolean) =>
      call(scheduler, "/enabled", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ characterId, enabled }),
      });
    await toggle("char-1", true);
    await toggle("char-2", true);
    await toggle("char-1", false);
    expect(await (await call(scheduler, "/enabled")).json()).toEqual({
      enabled: { "char-1": false, "char-2": true },
    });
    const schedule = await readSchedule(scheduler);
    expect(schedule.some((entry) => entry.characterId === "char-2" && entry.dueAt !== null)).toBe(
      true,
    );
  });

  it("期限を迎えたら一言を送り、同じ alarm では二度送らん", async () => {
    await putSettings(scheduler, "char-1");
    now = new Date(now.getTime() + 61 * 60_000);
    await scheduler.alarm();
    expect(notifications).toHaveLength(1);
    await scheduler.alarm();
    // 二度目の alarm では次回予定が未来なので増えん。
    expect(notifications).toHaveLength(1);
    // 次回の期限を迎えたらもう一度送る。
    now = new Date(now.getTime() + 61 * 60_000);
    await scheduler.alarm();
    expect(notifications).toHaveLength(2);
    expect(notifications[0].idempotencyKey).not.toBe(notifications[1].idempotencyKey);
  });

  it("日またぎで上限が戻る", async () => {
    await putSettings(scheduler, "char-1", settings({ dailyLimit: 1 }));
    now = new Date(now.getTime() + 61 * 60_000);
    await scheduler.alarm();
    now = new Date(now.getTime() + 61 * 60_000);
    await scheduler.alarm();
    expect(notifications).toHaveLength(1);
    // 翌日(JST)を迎えたら再び送れる。
    now = new Date("2026-11-09T03:00:00.000Z");
    await scheduler.alarm();
    expect(notifications).toHaveLength(2);
  });

  const talk = (characterId: string) =>
    call(scheduler, "/activity", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ characterId }),
    });

  it("話した日の翌朝 3 時に 1 回だけ、つぶやきと日記の仕事が動く。話しかけが切でも動く", async () => {
    await talk("char-1");
    expect(storage.alarmAt).toBe(Date.parse("2026-11-09T03:00:00+09:00"));
    now = new Date("2026-11-09T03:00:00+09:00");
    await scheduler.alarm();
    await scheduler.alarm();
    expect(daily).toHaveBeenCalledTimes(1);
    expect(storage.alarmAt).toBeNull();
  });

  it("仕事の予定は、話しかけの組み直しや切では消えない。きょう話した分は次の朝に残る", async () => {
    await talk("char-1");
    const dailyAt = Date.parse("2026-11-09T03:00:00+09:00");
    await putSettings(scheduler, "char-1", settings({ idleMinutes: 24 * 60 }));
    expect(storage.alarmAt).toBe(dailyAt);
    await call(scheduler, "/enabled", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ characterId: "char-1", enabled: false }),
    });
    expect(storage.alarmAt).toBe(dailyAt);
    // 日付が変わってから話した分は、3 時の仕事の後に次の朝へ持ち越す
    now = new Date("2026-11-09T01:00:00+09:00");
    await talk("char-1");
    expect(storage.alarmAt).toBe(dailyAt);
    now = new Date(dailyAt);
    await scheduler.alarm();
    expect(storage.alarmAt).toBe(Date.parse("2026-11-10T03:00:00+09:00"));
  });
});
