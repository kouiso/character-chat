import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { writeChatSession } from "../lib/chat-session";
import { voicePlayer } from "../lib/voice-player";
import { ChatView } from "./chat-view";

import type { ChatSseEvent } from "../lib/sse-events";

type TtsCall = { text: string; signal: AbortSignal | undefined };

const ttsBody = z.object({ text: z.string() });

// 発言の行は closest で取るので、要素であることを確かめてから使う。
const turnRow = (text: string): HTMLElement => {
  const row = screen.getByText(text).closest(".v2-turn-row");
  if (!(row instanceof HTMLElement)) throw new Error(`発言の行が見つからない: ${text}`);
  return row;
};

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

const sse = (events: ChatSseEvent[]) =>
  new Response(
    events
      .map(
        (event, index) =>
          `id: ${index + 1}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`,
      )
      .join(""),
    { headers: { "content-type": "text/event-stream" } },
  );

const chunk = (seq: number, text: string): ChatSseEvent => ({
  type: "chunk",
  seq,
  text,
  judge,
  attempt: 1,
  preExtend: false,
});

const HISTORY_REPLY =
  "<action>小さく笑って近づく。</action><dialogue>こっち向いて。</dialogue><inner>ドキドキする。</inner>";

let ttsCalls: TtsCall[];
let ttsStatus: number;

const stubServer = ({
  autoplay,
  history = [],
  reply = [],
  sendAt,
}: {
  autoplay: boolean;
  history?: Array<{ id: string; turn: number; role: "user" | "assistant"; content: string }>;
  reply?: string[];
  sendAt?: number[];
}) => {
  const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    const path = String(url);
    if (path === "/api/settings") return Response.json({ voiceAutoplay: autoplay });
    if (path === "/api/tts") {
      const body = ttsBody.parse(JSON.parse(String(init?.body)));
      ttsCalls.push({ text: body.text, signal: init?.signal ?? undefined });
      return ttsStatus === 200
        ? new Response(new Blob(["RIFF"], { type: "audio/wav" }))
        : Response.json({ error: "tts_unreachable" }, { status: ttsStatus });
    }
    if (init?.method === "POST") {
      return sse([
        ...reply.map((text, seq) => chunk(seq, text)),
        { type: "done", conversationId: "conversation-a", turn: 1, generationId: null, sendAt },
      ]);
    }
    return Response.json({ turn: history.length === 0 ? 1 : 2, history });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
};

const send = (text: string) => {
  fireEvent.change(screen.getByRole("textbox", { name: "メッセージ" }), {
    target: { value: text },
  });
  fireEvent.click(screen.getByRole("button", { name: "送信" }));
};

const savedHistory = [
  { id: "m1", turn: 1, role: "user" as const, content: "ねえ" },
  { id: "m2", turn: 1, role: "assistant" as const, content: HISTORY_REPLY },
];

beforeEach(() => {
  ttsCalls = [];
  ttsStatus = 200;
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockReturnValue();
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:voice");
  vi.spyOn(URL, "revokeObjectURL").mockReturnValue();
});

