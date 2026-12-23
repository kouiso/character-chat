// 板 TalkWaiting の状態を 1 つずつ出して、板の文と操作を確かめる（4 は talk-regenerate.test）。
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { writeChatSession } from "../lib/chat-session";

import { ChatView } from "./chat-view";

// 「覚えた」の行は router のリンク。画面だけを描くので、ふつうのリンクに置き換える。
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children: React.ReactNode }) => <a href="/memory">{children}</a>,
}));

const LONG =
  "ただいま。今日は朝から会議が三つ続いて、昼も食べそこねて、帰りの電車は止まるし、駅からの道で雨にも降られた。";

const rows = (user: string) => [
  { id: "u1", turn: 1, role: "user", content: user },
  { id: "a1", turn: 1, role: "assistant", content: "「ん。…座れば。コーヒー、ぬるいけど」" },
];

const frame = (event: string, data: Record<string, unknown>, id: number) =>
  `id: ${id}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

// 出来事を流したまま開いておく返事。
const openStream = (...frames: string[]) =>
  new Response(
    new ReadableStream({
      start: (controller) => {
        controller.enqueue(new TextEncoder().encode(frames.join("")));
      },
    }),
  );

// 塊は公開の形（判定つき）でないと画面が受け取らない。
const chunk = (seq: number, text: string) => ({
  seq,
  text,
  judge: {
    ok: true,
    reasons: [],
    warnings: [],
    checks: {
      ngram: { ok: true, ratio: 0, matchedPhrases: [], exactRepeat: false },
      nearDuplicate: { ok: true, matches: [] },
      voice: { ok: true },
      format: { ok: true },
      empty: { ok: true },
    },
  },
  attempt: 1,
  preExtend: true,
});

const closedStream = (...frames: string[]) => new Response(frames.join(""));

const stub = (
  options: {
    history?: ReturnType<typeof rows>;
    reply?: () => Response;
    learned?: string;
  } = {},
) => {
  writeChatSession("a", { version: 1, conversationId: "conversation-a", pending: null });
  const history = options.history ?? [];
  const memories = [options.learned]
    .filter((content) => content !== undefined)
    .map((content) => ({ id: "m1", content, kind: "fact", pinned: false }));
  // 道の一部が含まれる物を上から当てる。
  const bodies: [string, unknown][] = [
    ["/stop", { outcome: "truncated", turn: 1 }],
    ["/history", { turn: history.length ? 2 : 1, history }],
    ["/suggest", { suggestions: ["隣に座る"] }],
    ["/learned", { state: "done", memories }],
    ["/branch?", { siblings: [] }],
  ];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const path = String(url);
      if (init?.method === "POST" && path === "/api/chat/a") {
        return options.reply?.() ?? openStream(frame("attempt", { attempt: 1 }, 1));
      }
      return Response.json(bodies.find(([part]) => path.includes(part))?.[1] ?? {});
    }),
  );
  render(<ChatView characterId="a" characterName="霜月 鈴" />);
};

const send = async (text = "ただいま。少しだけ、話を聞いて。") => {
  const input = await screen.findByRole("textbox", { name: "メッセージ" });
  await waitFor(() => expect(input).toBeEnabled());
  await act(async () => Promise.resolve());
  fireEvent.change(input, { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "送信" }));
};

describe("TalkWaiting", () => {
  afterEach(() => {
    cleanup();
    localStorage.clear();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("送った直後: 返事を待つ泡と「止める」を出し、続けて書ける", async () => {
    stub();
    await send();
    expect(await screen.findByRole("status", { name: "返事を書いています" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "返事を止める" })).toBeEnabled();
    expect(screen.getByPlaceholderText("つづけて書けます")).toBeEnabled();
    expect(document.querySelector(".v2-talk-chip-skeleton, [data-chip-skeleton]")).not.toBeNull();
  });

  it("文が届きはじめた時: 届いた塊を出し、「止める」は残す", async () => {
    stub({
      reply: () =>
        closedStream(
          frame("attempt", { attempt: 1 }, 1),
          frame("chunk", chunk(0, "鈴はペンを置いた。"), 2),
          frame("chunk", chunk(1, "「ん。…座れば。」"), 3),
          frame(
            "done",
            { conversationId: "conversation-a", turn: 1, generationId: null, sendAt: [0, 60000] },
            4,
          ),
        ),
    });
    await send();
    expect(await screen.findByText("鈴はペンを置いた。")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "返事を止める" })).toBeInTheDocument();
    // 次の塊を待つ泡が「…」で見える。
    expect(document.querySelector(".v2-bubble.pending .v2-turn-typing")).not.toBeNull();
  });

  it("長くかかっている時: 「少し時間がかかっています」と「止める」を出す", async () => {
    stub();
    await screen.findByRole("textbox", { name: "メッセージ" });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await send();
    await act(() => vi.advanceTimersByTimeAsync(15_000));
    expect(screen.getByText("少し時間がかかっています")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "返事を止める" })).toBeInTheDocument();
  });

  it("「止める」を押したあと: 出ていた返事を残し、「ここで止めました」を出す", async () => {
    stub({
      history: rows("ただいま"),
      reply: () =>
        openStream(
          frame("attempt", { attempt: 1 }, 1),
          frame("chunk", chunk(0, "鈴はペンを置いた。"), 2),
          frame("chunk", chunk(1, "「ん。…座れば。」"), 3),
          frame(
            "done",
            { conversationId: "conversation-a", turn: 1, generationId: null, sendAt: [0, 60000] },
            4,
          ),
        ),
    });
    await send();
    await screen.findByText("鈴はペンを置いた。");
    fireEvent.click(screen.getByRole("button", { name: "返事を止める" }));
    expect(await screen.findByText("ここで止めました")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "送信" })).toBeInTheDocument();
  });

  it("届いたあと: 覚えた事・再生成・返事の候補を出す", async () => {
    stub({ history: rows("ただいま"), learned: "帰りが遅かったこと" });
    expect(await screen.findByText("覚えた：帰りが遅かったこと")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "再生成" })).toBeEnabled();
    expect(await screen.findByRole("button", { name: "隣に座る" })).toBeInTheDocument();
  });

  it("長い発言と長い返事: 発言の文を省かずに出す", async () => {
    stub({ history: rows(LONG) });
    expect(await screen.findByText(LONG)).toBeInTheDocument();
  });

  it("返事の候補を切っている時: 候補を出さず、再生成は残す", async () => {
    localStorage.setItem("v2-suggest:a", "0");
    stub({ history: rows("ただいま") });
    expect(await screen.findByRole("button", { name: "再生成" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "隣に座る" })).not.toBeInTheDocument();
  });
});
