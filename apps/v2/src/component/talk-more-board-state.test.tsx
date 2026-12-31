// 板 TalkMore（8 状態）と TalkRewrite（11 状態）を、板の状態名で 1 つずつ出して確かめる。
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { writeChatSession } from "../lib/chat-session";
import { voicePlayer } from "../lib/voice-player";
import { failed, pending, stubApi, type Routes } from "../test/api-stub";
import { describeBoard } from "../test/board";

import { ChatView } from "./chat-view";
import { VOICE_SLOW_MS } from "./voice-status-bar";

const reset = () => {
  voicePlayer.stop();
  voicePlayer.resetPlayed();
  cleanup();
  localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
};

// jsdom は音を鳴らせず、クリップボードも持たない。
beforeEach(() => {
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockReturnValue();
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:voice");
  vi.spyOn(URL, "revokeObjectURL").mockReturnValue();
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText: vi.fn(async () => {}) },
    configurable: true,
  });
});
afterEach(reset);

// 画像の全画面表示は Task 22 の持ち物で、まだ画面に無い。
const IMAGE_VIEWER = ["霜月 鈴の画像を全画面で見る"];

const OWN = "ただいま。少しだけ、話を聞いて。";
const REWRITTEN = "ただいま。今日は少し疲れた。\nちょっとだけ、隣にいて。";
const REPLY = "鈴はペンを置き、ソファの端を空けた。\n「ん。…座れば。\nコーヒー、ぬるいけど」";
const LAST_REPLY = "鈴はタブレットを伏せて、こっちを向いた。\n「いいよ。\n締め切り、明日だし」";
const FORKED_REPLY = "鈴はペンを置いて、こちらを向いた。\n「…顔、疲れてる。\nいいよ。こっち来な」";
const BEFORE_REPLY =
  "<narration>鈴は画面から目を離さずに、片手だけ上げた。</narration><dialogue>「…おかえり。\n遅かったじゃん」</dialogue>";
const INNER = "<inner>足音で、もう分かってた。</inner>";

const actionSchema = z.object({ action: z.string(), messageId: z.string().optional() });

type Options = {
  // 前のターンも在る会話（書き直し・戻るの板）。
  earlier?: boolean;
  // 別の返事の数。1 なら送りは出ない。
  replies?: number;
  rewoundFrom?: number;
  routes?: Routes;
};

// 枝の操作を覚えて、次の読み込みに返すサーバの代わり。
const server = ({ earlier, replies = 3, rewoundFrom, routes = [] }: Options) => {
  const texts = [REPLY, REPLY, LAST_REPLY];
  const state = {
    own: OWN,
    ownId: "u1",
    siblings: Array.from({ length: replies }, (_, index) => ({
      id: `b${index + 1}`,
      content: texts[index] ?? REPLY,
    })),
    active: Math.min(2, replies),
    rewoundFrom: rewoundFrom ?? null,
    truncated: false,
  };
  const current = () => state.siblings[state.active - 1] ?? { id: "b1", content: REPLY };
  const history = () => {
    const before = earlier
      ? [
          { id: "u0", turn: 1, role: "user", content: "こんばんは" },
          {
            id: "a0",
            turn: 1,
            role: "assistant",
            content: state.truncated ? `${BEFORE_REPLY}${INNER}` : BEFORE_REPLY,
          },
        ]
      : [];
    // 画像は前のターン。発言と返事は実物と同じく同じターンに置く。
    const turn = earlier ? 3 : 2;
    const rows = state.truncated
      ? []
      : [
          {
            id: "i1",
            turn: turn - 1,
            role: "assistant",
            content: "",
            imageUrl: "/api/media/i1",
            mediaKind: "image",
          },
          { id: state.ownId, turn, role: "user", content: state.own },
          { id: current().id, turn, role: "assistant", content: current().content },
        ];
    return Response.json({
      turn: turn + 1,
      history: [...before, ...rows],
      rewoundFrom: state.rewoundFrom,
    });
  };
  const list = () =>
    Response.json({
      siblings: state.siblings.map((item, index) => ({
        ...item,
        branchNo: index,
        active: index + 1 === state.active,
      })),
    });
  const branch = (_url: string, init?: RequestInit) => {
    if (init?.method !== "POST") return list();
    const body = actionSchema.parse(JSON.parse(String(init.body)));
    if (body.action === "activate") {
      const index = state.siblings.findIndex((item) => item.id === body.messageId);
      if (index >= 0) state.active = index + 1;
      if (body.messageId === "u1") {
        state.ownId = "u1";
        state.own = OWN;
      }
      return Response.json({ ok: true });
    }
    if (body.action === "rewrite") {
      state.ownId = "u1b";
      state.own = REWRITTEN;
      return Response.json({ messageId: "u1b" });
    }
    if (body.action === "regenerate") {
      // 実物と同じく、作り直すたびに新しい返事が 1 つ増えて並びを返す。
      state.siblings.push({ id: `new${state.siblings.length}`, content: FORKED_REPLY });
      state.active = state.siblings.length;
      return list();
    }
    if (body.action === "truncate") {
      state.truncated = true;
      state.rewoundFrom = 3;
    }
    if (body.action === "restore") state.rewoundFrom = null;
    return Response.json({ ok: true });
  };
  return stubApi([
    ...routes,
    ["/history", history],
    ["/branch", branch],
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
    ["/suggest", { suggestions: ["隣に座る", "ぐちを言う", "もらうよ", "今日のこと話す"] }],
    ["/marks", { marks: [] }],
    ["/api/", { settings: { enabled: false }, memories: [], foreshadows: [], state: "done" }],
  ]);
};

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const click = (name: string | RegExp) => fireEvent.click(button(name));
const found = (text: string | RegExp) => screen.findByText(text);

