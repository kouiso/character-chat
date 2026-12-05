// RIT-199: セーフモード設定の確かめ — 既定 OFF・set/read の往復・upsert・
// API GET/PUT・他ユーザーへの非波及を実 D1 で見る。
// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { openLocalD1, type LocalD1 } from "../../../../packages/db/src/test/local-d1";

const platform = vi.hoisted(() => ({ env: {} as Record<string, unknown> }));
vi.mock("./platform", () => ({ getPlatform: async () => platform }));

const { handleSettingsReadRequest, handleSettingsWriteRequest } = await import("./api-settings");
const {
  CHAT_MODES,
  CHAT_STYLES,
  readChatMode,
  readChatStyle,
  readNarrationPov,
  readReplyStyle,
  readHandedness,
  readNotificationSettings,
  readSafeMode,
  readUserPersona,
  readUserSettingsCore,
  readVoiceAutoplay,
  setChatMode,
  setChatStyle,
  setNarrationPov,
  setReplyStyle,
  setHandedness,
  setSafeMode,
  setUserPersona,
  setVoiceAutoplay,
} = await import("./user-settings");

let local: LocalD1;
const T0 = Date.UTC(2026, 10, 10, 0, 0, 0);

// 列欠落だけを起こす最小の D1 偽物。実 D1 では migration 後の列を落とせないため、
// DB エラーの文言分岐だけをここで固定する。使わん経路も型へ合わせて全部同じ失敗にする。
const throwingD1 = (message: string): D1Database => {
  const fail = (): never => {
    throw new Error(message);
  };
  const statement: D1PreparedStatement = {
    bind: () => statement,
    first: async () => fail(),
    run: async () => fail(),
    all: async () => fail(),
    raw: async () => fail(),
  };
  return {
    prepare: () => statement,
    batch: async () => fail(),
    exec: async () => fail(),
    withSession: () => fail(),
    dump: async () => fail(),
  };
};

beforeAll(async () => {
  local = await openLocalD1();
  platform.env = { DB: local.d1 };
}, 60_000);

afterAll(async () => {
  await local?.dispose();
});

describe("readSafeMode / setSafeMode", () => {
  it("行が無いユーザーは既定で OFF", async () => {
    expect(await readSafeMode(local.d1, `u-${crypto.randomUUID()}`)).toBe(false);
  });

  it("ON/OFF を往復でき、書き込みは冪等に upsert される", async () => {
    const userId = `u-${crypto.randomUUID()}`;
    await setSafeMode(local.d1, userId, true, T0);
    expect(await readSafeMode(local.d1, userId)).toBe(true);
    // 再書き込みも行が増えず値だけ更新される。
    await setSafeMode(local.d1, userId, false, T0 + 1000);
    expect(await readSafeMode(local.d1, userId)).toBe(false);
    const count = await local.d1
      .prepare("SELECT COUNT(*) AS n, MAX(updated_at) AS m FROM v2_user_settings WHERE user_id = ?")
      .bind(userId)
      .first<{ n: number; m: number }>();
    expect(count?.n).toBe(1);
    expect(count?.m).toBe(T0 + 1000);
  });

  it("他ユーザーの設定には影響しない", async () => {
    const a = `u-${crypto.randomUUID()}`;
    const b = `u-${crypto.randomUUID()}`;
    await setSafeMode(local.d1, a, true, T0);
    expect(await readSafeMode(local.d1, b)).toBe(false);
  });
});

// RIT-205: チャットモード設定。
describe("readChatMode / setChatMode", () => {
  it("行が無いユーザーは既定で standard", async () => {
    expect(await readChatMode(local.d1, `u-${crypto.randomUUID()}`)).toBe("standard");
  });

  it("mode を往復でき、safe_mode を上書きせん", async () => {
    const userId = `u-${crypto.randomUUID()}`;
    await setSafeMode(local.d1, userId, true, T0);
    await setChatMode(local.d1, userId, "light", T0 + 1);
    expect(await readChatMode(local.d1, userId)).toBe("light");
    expect(await readSafeMode(local.d1, userId)).toBe(true);
    await setChatMode(local.d1, userId, "quality", T0 + 2);
    expect(await readChatMode(local.d1, userId)).toBe("quality");
  });
});

