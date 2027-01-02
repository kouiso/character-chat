// 返事の後に画像・動画の行がある会話。行は返事ではないので、操作は手前の返事に残す。
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { writeChatSession } from "../lib/chat-session";
import { stubApi } from "../test/api-stub";

import { ChatView } from "./chat-view";

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

const media = (kind: "image" | "video", turn: number, content: string) => ({
  id: `m${turn}`,
  turn,
  role: "assistant",
  content,
  imageUrl: `/api/media/m${turn}`,
  mediaKind: kind,
});

const open = async (row: ReturnType<typeof media>) => {
  writeChatSession("a", { version: 1, conversationId: "conversation-a", pending: null });
  const fetchMock = stubApi([
    [
      "/history",
      {
        turn: 3,
        history: [
          { id: "u1", turn: 1, role: "user", content: "話を聞いて" },
          { id: "b2", turn: 1, role: "assistant", content: "「いいよ」" },
          row,
        ],
      },
    ],
    [
      "/branch",
      {
        siblings: [
          { id: "b1", branchNo: 0, active: false, content: "「ん」" },
          { id: "b2", branchNo: 1, active: true, content: "「いいよ」" },
        ],
      },
    ],
    ["/marks", { marks: [] }],
    ["/api/", { settings: { enabled: false }, memories: [], foreshadows: [], state: "done" }],
  ]);
  const view = render(<ChatView characterId="a" characterName="霜月 鈴" />);
  await waitFor(() =>
    expect(view.container.querySelector(`[data-message-id="${row.id}"]`)).not.toBeNull(),
  );
  const bubble = view.container.querySelector<HTMLElement>(`[data-message-id="${row.id}"]`)!;
  return { fetchMock, view, bubble };
};

describe.each([
  ["画像", "image", "（画像を生成した）"],
  ["動画", "video", "（動画を生成した）"],
] as const)("返事の後に%sの行がある会話", (_label, kind, placeholder) => {
  it("「別の返事」と「再生成」は手前の返事に出て、その turn を作り直す", async () => {
    const { fetchMock } = await open(media(kind, 2, placeholder));
    await screen.findByRole("button", { name: "次の返事" });
    fireEvent.click(screen.getByRole("button", { name: "再生成" }));
    await waitFor(() => {
      const bodies = fetchMock.mock.calls
        .filter(([url, init]) => String(url).includes("/branch") && init?.method === "POST")
        .map(([, init]) => JSON.parse(String(init?.body)));
      expect(bodies).toContainEqual(expect.objectContaining({ action: "regenerate", turn: 1 }));
    });
  });

  it("仮の本文の吹き出しと、声・コピーは出さず、メディアと行の操作は残す", async () => {
    const { bubble } = await open(media(kind, 2, placeholder));
    expect(screen.queryByText(placeholder)).toBeNull();
    expect(bubble.querySelector(kind === "video" ? "video" : "img")).not.toBeNull();
    const row = within(bubble.closest<HTMLElement>(".v2-turn-row")!);
    expect(row.queryByRole("button", { name: "この返事を声で聞く" })).toBeNull();
    fireEvent.click(row.getByRole("button", { name: "この返事の操作（もっと）" }));
    expect(screen.getByRole("button", { name: "しおりを付ける" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "コピー" })).toBeNull();
    expect(screen.queryByRole("button", { name: "ほかのアプリに送る" })).toBeNull();
  });
});

it("4コマの札は吹き出しに残し、最新の返事には数えない", async () => {
  const { bubble } = await open(media("image", 2, "（4コマ 1/4）"));
  expect(screen.getByText("（4コマ 1/4）")).toBeTruthy();
  const row = within(bubble.closest<HTMLElement>(".v2-turn-row")!);
  expect(row.queryByRole("button", { name: "再生成" })).toBeNull();
  expect(await screen.findByRole("button", { name: "再生成" })).toBeTruthy();
});
