// 板 TalkError の状態を 1 つ残らず出して、板の文と出口の操作を確かめる。
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { writeChatSession } from "../lib/chat-session";
import { voicePlayer } from "../lib/voice-player";
import { failed, offline, pending, stubApi, type Routes } from "../test/api-stub";
import { describeBoard } from "../test/board";

import { ChatView } from "./chat-view";

// 画面だけを描くので、router のリンクはふつうのリンクに置き換える。
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children: React.ReactNode }) => <a href="/memory">{children}</a>,
}));

// jsdom は音を鳴らせん。
beforeEach(() => {
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockReturnValue();
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:voice");
  vi.spyOn(URL, "revokeObjectURL").mockReturnValue();
});

const reset = () => {
  voicePlayer.stop();
  voicePlayer.resetPlayed();
  cleanup();
  // 声の状態の写しは、画面の外へ置いた分を自分で外す。
  document.body.replaceChildren();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
};
afterEach(reset);

const frame = (event: string, data: Record<string, unknown>, id: number) =>
  `id: ${id}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

// 塊は公開の形（判定つき）でないと画面が受け取らない。
const chunk = (seq: number, text: string) =>
  frame(
    "chunk",
    {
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
    },
    seq + 2,
  );

const stream =
  (...frames: string[]) =>
  () =>
    new Response(frames.join(""));

const attempt = frame("attempt", { attempt: 1 }, 1);
const failure = (id: number) => frame("error", { message: "失敗", terminal: true }, id);

const dialogue = (text: string) => `<dialogue>「${text}」</dialogue>`;
const narration = (text: string) => `<narration>${text}</narration>`;

const OWN = "ただいま。少し話せる？";
const BEFORE = `${narration("鈴は画面から目を離さずに、片手だけ上げた。")}${dialogue("…おかえり。\n遅かったじゃん")}`;
const REPLY = `${narration("鈴はペンを置き、ソファの端を空けた。")}${dialogue("ん。…座れば。\nコーヒー、ぬるいけど")}<inner>少し眠い。</inner>`;
const answered = [
  { id: "u1", turn: 1, role: "user", content: OWN },
  { id: "a1", turn: 1, role: "assistant", content: REPLY },
];
const FIRST_CHIPS = ["ごめん", "残業だった", "待ってた？", "コーヒーある？"];
const NEXT_CHIPS = ["隣に座る", "ぐちを言う", "もらうよ", "今日のこと話す"];

type Options = {
  history?: typeof answered;
  greeting?: string;
  suggestions?: string[];
  routes?: Routes;
};

const open = ({ history = [], greeting, suggestions = [], routes = [] }: Options) => {
  writeChatSession("a", { version: 1, conversationId: "conversation-a", pending: null });
  const fetchMock = stubApi([
    ...routes,
    ["/history", { turn: history.length ? 2 : 1, history }],
    ["/suggest", { suggestions }],
    [
      "/ledger",
      {
        ledger: {
          phase: "intimate",
          location: "鈴の部屋",
          time: "金曜の夜",
          present: [],
          clothing: {},
          position: null,
          lastEvents: [],
          items: {},
        },
      },
    ],
    ["/branch?", { siblings: [] }],
    ["/marks", { marks: [] }],
    ["/learned", { state: "done", memories: [] }],
    ["/api/settings", { safeMode: false }],
    ["/api/", {}],
  ]);
  render(
    <ChatView
      characterId="a"
      characterName="霜月 鈴"
      characterGreeting={greeting}
      onCallOpen={() => {}}
    />,
  );
  return fetchMock;
};

type Fetched = ReturnType<typeof open>;

// 送信の道だけを数える（候補・取り下げ・止めるは同じ頭を持つ）。
const sends = (fetchMock: Fetched) =>
  fetchMock.mock.calls.filter(
    ([url, init]) => String(url) === "/api/chat/a" && init?.method === "POST",
  ).length;

const input = () => screen.findByRole("textbox", { name: "メッセージ" });
const found = (name: string | RegExp) => screen.findByRole("button", { name });
const press = async (name: string) => fireEvent.click(await found(name));

const send = async (text = OWN) => {
  const box = await input();
  await waitFor(() => expect(box).toBeEnabled());
  await act(async () => Promise.resolve());
  fireEvent.change(box, { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "送信" }));
};

// 会話のはじめの 1 行と候補が出ている所から送る。
const sendFromStart = async (reply: Routes[number][1], routes: Routes = []) => {
  const fetchMock = open({
    greeting: BEFORE,
    suggestions: FIRST_CHIPS,
    routes: [...routes, ["POST /api/chat/a", reply]],
  });
  await found("コーヒーある？");
  await found(/いまの場面を開く 金曜の夜/);
  await send();
  return fetchMock;
};

// 「/suggest」などは送信の道を含むので、先に当てる。
const AROUND: Routes = [["/suggest", { suggestions: FIRST_CHIPS }]];

const sendFailed = async () => {
  const fetchMock = await sendFromStart(failed(500), AROUND);
  await found("入力に戻す");
  return fetchMock;
};

const openAnswered = async (options: Options = {}) => {
  const fetchMock = open({ history: answered, ...options });
  await found("再生成");
  return fetchMock;
};

const unanswered = async (...frames: string[]) => {
  const fetchMock = await sendFromStart(stream(...frames), AROUND);
  await found("もう一度");
  return fetchMock;
};

describeBoard("TalkError", {
  送れなかった時: {
    show: async () => {
      expect(sends(await sendFailed())).toBe(1);
    },
  },
  送り直している時: {
    show: async () => {
      let calls = 0;
      const fetchMock = await sendFromStart(
        () => (calls++ === 0 ? Response.json({}, { status: 500 }) : pending()),
        AROUND,
      );
      await press("もう一度");
      await screen.findByText("送り直しています");
      expect(sends(fetchMock)).toBe(2);
    },
  },
  返事が届かなかった時: {
    show: async () => {
      expect(sends(await unanswered(attempt, failure(2)))).toBe(1);
    },
  },
  返事が途中で止まった時: {
    show: async () => {
      const fetchMock = await unanswered(
        attempt,
        chunk(0, narration("鈴はペンを置き、ソファの端を空けた。")),
        chunk(1, "<dialogue>「ん。…座れば。</dialogue>"),
        failure(4),
      );
      expect(sends(fetchMock)).toBe(1);
    },
  },
  もう一度送れない時: {
    show: async () => {
      const fetchMock = await sendFromStart(failed(422), AROUND);
      await found("入力に戻す");
      expect(sends(fetchMock)).toBe(1);
    },
  },
  "長すぎる 1 通を送ろうとした時": {
    show: async () => {
      const fetchMock = await openAnswered();
      fireEvent.change(await input(), { target: { value: "あ".repeat(20_119) } });
      expect(screen.getByRole("button", { name: "送信" })).toBeDisabled();
      expect(sends(fetchMock)).toBe(0);
    },
  },
  入力に戻したあと: {
    show: async () => {
      const fetchMock = await sendFromStart(failed(500), [
        ...AROUND,
        [
          "/withdraw",
          { history: [], turn: 1, storedTurn: null, hasMore: false, nextBeforeTurn: null },
        ],
      ]);
      await press("入力に戻す");
      await waitFor(async () => expect(await input()).toHaveValue(OWN));
      await found("コーヒーある？");
      expect(sends(fetchMock)).toBe(1);
    },
  },
  オフラインの時: {
    show: async () => {
      const fetchMock = open({ greeting: BEFORE, suggestions: FIRST_CHIPS });
      await found("コーヒーある？");
      await found(/いまの場面を開く 金曜の夜/);
      vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
      await send();
      await screen.findByText("オフラインです。");
      expect(sends(fetchMock)).toBe(0);
    },
  },
  返事の候補を出せなかった時: {
    show: async () => {
      const fetchMock = await openAnswered({ routes: [["/suggest", failed(500)]] });
      await screen.findByText("候補を出せませんでした");
      expect(sends(fetchMock)).toBe(0);
    },
  },
  心の声を出せなかった時: {
    show: async () => {
      const fetchMock = await openAnswered({
        suggestions: NEXT_CHIPS,
        routes: [["/api/settings", failed(500)]],
      });
      await screen.findByText("心の声を出せませんでした。");
      await found("今日のこと話す");
      expect(sends(fetchMock)).toBe(0);
    },
  },
  声で聞けなかった時: {
    // 板は 2 つの失敗を並べる。画面の声は 1 度に 1 つなので、1 つ目の札を写して残す。
    show: async () => {
      let calls = 0;
      const fetchMock = await openAnswered({
        routes: [
          [
            "/api/tts",
            () =>
              calls++ === 0
                ? Response.json({}, { status: 500 })
                : new Response(new Blob(["RIFF"], { type: "audio/wav" })),
          ],
        ],
      });
      await press("この返事を声で聞く");
      const first = (await screen.findByText("声を出せませんでした。")).closest("[role=alert]");
      if (!(first instanceof HTMLElement)) throw new Error("札が無い");
      document.body.appendChild(first.cloneNode(true));
      fireEvent.click(within(first).getByRole("button", { name: "もう一度" }));
      await screen.findByText("鈴の声で聞いています");
      // 鳴らし手は要素を 1 つ使い回すので、play を呼ばれた要素へ失敗を起こす。
      const media = vi.mocked(HTMLMediaElement.prototype.play).mock.contexts.at(-1);
      if (!(media instanceof HTMLMediaElement)) throw new Error("鳴らした要素が無い");
      act(() => void media.dispatchEvent(new Event("error")));
      await screen.findByText("声が途中で止まりました。");
      expect(sends(fetchMock)).toBe(0);
    },
  },
});

describe("板 TalkError の出口", () => {
  it("送れなかった時: 打った文は「入力に戻す」まで残り、戻すと入力欄に入る", async () => {
    await sendFromStart(failed(500), [
      ...AROUND,
      [
        "/withdraw",
        { history: [], turn: 1, storedTurn: null, hasMore: false, nextBeforeTurn: null },
      ],
    ]);
    expect(await screen.findByText(OWN)).toBeInTheDocument();
    await press("入力に戻す");
    await waitFor(async () => expect(await input()).toHaveValue(OWN));
  });

  it("届かなかった発言の「書き直す」は、取り下げて入力欄へ戻す", async () => {
    await sendFromStart(stream(attempt, failure(2)), [
      ...AROUND,
      [
        "/withdraw",
        { history: [], turn: 1, storedTurn: null, hasMore: false, nextBeforeTurn: null },
      ],
    ]);
    await press("自分の発言の操作（書き直す・ここから戻る）");
    await press("書き直す");
    await waitFor(async () => expect(await input()).toHaveValue(OWN));
  });

  it("「書き直す」の取り下げが通信切れなら知らせ、やり直せたら消して入力欄へ戻す", async () => {
    let calls = 0;
    await sendFromStart(stream(attempt, failure(2)), [
      ...AROUND,
      [
        "/withdraw",
        () =>
          calls++ === 0
            ? offline()
            : Response.json({
                history: [],
                turn: 1,
                storedTurn: null,
                hasMore: false,
                nextBeforeTurn: null,
              }),
      ],
    ]);
    await press("自分の発言の操作（書き直す・ここから戻る）");
    await press("書き直す");
    await screen.findByText("入力を戻せませんでした。再試行してください。");
    expect(screen.getByText(OWN)).toBeInTheDocument();
    await press("自分の発言の操作（書き直す・ここから戻る）");
    await press("書き直す");
    await waitFor(async () => expect(await input()).toHaveValue(OWN));
    expect(
      screen.queryByText("入力を戻せませんでした。再試行してください。"),
    ).not.toBeInTheDocument();
  });

  it("心の声の設定を読めるまで中身は出さず、「もう一度」で読めると出る", async () => {
    let calls = 0;
    await openAnswered({
      routes: [
        [
          "/api/settings",
          () =>
            calls++ === 0 ? Response.json({}, { status: 500 }) : Response.json({ safeMode: false }),
        ],
      ],
    });
    await screen.findByText("心の声を出せませんでした。");
    expect(screen.queryByText("少し眠い。")).toBeNull();
    await press("もう一度");
    expect(await screen.findByText("少し眠い。")).toBeInTheDocument();
    expect(screen.queryByText("心の声を出せませんでした。")).toBeNull();
  });

  it("心の声を切っている時は、読めなくても札を出さない", async () => {
    localStorage.setItem("v2-inner-voice", "0");
    await openAnswered({ routes: [["/api/settings", failed(500)]] });
    expect(screen.queryByText("心の声を出せませんでした。")).toBeNull();
  });
});