const open = async (options: Options = {}) => {
  writeChatSession("a", { version: 1, conversationId: "conversation-a", pending: null });
  const fetchMock = server(options);
  render(<ChatView characterId="a" characterName="霜月 鈴" onCallOpen={() => {}} />);
  await screen.findByRole("button", { name: "再生成" });
  await screen.findByText("隣に座る").catch(() => {});
  if ((options.replies ?? 3) > 1) await screen.findByRole("button", { name: "次の返事" });
  return fetchMock;
};

const replyActions = () => click("もっと（この返事の操作）");
const ownActions = () => {
  const own = screen.getAllByRole("button", { name: "自分の発言の操作（書き直す・ここから戻る）" });
  const last = own.at(-1);
  if (!last) throw new Error("自分の発言の操作が無い");
  fireEvent.click(last);
};

const startRewrite = async (options: Options = {}) => {
  const fetchMock = await open(options);
  ownActions();
  click("書き直す");
  return fetchMock;
};
const typeRewrite = (value: string) =>
  fireEvent.change(screen.getByRole("textbox", { name: "発言を書き直す" }), { target: { value } });
const confirmRewrite = async (options: Options = {}) => {
  const fetchMock = await startRewrite(options);
  typeRewrite(REWRITTEN);
  click("書き直す");
  return fetchMock;
};
const fork = async () => {
  await confirmRewrite();
  click(/流れを分けて再生成/);
  await found("ここから別の流れ");
  await found(/顔、疲れてる/);
};

// 声の用意が終わらない状態。
const preparing: Routes = [["/api/tts", pending]];

const branchFails =
  (...actions: string[]) =>
  (_url: string, init?: RequestInit) => {
    if (init?.method !== "POST") {
      return Response.json({
        siblings: [1, 2, 3].map((n) => ({
          id: `b${n}`,
          branchNo: n - 1,
          active: n === 2,
          content: REPLY,
        })),
      });
    }
    const body = actionSchema.parse(JSON.parse(String(init.body)));
    return actions.includes(body.action)
      ? Response.json({ message: "失敗" }, { status: 500 })
      : Response.json({ messageId: "u1b", ok: true });
  };

const missingConversation = async () => {
  writeChatSession("b", { version: 1, conversationId: "conversation-b", pending: null });
  stubApi([["/history", failed(404)]]);
  render(<ChatView characterId="b" characterName="霜月 鈴" />);
  await found("この会話が見つかりませんでした。");
};

describeBoard("TalkMore", {
  "返事の「…」を開いた時": {
    show: async () => {
      await open();
      replyActions();
    },
    sample: IMAGE_VIEWER,
  },
  "印を付けた時・コピーした直後": {
    show: async () => {
      await open({
        routes: [
          ["POST /api/chat/a/marks", { marks: [{ messageId: "b2", kind: "bookmark", value: 1 }] }],
        ],
      });
      replyActions();
      click("しおりを付ける");
      await found("しおり済み");
      click("コピー");
      await found("コピーしました");
    },
  },
  別の返事を最後まで切り替えた時: {
    show: async () => {
      await open();
      click("次の返事");
      await found("3/3");
      await found(/タブレットを伏せて/);
    },
  },
  声を用意している時: {
    show: async () => {
      await open({ routes: preparing });
      click("この返事を声で聞く");
      await found("鈴の声を用意しています");
    },
  },
  声の用意に時間がかかっている時: {
    show: async () => {
      await open({ routes: preparing });
      vi.useFakeTimers();
      click("この返事を声で聞く");
      await act(() => vi.advanceTimersByTimeAsync(VOICE_SLOW_MS));
    },
  },
  声で聞いている時: {
    show: async () => {
      await open({ routes: [["/api/tts", () => new Response(new Blob(["RIFF"]))]] });
      click("この返事を声で聞く");
      await found("鈴の声で聞いています");
    },
  },
  別の返事がまだ無い時: {
    show: async () => {
      await open({ replies: 1 });
      expect(screen.queryByRole("button", { name: "次の返事" })).toBeNull();
    },
  },
  うまくいかなかった時: {
    show: async () => {
      await open({
        routes: [
          ["/branch", branchFails("regenerate", "activate")],
          ["POST /api/chat/a/marks", failed(500)],
        ],
      });
      click("再生成");
      await found("返事をつくれませんでした。");
      click("次の返事");
      await found("別の返事を出せませんでした。");
      replyActions();
      click("しおりを付ける");
      await found("しおりを付けられませんでした。");
      replyActions();
      click("良い");
      await found("評価を残せませんでした。");
      vi.mocked(navigator.clipboard.writeText).mockRejectedValue(new Error("denied"));
      replyActions();
      click("コピー");
      await found("文をコピーできませんでした。");
      await missingConversation();
    },
  },
});

