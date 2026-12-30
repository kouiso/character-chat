// 板 TalkSettings の 15 状態を 1 件ずつ出す。
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { failed, offline, pending, stubApi } from "../test/api-stub";
import { describeBoard } from "../test/board";
import { renderAt } from "../test/render-at";
import { TalkSettingsScreen } from "./talk-settings-screen";

const settings = {
  enabled: true,
  dailyLimit: 3,
  idleMinutes: 180,
  quietHours: { startMinute: 1380, endMinute: 420 },
};
// 日本時間の 12:00 と 21:40
const NOW = Date.parse("2026-01-10T03:00:00Z");
const NEXT = Date.parse("2026-01-10T12:40:00Z");
const RIN = "霜月 鈴";
const LONG = "クラウディア・フォン・ローゼンベルク";

const voice = (voiceType: string) => ({
  voiceType,
  speedStep: 3,
  pitchStep: 3,
  intonationStep: 3,
  isDecided: true,
  updatedAt: 1,
});

const subscription = {
  toJSON: () => ({ endpoint: "https://push.invalid/1", keys: { p256dh: "p", auth: "a" } }),
};

// jsdom は通知の道具を持たないので、許可の状態ごと差し替える。
const stubPush = (permission: NotificationPermission) => {
  vi.stubGlobal(
    "Notification",
    Object.assign(() => {}, { permission, requestPermission: async () => permission }),
  );
  vi.stubGlobal("PushManager", () => {});
  Object.defineProperty(navigator, "serviceWorker", {
    configurable: true,
    value: {
      register: async () => ({ pushManager: { getSubscription: async () => subscription } }),
    },
  });
};

type Options = {
  name?: string;
  proactive?: unknown;
  put?: unknown;
  preference?: unknown;
  voiceType?: string;
  vapid?: unknown;
};

const open = async ({
  name = RIN,
  proactive = { settings, nextAt: NEXT },
  put = { ok: true },
  preference = { imageMix: true, imageFrequency: "normal" },
  voiceType = "calm",
  vapid = { publicKey: "AAAA" },
}: Options = {}) => {
  const fetchMock = stubApi([
    ["PUT /api/proactive/characters/a/settings", put],
    ["PUT /api/characters/a/preference", put],
    ["/proactive/characters/a/settings", proactive],
    ["/preference", preference],
    ["/voice", voice(voiceType)],
    ["/push/vapid-key", vapid],
    ["/push/subscriptions", { ok: true }],
    ["GET /api/settings", { notifyHideText: true }],
  ]);
  await renderAt(<TalkSettingsScreen characterId="a" characterName={name} />, "/settings-of-a", [
    "/characters/$id/voice",
    "/chat/$id",
    "/notifications",
  ]);
  return fetchMock;
};

const ready = () => screen.findByRole("switch", { name: /から話しかける$/ });
const toggle = async () => fireEvent.click(await ready());
const sentBodies = (fetchMock: ReturnType<typeof stubApi>) =>
  fetchMock.mock.calls.flatMap(([, init]) =>
    init?.method === "PUT" ? [JSON.parse(String(init.body))] : [],
  );

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "serviceWorker");
});

describeBoard("TalkSettings", {
  "ふだん（話しかけるが入っている時）": {
    show: async () => {
      stubPush("granted");
      await open();
      await screen.findByText("落ち着いた");
    },
  },
  話しかけるを切っている時: {
    show: async () => {
      await open({ proactive: { settings: { ...settings, enabled: false }, nextAt: null } });
      await ready();
    },
  },
  回数の行を押した時: {
    show: async () => {
      await open();
      fireEvent.click(await screen.findByRole("button", { name: /1 日に話しかける回数/ }));
      await screen.findByText("落ち着いた");
    },
  },
  "回数を 0 通にした時": {
    show: async () => {
      await open({ proactive: { settings: { ...settings, dailyLimit: 0 }, nextAt: NEXT } });
      await ready();
    },
  },
  画像を混ぜない時: {
    show: async () => {
      await open({ preference: { imageMix: false, imageFrequency: "normal" } });
      await ready();
      expect(screen.queryByRole("slider", { name: "画像の頻度" })).not.toBeInTheDocument();
    },
  },
  名前が長い時: {
    show: async () => {
      await open({ name: LONG, voiceType: "soft" });
      await screen.findByText("やわらかい");
    },
    // 板が切って描いた名前。画面では CSS が切る
    sample: ["クラウディア・フォン・ロー…との設定", "クラウディア・…から話しかける"],
  },
  読み込んでいる時: {
    show: async () => {
      await open({ proactive: pending });
    },
  },
  "はじめて入れた時（通知をまだ決めていない）": {
    show: async () => {
      stubPush("default");
      await open({ proactive: { settings: { ...settings, enabled: false }, nextAt: NEXT } });
      await screen.findByText("落ち着いた");
      await toggle();
      await screen.findByRole("alertdialog");
      await screen.findByText("きょう 21:40 ごろ");
    },
  },
  通知が止められている時: {
    show: async () => {
      stubPush("denied");
      await open();
      await screen.findByRole("button", { name: "もう一度" });
    },
  },
  通知を使えない時: {
    show: async () => {
      await open();
      await ready();
    },
  },
  静かな時間のはじめとおわりが同じ時: {
    show: async () => {
      const fetchMock = await open();
      fireEvent.change(await screen.findByLabelText("おわり"), { target: { value: "23:00" } });
      expect(sentBodies(fetchMock)).toEqual([]);
    },
  },
  オフラインの時: {
    show: async () => {
      await open({ put: offline });
      await toggle();
      await screen.findByText("オフラインです。");
    },
  },
  通知を送れない時: {
    show: async () => {
      stubPush("granted");
      await open({ vapid: failed(500) });
      await screen.findByText("いまは通知を送れません。");
    },
  },
  保存できなかった時: {
    show: async () => {
      await open({
        proactive: { settings: { ...settings, enabled: false }, nextAt: null },
        put: failed(500),
      });
      await toggle();
      await screen.findByRole("button", { name: "もう一度" });
      expect(await ready()).not.toBeChecked();
    },
  },
  読み込めなかった時: {
    show: async () => {
      await open({ proactive: failed(500) });
      await screen.findByRole("button", { name: "もう一度" });
    },
  },
});

describe("この子との設定の保存", () => {
  it("回数を増やすと設定を丸ごと送る", async () => {
    const fetchMock = await open();
    fireEvent.click(await screen.findByRole("button", { name: /1 日に話しかける回数/ }));
    fireEvent.click(screen.getByRole("button", { name: "増やす" }));
    await waitFor(() =>
      expect(sentBodies(fetchMock)).toEqual([{ settings: { ...settings, dailyLimit: 4 } }]),
    );
  });

  it("画像を切ると preference を送る", async () => {
    const fetchMock = await open();
    fireEvent.click(await screen.findByRole("switch", { name: "会話に画像を混ぜる" }));
    await waitFor(() =>
      expect(sentBodies(fetchMock)).toEqual([{ imageMix: false, imageFrequency: "normal" }]),
    );
  });

  it("失敗した後の「もう一度」は同じ値を 1 回だけ送り直す", async () => {
    const fetchMock = await open({ put: failed(500) });
    await toggle();
    fireEvent.click(await screen.findByRole("button", { name: "もう一度" }));
    await waitFor(() => expect(sentBodies(fetchMock)).toHaveLength(2));
    expect(sentBodies(fetchMock)[1]).toEqual({ settings: { ...settings, enabled: false } });
  });
});
