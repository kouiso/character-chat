// 小出しの返事を出し切った前後と、「ここで止めました」の消え方を確かめる。
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { writeChatSession } from "../lib/chat-session";
import type { ChatSseEvent } from "../lib/sse-events";
import type { ReplyStyle } from "../server/user-settings";
import { ChatView } from "./chat-view";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children: React.ReactNode }) => <a href="/memory">{children}</a>,
}));

const judge = {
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
};

const chunk = (seq: number, text: string): ChatSseEvent => ({
  type: "chunk",
  seq,
  text,
  judge,
  attempt: 1,
  preExtend: false,
});

const FIRST = "鈴はペンを置いた。";
const SECOND = "「ん。…座れば。」";
// 2 つ目の塊が出るまでの間。小出し中の呼び出しを数える余裕を持たせる。
const GAP_MS = 300;

// 返事を流したまま閉じない形にすると、done の前（生成中）の状態を作れる。
const replyStream = (finished: boolean) => {
  const events: ChatSseEvent[] = [
    chunk(0, FIRST),
    chunk(1, SECOND),
    ...(finished
      ? [
          {
            type: "done" as const,
            conversationId: "conversation-a",
            turn: 2,
            generationId: null,
            sendAt: [0, GAP_MS],
          },
        ]
      : []),
  ];
  const body = events
    .map((e, i) => `id: ${i + 1}\nevent: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`)
    .join("");
  return new Response(
    new ReadableStream({
      start: (controller) => {
        controller.enqueue(new TextEncoder().encode(body));
        if (finished) controller.close();
      },
    }),
  );
};

const before = [
  { id: "u1", turn: 1, role: "user", content: "おはよう" },
  { id: "a1", turn: 1, role: "assistant", content: "前の返事。" },
];
const after = [
  { id: "u2", turn: 2, role: "user", content: "ただいま" },
  { id: "a2", turn: 2, role: "assistant", content: `${FIRST}\n${SECOND}` },
];

type Server = {
  suggestCalls: () => number;
  choiceCalls: () => number;
};

const siblings = [1, 2].map((branchNo) => ({
  id: `s${branchNo}`,
  branchNo,
  active: branchNo === 1,
  content: "返事",
}));
const reread = [
  ...before,
  { id: "u2", turn: 2, role: "user", content: "ただいま" },
  { id: "a3", turn: 2, role: "assistant", content: "別の返事。" },
];
const imageRow = { id: "i1", turn: 3, role: "assistant", content: "画像の行" };

// サーバ側の会話。送信・作り直し・巻き戻し・画像で読める行が入れ替わる。
const fakeConversation = (finished: boolean, stop: () => Response) => {
  let rows = before;
  let turn = 2;
  const calls = { suggest: 0, choice: 0 };
  const read = (rowsNow: typeof before, turnNow: number) => {
    rows = rowsNow;
    turn = turnNow;
  };
  const posts: [string, (body: string) => Response | null][] = [
    [
      "/images",
      () => {
        read([...rows, imageRow], 4);
        return Response.json({ messageId: "i1", imageUrl: "/api/media/i1" });
      },
    ],
    ["/stop", stop],
    [
      "/branch-options",
      () => {
        calls.choice += 1;
        return Response.json({ options: ["分かれ道の札"] });
      },
    ],
    [
      "/suggest",
      () => {
        calls.suggest += 1;
        return Response.json({ suggestions: ["隣に座る"] });
      },
    ],
    [
      "/branch",
      (body) => {
        if (body.includes("truncate")) read(before, 2);
        else read(reread, 3);
        return null;
      },
    ],
  ];
  const fetchMock = async (url: RequestInfo | URL, init?: RequestInit) => {
    const path = String(url);
    if (init?.method === "POST") {
      if (path === "/api/chat/a") {
        read([...before, ...after], 3);
        return replyStream(finished);
      }
      const handled = posts.find(([part]) => path.includes(part))?.[1](String(init.body));
      if (handled) return handled;
    }
    if (path.includes("/history")) return Response.json({ turn, history: rows });
    return Response.json({
      siblings,
      memories: [],
      marks: [],
      state: "done",
    });
  };
  vi.stubGlobal("fetch", vi.fn(fetchMock));
  return { suggestCalls: () => calls.suggest, choiceCalls: () => calls.choice };
};

const open = async ({
  stop = () => Response.json({ outcome: "truncated", turn: 2 }),
  finished = true,
  replyStyle = "normal",
}: {
  stop?: () => Response;
  finished?: boolean;
  replyStyle?: ReplyStyle;
} = {}): Promise<Server> => {
  writeChatSession("a", { version: 1, conversationId: "conversation-a", pending: null });
  const server = fakeConversation(finished, stop);
  render(<ChatView characterId="a" characterName="霜月 鈴" replyStyle={replyStyle} />);
  await screen.findByText("前の返事。");
  return server;
};

