// 板 TalkSettings の 15 状態を 1 件ずつ出す。
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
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
  // 画像の保存だけ別の返事にしたい時に使う
  preferencePut?: unknown;
  preference?: unknown;
  voiceType?: string;
  vapid?: unknown;
};

const open = async ({
  name = RIN,
  proactive = { settings, nextAt: NEXT },
  put = { ok: true },
  preferencePut = put,
  preference = { imageMix: true, imageFrequency: "normal" },
  voiceType = "calm",
  vapid = { publicKey: "AAAA" },
}: Options = {}) => {
  const fetchMock = stubApi([
    ["PUT /api/proactive/characters/a/settings", put],
    ["PUT /api/characters/a/preference", preferencePut],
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

const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));
const openCountSheet = async () =>
  fireEvent.click(await screen.findByRole("button", { name: /^1 日に話しかける回数/ }));
const stepButton = (name: "減らす" | "増やす") =>
  screen.queryByRole("button", { name, hidden: true });
const pressStep = (name: "減らす" | "増やす") =>
  fireEvent.click(screen.getByRole("button", { name, hidden: true }));
const toggleImage = async () =>
  fireEvent.click(await screen.findByRole("switch", { name: "会話に画像を混ぜる" }));
const SAVE_FAILED = "保存できませんでした。前の設定のままです。";
// 1 回目だけ失敗し、次からは成功する返事
const failOnce = () => {
  let count = 0;
  return () => {
    count += 1;
    return count === 1 ? Response.json({}, { status: 500 }) : Response.json({ ok: true });
  };
};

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

// 板の説明は設定が会話の画像に効く前提の文。効くまでは画面が違う文を出すので、比べる対象から外す (#535)
const IMAGE_NOTE = "切ると、ことばだけになります。";

describeBoard("TalkSettings", {
  "ふだん（話しかけるが入っている時）": {
    show: async () => {
      stubPush("granted");
      await open();
      await screen.findByText("落ち着いた");
    },
    sample: [IMAGE_NOTE],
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
      screen.getByText("今は設定を保存するだけで、会話の画像は変わりません。");
    },
    sample: [IMAGE_NOTE],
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
      const end = await screen.findByLabelText("おわり");
      fireEvent.change(end, { target: { value: "23:00" } });
      await screen.findByText("はじめとおわりは、別の時刻にしてください。");
      // 送信は非同期なので、少し待ってから送っていない事を確かめる。
      await settle();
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

describe("保存に失敗した後の操作", () => {
  it("画像の保存が 500 でも、回数の行を押すと開く", async () => {
    await open({ preferencePut: failed(500) });
    await toggleImage();
    await screen.findByText(SAVE_FAILED);
    await openCountSheet();
    expect(stepButton("増やす")).not.toBeNull();
  });

  it("回数の保存が 500 の後に「もう一度」が成功しても、シートは閉じたまま", async () => {
    const fetchMock = await open({ put: failOnce() });
    await openCountSheet();
    pressStep("増やす");
    await screen.findByText(SAVE_FAILED);
    expect(stepButton("増やす")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "もう一度" }));
    await waitFor(() => expect(sentBodies(fetchMock)).toHaveLength(2));
    await settle();
    expect(stepButton("増やす")).toBeNull();
  });

  it.each([/^1 日に話しかける回数/, /^話してから待つ時間/])(
    "保存が 500 で知らせが出た後も、%s の行を押すと開く",
    async (row) => {
      await open({ put: failed(500) });
      const pressRow = async () =>
        fireEvent.click(await screen.findByRole("button", { name: row }));
      await pressRow();
      pressStep("増やす");
      await screen.findByText(SAVE_FAILED);
      expect(stepButton("増やす")).toBeNull();
      await pressRow();
      expect(stepButton("増やす")).not.toBeNull();
    },
  );

  it("2 つの欄が続けて失敗したら、知らせは両方に残る", async () => {
    await open({ put: failed(500) });
    await toggle();
    await screen.findByText(SAVE_FAILED);
    await toggleImage();
    await waitFor(() => expect(screen.getAllByText(SAVE_FAILED)).toHaveLength(2));
  });

  it("2 つの欄がオフラインなら札は 1 枚で、「もう一度」は両方を送り直す", async () => {
    const fetchMock = await open({ put: offline });
    await toggle();
    await screen.findByText("オフラインです。");
    await toggleImage();
    await settle();
    expect(screen.getAllByText("オフラインです。")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "もう一度" }));
    await waitFor(() => expect(sentBodies(fetchMock)).toHaveLength(4));
    expect(sentBodies(fetchMock).slice(2)).toEqual(
      expect.arrayContaining([
        { settings: { ...settings, enabled: false } },
        { imageMix: false, imageFrequency: "normal" },
      ]),
    );
  });
});

