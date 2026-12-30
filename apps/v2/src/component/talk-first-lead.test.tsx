// 板 TalkFirst 1・2。まだ発言が無い会話の頭に出す行。
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TalkFirstLead } from "./talk-first-lead";

const stub = (conversations: { id: string; name: string; updatedAt: number }[]) =>
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: RequestInfo | URL) =>
      String(url).includes("/conversations")
        ? Response.json({ conversations })
        : Response.json({
            turn: 2,
            history: [
              { id: "u", turn: 1, role: "user", content: "ただいま" },
              {
                id: "a",
                turn: 1,
                role: "assistant",
                content: "<narration>窓を開けた。</narration><dialogue>…起きてる？</dialogue>",
              },
            ],
          }),
    ),
  );

describe("TalkFirstLead", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("はじめての会話: 肩書きと札を出し、前の会話の札は出さない", async () => {
    stub([]);
    render(
      <TalkFirstLead
        characterId="a"
        characterName="霜月 鈴"
        tags={["夜勤明けの看護師", "初対面"]}
      />,
    );
    expect(await screen.findByText("夜勤明けの看護師")).toBeInTheDocument();
    expect(screen.getByText("初対面")).toBeInTheDocument();
    expect(screen.queryByText("ゆうべのつづき")).not.toBeInTheDocument();
  });

  it("前に話した子と、新しく話し始めた時: いちばん新しい会話のつづきへ行ける", async () => {
    stub([
      { id: "newer", name: "会話", updatedAt: 2 },
      { id: "older", name: "会話", updatedAt: 1 },
    ]);
    render(<TalkFirstLead characterId="a" characterName="霜月 鈴" tags={["夜勤明けの看護師"]} />);
    expect(await screen.findByText("「…起きてる？」")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /ゆうべのつづき/ })).toHaveAttribute(
      "href",
      "/chat/a?conversationId=newer",
    );
    expect(screen.queryByText("夜勤明けの看護師")).not.toBeInTheDocument();
  });

  it("会話の一覧が読めない時は、押せる札を出さず肩書きだけにする", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({}, { status: 500 })),
    );
    render(<TalkFirstLead characterId="a" characterName="霜月 鈴" tags={["夜勤明けの看護師"]} />);
    expect(await screen.findByText("夜勤明けの看護師")).toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });
});