// RIT-211: ボイス自動再生設定。
describe("readVoiceAutoplay / setVoiceAutoplay", () => {
  it("行が無いユーザーは既定で OFF、往復できる", async () => {
    const userId = `u-${crypto.randomUUID()}`;
    expect(await readVoiceAutoplay(local.d1, userId)).toBe(false);
    await setVoiceAutoplay(local.d1, userId, true, T0);
    expect(await readVoiceAutoplay(local.d1, userId)).toBe(true);
    await setVoiceAutoplay(local.d1, userId, false, T0 + 1);
    expect(await readVoiceAutoplay(local.d1, userId)).toBe(false);
  });
});

// RIT-203: 文体スタイル設定。
describe("readChatStyle / setChatStyle", () => {
  it("行が無いユーザーは既定で balanced", async () => {
    expect(await readChatStyle(local.d1, `u-${crypto.randomUUID()}`)).toBe("balanced");
  });

  it("style を往復でき、safe_mode・chat_mode を上書きせん", async () => {
    const userId = `u-${crypto.randomUUID()}`;
    await setSafeMode(local.d1, userId, true, T0);
    await setChatMode(local.d1, userId, "light", T0 + 1);
    await setChatStyle(local.d1, userId, "prose", T0 + 2);
    expect(await readChatStyle(local.d1, userId)).toBe("prose");
    expect(await readSafeMode(local.d1, userId)).toBe(true);
    expect(await readChatMode(local.d1, userId)).toBe("light");
    await setChatStyle(local.d1, userId, "dialogue", T0 + 3);
    expect(await readChatStyle(local.d1, userId)).toBe("dialogue");
  });
});

// #347: 語りの視点。
describe("readNarrationPov / setNarrationPov", () => {
  it("行が無いユーザーは既定で first", async () => {
    expect(await readNarrationPov(local.d1, `u-${crypto.randomUUID()}`)).toBe("first");
  });

  it("往復でき、文体など他の列を上書きせん", async () => {
    const userId = `u-${crypto.randomUUID()}`;
    await setChatStyle(local.d1, userId, "prose", T0);
    await setNarrationPov(local.d1, userId, "third", T0 + 1);
    expect(await readNarrationPov(local.d1, userId)).toBe("third");
    expect(await readChatStyle(local.d1, userId)).toBe("prose");
    await setNarrationPov(local.d1, userId, "second", T0 + 2);
    expect(await readNarrationPov(local.d1, userId)).toBe("second");
  });

  it("narration_pov 列の無い DB では first へ倒す（migration 適用前の公開窓）", async () => {
    expect(
      await readNarrationPov(throwingD1("D1_ERROR: no such column: narration_pov"), "local"),
    ).toBe("first");
  });
});

// #408: 返答スタイル。
describe("readReplyStyle / setReplyStyle", () => {
  it("行が無いユーザーは既定で normal", async () => {
    expect(await readReplyStyle(local.d1, `u-${crypto.randomUUID()}`)).toBe("normal");
  });

  it("往復でき、他の設定列を上書きしない", async () => {
    const userId = `u-${crypto.randomUUID()}`;
    await setChatStyle(local.d1, userId, "prose", T0);
    await setReplyStyle(local.d1, userId, "choices", T0 + 1);
    expect(await readReplyStyle(local.d1, userId)).toBe("choices");
    expect(await readChatStyle(local.d1, userId)).toBe("prose");
    await setReplyStyle(local.d1, userId, "normal", T0 + 2);
    expect(await readReplyStyle(local.d1, userId)).toBe("normal");
  });

  it("migration の列既定値は normal（#408）", async () => {
    const userId = `u-${crypto.randomUUID()}`;
    await setChatStyle(local.d1, userId, "prose", T0);
    const row = await local.d1
      .prepare("SELECT reply_style FROM v2_user_settings WHERE user_id = ?")
      .bind(userId)
      .first<{ reply_style: string }>();
    expect(row?.reply_style).toBe("normal");
  });

  it("基本設定の読み出しは replyStyle を返す（#408）", async () => {
    const userId = `u-${crypto.randomUUID()}`;
    await setReplyStyle(local.d1, userId, "choices", T0);
    expect(await readUserSettingsCore(local.d1, userId)).toMatchObject({ replyStyle: "choices" });
  });

  it("保存値が不正なら normal へ倒す（#408）", async () => {
    const userId = `u-${crypto.randomUUID()}`;
    await local.d1
      .prepare("INSERT INTO v2_user_settings (user_id, reply_style, updated_at) VALUES (?, ?, ?)")
      .bind(userId, "bad", T0)
      .run();
    expect(await readReplyStyle(local.d1, userId)).toBe("normal");
  });

  it("reply_style 列の無い DB では normal へ倒す（migration 適用前の公開窓）", async () => {
    expect(await readReplyStyle(throwingD1("D1_ERROR: no such column: reply_style"), "local")).toBe(
      "normal",
    );
  });

  it("reply_style 以外の列欠落や無関係なエラーは隠さない（#408）", async () => {
    await expect(
      readReplyStyle(throwingD1("D1_ERROR: no such column: narration_pov"), "local"),
    ).rejects.toThrow("narration_pov");
    await expect(
      readReplyStyle(throwingD1("D1_ERROR: database is locked"), "local"),
    ).rejects.toThrow("database is locked");
  });
});