const send = async () => {
  const input = await screen.findByRole("textbox", { name: "メッセージ" });
  await waitFor(() => expect(input).toBeEnabled());
  fireEvent.change(input, { target: { value: "ただいま" } });
  fireEvent.click(screen.getByRole("button", { name: "送信" }));
};

const wait = (ms: number) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));
// 前の返事を除いた、相手の吹き出しの数。
const replyBubbles = () => document.querySelectorAll(".v2-bubble.assistant").length - 1;
const lastSavedBubble = () => document.querySelector('[data-message-id="a2"]');
const expectSettled = async () => {
  expect(await screen.findByRole("button", { name: "再生成" })).toBeEnabled();
  expect(lastSavedBubble()?.textContent).toContain("座れば");
  expect(lastSavedBubble()?.textContent).toContain("ペンを置いた");
  expect(replyBubbles()).toBe(1);
  expect(
    screen.getAllByRole("button", { name: "もっと（この返事の操作）" }).length,
  ).toBeGreaterThan(0);
};

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe("小出しの出し切り", () => {
  it("読み直さずに吹き出しが 1 つになり、候補は出し切った後に 1 回だけ取る", async () => {
    const server = await open();
    await screen.findByRole("button", { name: "隣に座る" });
    const asked = server.suggestCalls();
    await send();
    await screen.findByText(FIRST);
    await wait(50);
    expect(server.suggestCalls()).toBe(asked);
    await screen.findByRole("button", { name: "隣に座る" });
    await expectSettled();
    await wait(100);
    expect(server.suggestCalls()).toBe(asked + 1);
  });

  it("分かれ道も小出し中は取らず、返事ごとに 1 回だけ取る", async () => {
    const server = await open({ replyStyle: "choices" });
    await screen.findByRole("button", { name: "分かれ道の札" });
    const asked = server.choiceCalls();
    await send();
    await screen.findByText(FIRST);
    await wait(50);
    expect(server.choiceCalls()).toBe(asked);
    await screen.findByRole("button", { name: "分かれ道の札" });
    await wait(100);
    expect(server.choiceCalls()).toBe(asked + 1);
  });

  it("小出し中の「止める」が届かなくても、保存済みの行へ差し替える", async () => {
    const server = await open({
      stop: () => {
        throw new TypeError("Failed to fetch");
      },
    });
    await screen.findByRole("button", { name: "隣に座る" });
    const asked = server.suggestCalls();
    await send();
    await screen.findByText(FIRST);
    fireEvent.click(screen.getByRole("button", { name: "返事を止める" }));
    await expectSettled();
    await wait(100);
    expect(server.suggestCalls()).toBe(asked + 1);
  });
});

const stopped = async (finished = true) => {
  const server = await open({ finished });
  await send();
  if (finished) await screen.findByText(FIRST);
  fireEvent.click(await screen.findByRole("button", { name: "返事を止める" }));
  await screen.findByText("ここで止めました");
  return server;
};

const gone = () =>
  waitFor(() => expect(screen.queryByText("ここで止めました")).not.toBeInTheDocument());

describe("「ここで止めました」の行", () => {
  it.each([
    ["小出し中", true],
    ["生成中", false],
  ])("%sに止めて再生成すると消え、候補は 1 回だけ取る", async (_name, finished) => {
    const server = await stopped(finished);
    const asked = server.suggestCalls();
    const regenerate = await screen.findByRole("button", { name: "再生成" });
    await waitFor(() => expect(regenerate).toBeEnabled());
    fireEvent.click(regenerate);
    await screen.findByText("別の返事。");
    await gone();
    await screen.findByRole("button", { name: "隣に座る" });
    await wait(100);
    expect(server.suggestCalls()).toBe(asked + 1);
  });

  it("枝を切り替えると消える", async () => {
    await stopped();
    const next = await screen.findByRole("button", { name: "次の返事" });
    await waitFor(() => expect(next).toBeEnabled());
    fireEvent.click(next);
    await screen.findByText("別の返事。");
    await gone();
  });

  it("巻き戻すと、前の返事へ付け替わらずに消える", async () => {
    await stopped();
    const mine = () => screen.getByText("ただいま").closest(".v2-turn-row");
    const toggle = mine()?.querySelector(
      '[aria-label="自分の発言の操作（書き直す・ここから戻る）"]',
    );
    if (toggle) fireEvent.click(toggle);
    const rewinds = await screen.findAllByRole("button", { name: "ここから戻る" });
    const rewind = rewinds.at(-1);
    if (!rewind) throw new Error("「ここから戻る」が無い");
    fireEvent.click(rewind);
    await waitFor(() => expect(screen.queryByText("ただいま")).not.toBeInTheDocument());
    await gone();
  });

  it("画像をもらうと消える", async () => {
    await stopped();
    fireEvent.click(screen.getByRole("button", { name: "ひらく（画像・電話・しおり・場面）" }));
    const image = screen.getByRole("button", { name: "画像をもらう" });
    await waitFor(() => expect(image).toBeEnabled());
    fireEvent.click(image);
    await screen.findByText("画像の行");
    await gone();
  });
});