afterEach(() => {
  voicePlayer.stop();
  voicePlayer.resetPlayed();
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("会話画面の声（RIT-211）", () => {
  it("自動再生が入なら、塊が画面に出た時にその塊の台詞だけを鳴らす（返事全部を待たない）", async () => {
    stubServer({
      autoplay: true,
      reply: [
        "<action>鈴はペンを置いた。</action><dialogue>ん。…座れば。</dialogue>",
        "<dialogue>コーヒー、ぬるいけど</dialogue>",
      ],
      // 2 つ目の塊はずっと先に出る予定。1 つ目だけで鳴り始めるかを見る。
      sendAt: [0, 600_000],
    });
    render(<ChatView characterId="a" characterName="霜月 鈴" />);
    send("こんばんは");
    await waitFor(() => expect(ttsCalls.map((call) => call.text)).toEqual(["ん。", "…座れば。"]));
    // 返事の候補の場所も status を持つので、声の帯は文で探す。
    expect(await screen.findByText(/鈴の声(を用意しています|で聞いています)/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^声(で聞くのを|を)止める$/ })).toBeInTheDocument();
  });

  it("止めるを押したら、後から出た塊で鳴り直さない", async () => {
    stubServer({
      autoplay: true,
      reply: ["<dialogue>座れば。</dialogue>", "<dialogue>コーヒー、ぬるいけど</dialogue>"],
      sendAt: [0, 300],
    });
    render(<ChatView characterId="a" characterName="霜月 鈴" />);
    send("こんばんは");
    await waitFor(() => expect(ttsCalls.map((call) => call.text)).toEqual(["座れば。"]));
    fireEvent.click(await screen.findByRole("button", { name: /^声(で聞くのを|を)止める$/ }));
    expect(await screen.findByText("コーヒー、ぬるいけど")).toBeInTheDocument();
    expect(ttsCalls).toHaveLength(1);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("自動再生が切なら、塊が出ても鳴らさない", async () => {
    stubServer({ autoplay: false, reply: ["<dialogue>座れば。</dialogue>"] });
    render(<ChatView characterId="a" characterName="霜月 鈴" />);
    send("こんばんは");
    expect(await screen.findByText("座れば。")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByPlaceholderText("なに話す？")).toBeEnabled());
    expect(ttsCalls).toEqual([]);
  });

  it("開く前から在る返事は自動再生しない", async () => {
    writeSession();
    stubServer({ autoplay: true, history: savedHistory });
    render(<ChatView characterId="a" characterName="霜月 鈴" />);
    expect(await screen.findByText("こっち向いて。")).toBeInTheDocument();
    expect(ttsCalls).toEqual([]);
  });

  it("吹き出しの声のボタンは返事に 1 つだけで、その返事の台詞だけを鳴らす", async () => {
    writeSession();
    stubServer({ autoplay: false, history: savedHistory });
    render(<ChatView characterId="a" characterName="霜月 鈴" />);
    await screen.findByText("こっち向いて。");
    const row = turnRow("こっち向いて。");
    fireEvent.click(within(row).getByRole("button", { name: "この返事を声で聞く" }));
    await waitFor(() => expect(ttsCalls.map((call) => call.text)).toEqual(["こっち向いて。"]));
  });

  it("「もっと」のシートに「声で聞く」は無く、吹き出しのボタンでその返事の台詞だけを鳴らす", async () => {
    writeSession();
    stubServer({ autoplay: false, history: savedHistory });
    render(<ChatView characterId="a" characterName="霜月 鈴" />);
    await screen.findByText("こっち向いて。");
    const row = turnRow("こっち向いて。");
    fireEvent.click(within(row).getByRole("button", { name: /この返事の操作/ }));
    expect(screen.queryByRole("button", { name: "声で聞く" })).toBeNull();
    fireEvent.click(within(row).getByRole("button", { name: "この返事を声で聞く" }));
    await waitFor(() => expect(ttsCalls.map((call) => call.text)).toEqual(["こっち向いて。"]));
  });

  it("「＋」の「声で聞く」は返事が無い時は押せず、在ればいちばん新しい返事を鳴らす", async () => {
    stubServer({ autoplay: false });
    const first = render(<ChatView characterId="a" characterName="霜月 鈴" />);
    fireEvent.click(screen.getByRole("button", { name: /ひらく/ }));
    expect(screen.getByRole("button", { name: "声で聞く" })).toBeDisabled();
    first.unmount();

    writeSession();
    stubServer({ autoplay: false, history: savedHistory });
    render(<ChatView characterId="a" characterName="霜月 鈴" />);
    await screen.findByText("こっち向いて。");
    fireEvent.click(screen.getByRole("button", { name: /ひらく/ }));
    fireEvent.click(screen.getByRole("button", { name: "声で聞く" }));
    await waitFor(() => expect(ttsCalls.map((call) => call.text)).toEqual(["こっち向いて。"]));
  });

  it("新しい発言を送ると、鳴っている声と作りかけの要求を止める", async () => {
    writeSession();
    stubServer({ autoplay: false, history: savedHistory });
    render(<ChatView characterId="a" characterName="霜月 鈴" />);
    await screen.findByText("こっち向いて。");
    fireEvent.click(screen.getByRole("button", { name: /ひらく/ }));
    fireEvent.click(screen.getByRole("button", { name: "声で聞く" }));
    await waitFor(() => expect(ttsCalls).toHaveLength(1));
    send("つぎの話");
    expect(ttsCalls[0].signal?.aborted).toBe(true);
    expect(voicePlayer.getState().status).toBe("idle");
  });

  it("声を出せなかった時は、その返事の下に札を出し（帯は出さない）、もう一度で鳴らし直す", async () => {
    writeSession();
    ttsStatus = 503;
    stubServer({ autoplay: false, history: savedHistory });
    render(<ChatView characterId="a" characterName="霜月 鈴" />);
    await screen.findByText("こっち向いて。");
    const row = turnRow("こっち向いて。");
    fireEvent.click(within(row).getByRole("button", { name: "この返事を声で聞く" }));
    const card = await within(row).findByRole("alert");
    expect(card).toHaveTextContent("声を出せませんでした。");
    expect(within(card).queryByRole("button", { name: /閉じる|×/ })).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
    ttsStatus = 200;
    fireEvent.click(within(card).getByRole("button", { name: "もう一度" }));
    await waitFor(() => expect(ttsCalls).toHaveLength(2));
    await waitFor(() => expect(within(row).queryByRole("alert")).toBeNull());
  });
});

describe("初回のひとことの声", () => {
  it("出せなかった時は、ひとことの下に札を出し、もう一度で鳴らし直せる", async () => {
    ttsStatus = 503;
    stubServer({ autoplay: false });
    render(
      <ChatView
        characterId="a"
        characterName="霜月 鈴"
        characterGreeting="<dialogue>待ってた。</dialogue>"
      />,
    );
    await screen.findByText("待ってた。");
    const row = turnRow("待ってた。");
    fireEvent.click(within(row).getByRole("button", { name: "この返事を声で聞く" }));
    const card = await within(row).findByRole("alert");
    expect(card).toHaveTextContent("声を出せませんでした。");
    ttsStatus = 200;
    fireEvent.click(within(card).getByRole("button", { name: "もう一度" }));
    await waitFor(() => expect(within(row).queryByRole("alert")).toBeNull());
  });
});

function writeSession() {
  writeChatSession("a", { version: 1, conversationId: "conversation-a", pending: null });
}