// #408: 返答スタイル。
describe("readReplyStyle / setReplyStyle", () => {
  it("行が無いユーザーは既定で normal", async () => {
    expect(await readReplyStyle(local.d1, `u-${crypto.randomUUID()}`)).toBe("normal");
  });

  it("往復でき、視点など他の列を上書きせん", async () => {
    const userId = `u-${crypto.randomUUID()}`;
    await setNarrationPov(local.d1, userId, "third", T0);
    await setReplyStyle(local.d1, userId, "choices", T0 + 1);
    expect(await readReplyStyle(local.d1, userId)).toBe("choices");
    expect(await readNarrationPov(local.d1, userId)).toBe("third");
    await setReplyStyle(local.d1, userId, "normal", T0 + 2);
    expect(await readReplyStyle(local.d1, userId)).toBe("normal");
  });

  it("reply_style 列の無い DB では normal へ倒す（migration 適用前の公開窓）", async () => {
    const missingColumnD1 = {
      prepare: () => ({
        bind: () => ({
          first: async () => {
            throw new Error("D1_ERROR: no such column: reply_style");
          },
        }),
      }),
    } as unknown as D1Database;
    expect(await readReplyStyle(missingColumnD1, "local")).toBe("normal");
  });

  it("列の欠落以外のエラーは隠さず投げる", async () => {
    const brokenD1 = {
      prepare: () => ({
        bind: () => ({
          first: async () => {
            throw new Error("D1_ERROR: database is locked");
          },
        }),
      }),
    } as unknown as D1Database;
    await expect(readReplyStyle(brokenD1, "local")).rejects.toThrow("locked");
  });

  it("別の列が無いエラーは normal に倒さず投げる", async () => {
    const otherColumnD1 = {
      prepare: () => ({
        bind: () => ({
          first: async () => {
            throw new Error("D1_ERROR: no such column: user_id");
          },
        }),
      }),
    } as unknown as D1Database;
    await expect(readReplyStyle(otherColumnD1, "local")).rejects.toThrow("user_id");
  });
});

// 燈デザイン「持つ手」設定。
describe("readHandedness / setHandedness", () => {
  it("行が無いユーザーは既定で right、往復できる", async () => {
    const userId = `u-${crypto.randomUUID()}`;
    expect(await readHandedness(local.d1, userId)).toBe("right");
    await setHandedness(local.d1, userId, "left", T0);
    expect(await readHandedness(local.d1, userId)).toBe("left");
    await setHandedness(local.d1, userId, "right", T0 + 1);
    expect(await readHandedness(local.d1, userId)).toBe("right");
  });

  it("ほかの設定列を上書きせん", async () => {
    const userId = `u-${crypto.randomUUID()}`;
    await setChatMode(local.d1, userId, "light", T0);
    await setHandedness(local.d1, userId, "left", T0 + 1);
    expect(await readHandedness(local.d1, userId)).toBe("left");
    expect(await readChatMode(local.d1, userId)).toBe("light");
  });
});

describe("readUserPersona / setUserPersona", () => {
  it("行が無いユーザーは既定で空文字", async () => {
    expect(await readUserPersona(local.d1, `u-${crypto.randomUUID()}`)).toBe("");
  });

  it("往復でき、空白だけは消去（null）に倒す", async () => {
    const userId = `u-${crypto.randomUUID()}`;
    await setUserPersona(local.d1, userId, "クールぶってるが優しい先輩", T0);
    expect(await readUserPersona(local.d1, userId)).toBe("クールぶってるが優しい先輩");
    // 空文字にすると未設定へ戻る（行は残るが読み出しは空）。
    await setUserPersona(local.d1, userId, "", T0 + 1000);
    expect(await readUserPersona(local.d1, userId)).toBe("");
  });

  it("上限を超えた分は切る", async () => {
    const userId = `u-${crypto.randomUUID()}`;
    await setUserPersona(local.d1, userId, "あ".repeat(2500), T0);
    const value = await readUserPersona(local.d1, userId);
    expect(value.length).toBe(2000);
  });
});