describe("通知の許可を聞く時機", () => {
  const off = { settings: { ...settings, enabled: false }, nextAt: null };
  const openOff = async (put: unknown) => {
    stubPush("default");
    await open({ proactive: off, put });
    await toggle();
  };

  it("保存が返るまでは聞かない", async () => {
    await openOff(pending);
    await settle();
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("保存に失敗した時は聞かず、「もう一度」が成功してから聞く", async () => {
    await openOff(failOnce());
    await screen.findByText(SAVE_FAILED);
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "もう一度" }));
    expect(await screen.findByRole("alertdialog")).toBeInTheDocument();
  });

  it("返る前に切った時は聞かない", async () => {
    // 1 回目の返事を握っておき、切った後で返す
    let resolve: (response: Response) => void = () => {};
    const first = new Promise<Response>((done) => {
      resolve = done;
    });
    let count = 0;
    await openOff(() => {
      count += 1;
      return count === 1 ? first : Response.json({ ok: true });
    });
    await toggle();
    await act(async () => resolve(Response.json({ ok: true })));
    await settle();
    expect(count).toBe(2);
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });
});

describe("通知を許可済みの時の購読", () => {
  const turnOn = async (put: unknown) => {
    stubPush("granted");
    const fetchMock = await open({
      proactive: { settings: { ...settings, enabled: false }, nextAt: null },
      put,
    });
    // 切→入と操作する。読み込み時は切なので、ここまで購読は送らない。
    await toggle();
    await settle();
    return fetchMock;
  };
  const subscriptionPosts = (fetchMock: ReturnType<typeof stubApi>) =>
    fetchMock.mock.calls.filter(
      ([url, init]) => String(url).includes("/push/subscriptions") && init?.method === "POST",
    );

  it("話しかけを入れた保存が成功したら、購読を送る", async () => {
    const fetchMock = await turnOn({ ok: true });
    await waitFor(() => expect(subscriptionPosts(fetchMock)).toHaveLength(1));
  });

  it("話しかけを入れた保存が失敗したら、購読を送らない", async () => {
    const fetchMock = await turnOn(failed(500));
    await screen.findByText(SAVE_FAILED);
    expect(subscriptionPosts(fetchMock)).toEqual([]);
  });
});

describe("回数の端と静かな時間", () => {
  it.each([
    [0, "減らす", "増やす", 1],
    [24, "増やす", "減らす", 23],
  ] as const)("回数が %i の時に「%s」は送らない", async (dailyLimit, blocked, allowed, sent) => {
    const fetchMock = await open({ proactive: { settings: { ...settings, dailyLimit } } });
    await openCountSheet();
    pressStep(blocked);
    pressStep(allowed);
    await settle();
    expect(sentBodies(fetchMock)).toEqual([{ settings: { ...settings, dailyLimit: sent } }]);
  });

  it("静かな時間を正しい値に変えると設定を丸ごと送る", async () => {
    const fetchMock = await open();
    fireEvent.change(await screen.findByLabelText("おわり"), { target: { value: "06:30" } });
    await waitFor(() =>
      expect(sentBodies(fetchMock)).toEqual([
        { settings: { ...settings, quietHours: { startMinute: 1380, endMinute: 390 } } },
      ]),
    );
  });

  it("減らす・増やすは板と同じ 18px の線の絵", async () => {
    await open();
    await openCountSheet();
    for (const [name, paths] of [
      ["減らす", ["M5 12h14"]],
      ["増やす", ["M12 5v14", "M5 12h14"]],
    ] as const) {
      const svg = stepButton(name)?.querySelector("svg");
      expect(svg).toHaveAttribute("width", "18");
      expect(svg).toHaveAttribute("stroke-width", "2");
      expect([...(svg?.querySelectorAll("path") ?? [])].map((p) => p.getAttribute("d"))).toEqual(
        paths,
      );
      expect(stepButton(name)).toHaveTextContent(/^$/);
    }
  });
});
