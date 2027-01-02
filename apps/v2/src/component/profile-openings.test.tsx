// プロフィールを開いただけでは始まり方を作らせない（有料の生成はボタンを押した時だけ）。
import { cleanup, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { OPENINGS_HOLD, OPENINGS_KEY_HEADER, OPENINGS_KNOWN_HEADER } from "../lib/openings-header";
import { renderAt } from "../test/render-at";

import { ProfileScreen } from "./profile-screen";
import { clearOpeningsCache } from "./start-sheet";

afterEach(() => {
  cleanup();
  clearOpeningsCache();
  vi.unstubAllGlobals();
});

const character = {
  id: "sakura",
  name: "さくら",
  avatar: null,
  headline: "カフェの店員",
  intro: "駅前のカフェの店員。",
  greeting: "いらっしゃい。",
  tags: [],
  official: false,
};

const open = async (answer: () => Response) => {
  const fetchMock = vi.fn<typeof fetch>(async () => answer());
  vi.stubGlobal("fetch", fetchMock);
  await renderAt(
    <ProfileScreen character={character} conversations={[]} pinned={false} saved={false} />,
    "/characters/sakura",
    [],
  );
  const openings = () => fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/openings"));
  await waitFor(() => expect(openings().length).toBeGreaterThan(0));
  return openings;
};

const unchanged = () =>
  Response.json({ unchanged: true }, { headers: { [OPENINGS_KEY_HEADER]: "k1" } });

describe("プロフィールを開いた時の始まり方", () => {
  it("作らせない印を付けて読み、まだ無ければ節を出さない", async () => {
    const calls = await open(unchanged);
    for (const [, init] of calls()) {
      expect(new Headers(init?.headers).get(OPENINGS_KNOWN_HEADER)).toBe(OPENINGS_HOLD);
    }
    expect(screen.queryByRole("heading", { name: "始まり方" })).toBeNull();
    expect(localStorage.getItem("v2-openings:sakura")).toBeNull();
  });

  it("前に作って残した分は、同じ鍵なら出す", async () => {
    localStorage.setItem(
      "v2-openings:sakura",
      JSON.stringify({ key: "k1", openings: [{ scene: "雨の軒先で", relation: "" }] }),
    );
    await open(unchanged);
    expect(await screen.findByText("雨の軒先で")).toBeTruthy();
  });
});