describe("settings API", () => {
  it("GET は現在値、PUT で更新して次回 GET に反映される", async () => {
    const before = await (await handleSettingsReadRequest()).json();
    const notify = await readNotificationSettings(local.d1, "local");
    expect(before).toEqual({
      safeMode: await readSafeMode(local.d1, "local"),
      chatMode: await readChatMode(local.d1, "local"),
      style: await readChatStyle(local.d1, "local"),
      narrationPov: await readNarrationPov(local.d1, "local"),
      replyStyle: await readReplyStyle(local.d1, "local"),
      voiceAutoplay: await readVoiceAutoplay(local.d1, "local"),
      userPersona: await readUserPersona(local.d1, "local"),
      handedness: await readHandedness(local.d1, "local"),
      notifyEnabled: notify.enabled,
      notifyProactive: notify.proactive,
      notifyFeed: notify.feed,
      notifyCall: notify.call,
      notifyAnniversary: notify.anniversary,
      notifyHideText: notify.hideText,
    });

    const put = await handleSettingsWriteRequest(
      new Request("https://x/api/settings", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ safeMode: true }),
      }),
    );
    expect(put.status).toBe(200);
    const written: { safeMode: boolean; chatMode: string } = await put.json();
    expect(written.safeMode).toBe(true);
    expect(await readSafeMode(local.d1, "local")).toBe(true);
  });

  it("PUT は渡した項目だけ更新する（chatMode だけ送っても safeMode が消えん）", async () => {
    const put = await handleSettingsWriteRequest(
      new Request("https://x/api/settings", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ chatMode: "quality" }),
      }),
    );
    expect(put.status).toBe(200);
    const body: {
      safeMode: boolean;
      chatMode: string;
      style: string;
      narrationPov: string;
      replyStyle: string;
      voiceAutoplay: boolean;
    } = await put.json();
    const notify = await readNotificationSettings(local.d1, "local");
    const expected = {
      safeMode: true,
      chatMode: "quality",
      style: await readChatStyle(local.d1, "local"),
      narrationPov: await readNarrationPov(local.d1, "local"),
      replyStyle: await readReplyStyle(local.d1, "local"),
      voiceAutoplay: await readVoiceAutoplay(local.d1, "local"),
      userPersona: await readUserPersona(local.d1, "local"),
      handedness: await readHandedness(local.d1, "local"),
      notifyEnabled: notify.enabled,
      notifyProactive: notify.proactive,
      notifyFeed: notify.feed,
      notifyCall: notify.call,
      notifyAnniversary: notify.anniversary,
      notifyHideText: notify.hideText,
    };
    expect(body).toEqual(expected);
    expect(await (await handleSettingsReadRequest()).json()).toEqual(expected);
  });

  it("PUT は style だけでも更新できる", async () => {
    const put = await handleSettingsWriteRequest(
      new Request("https://x/api/settings", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ style: "prose" }),
      }),
    );
    expect(put.status).toBe(200);
    expect(await readChatStyle(local.d1, "local")).toBe("prose");
    expect(await readSafeMode(local.d1, "local")).toBe(true);
    expect(await readChatMode(local.d1, "local")).toBe("quality");
  });

  it("PUT は voiceAutoplay だけでも更新でき、他列を上書きせん", async () => {
    const put = await handleSettingsWriteRequest(
      new Request("https://x/api/settings", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ voiceAutoplay: true }),
      }),
    );
    expect(put.status).toBe(200);
    expect(await readVoiceAutoplay(local.d1, "local")).toBe(true);
    expect(await readSafeMode(local.d1, "local")).toBe(true);
    expect(await readChatMode(local.d1, "local")).toBe("quality");
    expect(await readChatStyle(local.d1, "local")).toBe("prose");
  });

  it("PUT は userPersona だけでも更新でき、他列を上書きせん", async () => {
    const put = await handleSettingsWriteRequest(
      new Request("https://x/api/settings", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ userPersona: "寡黙な護衛役" }),
      }),
    );
    expect(put.status).toBe(200);
    expect(await readUserPersona(local.d1, "local")).toBe("寡黙な護衛役");
    expect(await readSafeMode(local.d1, "local")).toBe(true);
  });

  it("PUT は handedness だけでも更新でき、他列を上書きせん", async () => {
    const put = await handleSettingsWriteRequest(
      new Request("https://x/api/settings", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ handedness: "left" }),
      }),
    );
    expect(put.status).toBe(200);
    expect(await readHandedness(local.d1, "local")).toBe("left");
    expect(await readChatMode(local.d1, "local")).toBe("quality");
    expect(await readChatStyle(local.d1, "local")).toBe("prose");
  });

  it("PUT は replyStyle だけでも更新でき、不正な値は 400（#408）", async () => {
    await setChatMode(local.d1, "local", "light", T0);
    const put = await handleSettingsWriteRequest(
      new Request("https://x/api/settings", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ replyStyle: "choices" }),
      }),
    );
    expect(put.status).toBe(200);
    expect(await readReplyStyle(local.d1, "local")).toBe("choices");
    expect(await readChatMode(local.d1, "local")).toBe("light");

    const bad = await handleSettingsWriteRequest(
      new Request("https://x/api/settings", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ replyStyle: "bad" }),
      }),
    );
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({
      message:
        "safeMode・chatMode・style・narrationPov・replyStyle のどれかを正しい値で指定してください。",
    });
    expect(await readReplyStyle(local.d1, "local")).toBe("choices");
    expect(await readChatMode(local.d1, "local")).toBe("light");
  });

  it("PUT は通知設定を1キーずつ更新でき、他列を上書きせん", async () => {
    const put = await handleSettingsWriteRequest(
      new Request("https://x/api/settings", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ notifyHideText: false }),
      }),
    );
    expect(put.status).toBe(200);
    const notify = await readNotificationSettings(local.d1, "local");
    expect(notify.hideText).toBe(false);
    // 既定 ON のままの項目と他の設定列は動いていない。
    expect(notify.proactive).toBe(true);
    expect(await readSafeMode(local.d1, "local")).toBe(true);

    const off = await handleSettingsWriteRequest(
      new Request("https://x/api/settings", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ notifyEnabled: true, notifyProactive: false }),
      }),
    );
    expect(off.status).toBe(200);
    const after = await readNotificationSettings(local.d1, "local");
    expect(after.enabled).toBe(true);
    expect(after.proactive).toBe(false);
    expect(after.hideText).toBe(false);
  });

  it("PUT は narrationPov だけでも更新でき、GET に出る（#347）", async () => {
    const put = await handleSettingsWriteRequest(
      new Request("https://x/api/settings", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ narrationPov: "second" }),
      }),
    );
    expect(put.status).toBe(200);
    expect(await readNarrationPov(local.d1, "local")).toBe("second");
    const read: { narrationPov: string } = await (await handleSettingsReadRequest()).json();
    expect(read.narrationPov).toBe("second");
  });

  it("PUT は replyStyle だけでも更新でき、GET に出る（#408）", async () => {
    const put = await handleSettingsWriteRequest(
      new Request("https://x/api/settings", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ replyStyle: "choices" }),
      }),
    );
    expect(put.status).toBe(200);
    expect(await readReplyStyle(local.d1, "local")).toBe("choices");
    const read: { replyStyle: string } = await (await handleSettingsReadRequest()).json();
    expect(read.replyStyle).toBe("choices");
  });

  it("PUT は型の違う safeMode・未対応の chatMode・空の更新を 400 で弾く", async () => {
    for (const body of [
      { safeMode: "yes" },
      { chatMode: "extreme" },
      { style: "poetic" },
      { narrationPov: "fourth" },
      { replyStyle: "stream" },
      { userPersona: 42 },
      { handedness: "both" },
      { notifyEnabled: "yes" },
      {},
      { other: 1 },
    ]) {
      const res = await handleSettingsWriteRequest(
        new Request("https://x/api/settings", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
      );
      expect(res.status).toBe(400);
    }
  });
});

// 返答スタイルの棚卸し（#343、docs/investigation/2026-11-30-reply-style-inventory.md）の
// 一覧が実装とずれたら気づけるよう、軸の値を固定する。値を足す時は棚卸しも更新する。
describe("返答スタイルの軸の一覧", () => {
  it("返事の長さは quality・standard・light の3段", () => {
    expect([...CHAT_MODES]).toEqual(["quality", "standard", "light"]);
  });

  it("文体は balanced・prose・dialogue の3段", () => {
    expect([...CHAT_STYLES]).toEqual(["balanced", "prose", "dialogue"]);
  });
});
