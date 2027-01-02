// まだ効かない欄と行き先の無いリンクを出さないこと。
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { stubApi } from "../test/api-stub";
import { renderAt } from "../test/render-at";

import { ProfileScreen } from "./profile-screen";
import { TalkSettingsScreen } from "./talk-settings-screen";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const settings = {
  enabled: true,
  dailyLimit: 3,
  idleMinutes: 180,
  quietHours: { startMinute: 1380, endMinute: 420 },
};

describe("まだ使えない物は出さない", () => {
  // 画像の設定は保存できても返事に使われない (#535)
  it("この子との設定に画像の欄を出さず、他の保存で画像の設定を送らない", async () => {
    const fetchMock = stubApi([
      ["PUT /api/proactive/characters/a/settings", { ok: true }],
      ["/proactive/characters/a/settings", { settings, nextAt: null }],
      ["/preference", { imageMix: false, imageFrequency: "high" }],
      ["/voice", { voiceType: "soft", isDecided: true }],
      ["/push/vapid-key", { publicKey: "AAAA" }],
      ["GET /api/settings", { notifyHideText: true }],
    ]);
    await renderAt(<TalkSettingsScreen characterId="a" characterName="鈴" />, "/settings-of-a", [
      "/characters/$id/voice",
      "/notifications",
    ]);
    fireEvent.click(await screen.findByRole("switch", { name: /から話しかける$/ }));
    const sent = () => fetchMock.mock.calls.filter(([, init]) => init?.method === "PUT");
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(String(sent()[0]?.[0])).toContain("/proactive/");
    expect(screen.queryByRole("heading", { name: "画像" })).not.toBeInTheDocument();
    expect(screen.queryByRole("switch", { name: "会話に画像を混ぜる" })).not.toBeInTheDocument();
  });

  it("プロフィールに画面の無い行へのリンクを出さない", async () => {
    stubApi([["/openings", { openings: [] }]]);
    await renderAt(
      <ProfileScreen
        character={{
          id: "rin",
          name: "霜月 鈴",
          avatar: null,
          headline: "",
          intro: "",
          greeting: "",
          tags: [],
          official: true,
        }}
        conversations={[{ id: "c0", name: "部屋", updatedAt: 0 }]}
        pinned={false}
        saved={false}
      />,
      "/characters/rin",
      ["/chat/$id", "/characters/$id/edit", "/my"],
    );
    await screen.findByRole("heading", { name: "霜月 鈴" });
    expect(screen.queryByText("この子の暮らし")).not.toBeInTheDocument();
    for (const path of ["feed", "diary", "call-schedule", "anniversary"]) {
      expect(document.querySelector(`a[href$="/${path}"]`)).toBeNull();
    }
  });
});