describeBoard("TalkRewrite", {
  "自分の発言の「…」を開いた時": {
    show: async () => {
      await open();
      ownActions();
    },
    sample: IMAGE_VIEWER,
  },
  書き直している時: {
    show: async () => {
      await startRewrite({ earlier: true });
      typeRewrite(REWRITTEN.replace("\n", ""));
    },
  },
  書き直す文が長すぎる時: {
    show: async () => {
      await startRewrite({ earlier: true });
      typeRewrite("あ".repeat(20_020));
      expect(button("書き直す")).toBeDisabled();
    },
  },
  空のまま書き直そうとした時: {
    show: async () => {
      await startRewrite({ earlier: true });
      typeRewrite("");
      click("書き直す");
    },
  },
  書き直すを押した時: {
    show: async () => {
      await confirmRewrite();
    },
  },
  流れを分けている間: {
    show: async () => {
      await confirmRewrite({
        routes: [["POST /api/chat/a/branch", pending]],
      });
      click(/流れを分けて再生成/);
      await found("流れを分けています");
    },
  },
  流れを分けて再生成したあと: {
    show: async () => {
      await fork();
    },
  },
  元の流れへ戻った時: {
    show: async () => {
      await fork();
      click("元の流れへ");
      await found("ここから元の流れ");
      await found("2/3");
    },
  },
  流れを分けられなかった時: {
    show: async () => {
      await confirmRewrite({ routes: [["/branch", branchFails("rewrite")]] });
      click(/流れを分けて再生成/);
      await found("流れを分けられませんでした。");
    },
  },
  ここから戻ったあと: {
    show: async () => {
      await open({ earlier: true });
      ownActions();
      click("ここから戻る");
      await found("ここから先を戻しました");
      await found("足音で、もう分かってた。");
      await screen.findByRole("button", { name: "再生成" });
    },
  },
  うまくいかなかった時: {
    show: async () => {
      await open({
        rewoundFrom: 3,
        routes: [["/branch", branchFails("rewrite", "truncate", "restore")]],
      });
      ownActions();
      click("書き直す");
      click("書き直す");
      click("このまま再生成");
      await found("発言を書き直せませんでした。");
      ownActions();
      click("ここから戻る");
      await found("ここから戻れませんでした。");
      click("ここから続ける");
      await found("ここから続けられませんでした。");
      await missingConversation();
    },
  },
});

describe("板の外の動き", () => {
  const actions = (fetchMock: ReturnType<typeof stubApi>) =>
    fetchMock.mock.calls
      .filter(([url, init]) => String(url).includes("/branch") && init?.method === "POST")
      .map(([, init]) => actionSchema.parse(JSON.parse(String(init?.body))).action);

  it("このまま再生成は、分かれ目を出さずに書き直して作り直す", async () => {
    const fetchMock = await confirmRewrite();
    click("このまま再生成");
    await found(/顔、疲れてる/);
    expect(actions(fetchMock)).toEqual(["rewrite", "regenerate"]);
    expect(screen.queryByRole("button", { name: "元の流れへ" })).toBeNull();
  });

  it("分けた流れでは、今居る流れの返事だけを数える", async () => {
    await fork();
    expect(screen.queryByRole("button", { name: "次の返事" })).toBeNull();
  });

  it("元の流れで作り直した返事は、前の返事へ移った後も戻れる", async () => {
    await fork();
    click("元の流れへ");
    await found("2/3");
    click("再生成");
    await found("4/4");
    click("前の返事");
    await found("3/4");
    click("次の返事");
    await found("4/4");
  });

  it("確かめで「やめる」と、何も送らずに欄へ戻る", async () => {
    const fetchMock = await confirmRewrite();
    click("やめる");
    expect(screen.getByRole("textbox", { name: "発言を書き直す" })).toHaveValue(REWRITTEN);
    expect(actions(fetchMock)).toEqual([]);
  });

  it("作り直しだけ失敗した時の「もう一度」は、書き直しを繰り返さない", async () => {
    const fetchMock = await confirmRewrite({
      routes: [["/branch", branchFails("regenerate")]],
    });
    click("このまま再生成");
    await found("返事をつくれませんでした。");
    click("もう一度");
    await waitFor(() =>
      expect(actions(fetchMock)).toEqual(["rewrite", "regenerate", "regenerate"]),
    );
  });

  it("開き直した会話にも、戻した所の「ここから続ける」が残る", async () => {
    const fetchMock = await open({ rewoundFrom: 3 });
    expect(await found("ここから先を戻しました")).toBeInTheDocument();
    click("ここから続ける");
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "ここから続ける" })).toBeNull(),
    );
    expect(actions(fetchMock)).toEqual(["restore"]);
  });
});
