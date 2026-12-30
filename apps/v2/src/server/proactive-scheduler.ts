import { DurableObject } from "cloudflare:workers";
import { describeError } from "@v2/db";
import { z } from "zod";

import { proactiveSlotStorage, readAlarmSlot, setAlarmSlot } from "./alarm-slot";
import { createEnvDailyPost, nextDailyPostAt, runDailyPosts } from "./daily-post";
import { LOCAL_USER_ID } from "./identity";
import { jstDayStartMs } from "./jst-date";
import { reportFailure } from "./log";
import { DEFAULT_PROACTIVE_SETTINGS } from "./proactive-notification-policy";
import { ProactiveNotificationStore } from "./proactive-notification-store";
import { createEnvProactiveSink } from "./proactive-sink";

const SettingsBody = z.object({
  characterId: z.string().min(1).max(128),
  settings: z.object({
    enabled: z.boolean(),
    dailyLimit: z.number().int().min(0).max(24),
    idleMinutes: z
      .number()
      .int()
      .min(1)
      .max(24 * 60),
    quietHours: z
      .object({
        startMinute: z.number().int().min(0).max(1439),
        endMinute: z.number().int().min(0).max(1439),
      })
      .nullable(),
  }),
});
const ActivityBody = z.object({ characterId: z.string().min(1).max(128) });
const EnabledBody = z.object({
  characterId: z.string().min(1).max(128),
  enabled: z.boolean(),
});

// その子と話した日の翌朝に 1 回だけ起きるための、最後に話した時刻。話しかけの入切とは別に持つ。
const DAILY_ACTIVITY_KEY = "daily:activity";

const json = (status: number, body: Record<string, unknown>): Response =>
  Response.json(body, { status });

export class ProactiveScheduler extends DurableObject<Cloudflare.Env> {
  private readonly store: ProactiveNotificationStore;
  private readonly sinkFactory: typeof createEnvProactiveSink;
  private readonly dailyFactory: typeof createEnvDailyPost;
  private readonly clock: () => Date;

  constructor(
    ctx: DurableObjectState,
    env: Cloudflare.Env,
    sinkFactory: typeof createEnvProactiveSink = createEnvProactiveSink,
    clock?: () => Date,
    dailyFactory: typeof createEnvDailyPost = createEnvDailyPost,
  ) {
    super(ctx, env);
    this.store = new ProactiveNotificationStore({
      recipientId: LOCAL_USER_ID,
      storage: proactiveSlotStorage(ctx.storage),
      clock,
    });
    this.sinkFactory = sinkFactory;
    this.dailyFactory = dailyFactory;
    this.clock = clock ?? (() => new Date());
  }

  private async runProactive(): Promise<void> {
    // alarm は何発来ても store 側の予約で二重送信は起きん。
    await this.store.runAlarm(
      await this.sinkFactory(this.env as unknown as Parameters<typeof createEnvProactiveSink>[0]),
    );
  }

  private async runDaily(): Promise<void> {
    const now = this.clock().getTime();
    const due = await this.ctx.storage.transaction((tx) => readAlarmSlot(tx, "daily"));
    if (due === null || due > now) return;
    try {
      await runDailyPosts(
        await this.dailyFactory(this.env as unknown as Parameters<typeof createEnvDailyPost>[0]),
      );
    } catch (error) {
      reportFailure(this.env, {
        event: "daily_post_failed",
        level: "error",
        reason: describeError(error),
      });
    }
    // 失敗しても過ぎた時刻を残さない。残すと alarm が鳴り続ける
    await this.ctx.storage.transaction(async (tx) => {
      const lastTalk = await tx.get<number>(DAILY_ACTIVITY_KEY);
      const talkedToday = lastTalk !== undefined && lastTalk >= jstDayStartMs(now);
      await setAlarmSlot(tx, "daily", talkedToday ? nextDailyPostAt(now) : null);
    });
  }

  async alarm(): Promise<void> {
    // 話しかけが失敗しても、ほかの仕事は動かしてから投げ直す
    try {
      await this.runProactive();
    } finally {
      await this.runDaily();
    }
  }

  private async reserveDaily(): Promise<void> {
    const now = this.clock().getTime();
    await this.ctx.storage.transaction(async (tx) => {
      await tx.put(DAILY_ACTIVITY_KEY, now);
      // きのう話した分の予定が残っている時は、そのまま待つ
      if ((await readAlarmSlot(tx, "daily")) === null)
        await setAlarmSlot(tx, "daily", nextDailyPostAt(now));
    });
  }

  private async putSettings(request: Request): Promise<Response> {
    const parsed = SettingsBody.safeParse(await request.json());
    if (!parsed.success) return json(400, { message: "invalid settings" });
    await this.store.configureCharacter(parsed.data.characterId, parsed.data.settings);
    return json(200, { ok: true });
  }

  private async getSettings(url: URL): Promise<Response> {
    const characterId = url.searchParams.get("characterId") ?? "";
    const settings = await this.store.getCharacterSettings(characterId);
    return json(200, { settings: settings ?? null });
  }

  private async postEnabled(request: Request): Promise<Response> {
    const parsed = EnabledBody.safeParse(await request.json());
    if (!parsed.success) return json(400, { message: "invalid enabled" });
    // 未設定の子を入れた時は TalkSettings 板の既定で設定ごと立てる。
    // 印だけだと予定が無くて一向に届かん（正直な入切りにするため）。
    const existing = await this.store.getCharacterSettings(parsed.data.characterId);
    if (parsed.data.enabled && !existing)
      await this.store.configureCharacter(parsed.data.characterId, DEFAULT_PROACTIVE_SETTINGS);
    else await this.store.setCharacterEnabled(parsed.data.characterId, parsed.data.enabled);
    return json(200, { ok: true });
  }

  private async postActivity(request: Request): Promise<Response> {
    const parsed = ActivityBody.safeParse(await request.json());
    if (!parsed.success) return json(400, { message: "invalid activity" });
    await this.store.recordActivity(parsed.data.characterId);
    await this.reserveDaily();
    return json(200, { ok: true });
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const routes: Record<string, () => Promise<Response>> = {
      "PUT /settings": () => this.putSettings(request),
      "GET /settings": () => this.getSettings(url),
      // 「話しかけてくる子」の一覧。enabled 印だけをまとめて返す。
      "GET /enabled": async () => json(200, { enabled: await this.store.listEnabled() }),
      "POST /enabled": () => this.postEnabled(request),
      "POST /activity": () => this.postActivity(request),
      "GET /schedule": async () => json(200, { schedule: await this.store.getSchedule() }),
    };
    const route = routes[`${request.method} ${url.pathname}`];
    if (!route) return new Response(null, { status: 404 });
    try {
      return await route();
    } catch (error) {
      return json(500, {
        message: error instanceof Error ? error.name : "proactive error",
      });
    }
  }
}
