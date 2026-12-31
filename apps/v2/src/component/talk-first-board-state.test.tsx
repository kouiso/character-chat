// 板 TalkFirst と TalkWaiting の状態を 1 つ残らず出して、板の文が画面に在ることを確かめる。
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, vi } from "vitest";

import { writeChatSession } from "../lib/chat-session";
import { offline, pending, stubApi, failed, type Routes } from "../test/api-stub";
import { describeBoard } from "../test/board";

import { ChatView } from "./chat-view";
import { TalkRouteGone } from "./talk-route-state";

// 画面だけを描くので、router のリンクはふつうのリンクに置き換える。
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to, ...props }: React.ComponentProps<"a"> & { to: string }) => (
    <a {...props} href={to}>
      {children}
    </a>
  ),
  useRouter: () => ({ invalidate: async () => {} }),
}));

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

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

// 出来事を流したまま開いておく返事。
const openStream =
  (...frames: string[]) =>
  () =>
    new Response(
      new ReadableStream({
        start: (controller) => {
          controller.enqueue(new TextEncoder().encode(frames.join("")));
        },
      }),
    );

const dialogue = (text: string) => `<dialogue>「${text}」</dialogue>`;
const narration = (text: string) => `<narration>${text}</narration>`;

type Row = { id: string; turn: number; role: "user" | "assistant"; content: string };

const userRow = (content: string): Row => ({ id: "u1", turn: 1, role: "user", content });
const replyRow = (content: string): Row => ({ id: "a1", turn: 1, role: "assistant", content });

const ledger = (time: string, location: string, phase = "conversation") => ({
  ledger: {
    phase,
    location,
    time,
    present: [],
    clothing: {},
    position: null,
    lastEvents: [],
    items: {},
  },
});

const historyOf = (history: Row[]) => ({ turn: history.length ? 2 : 1, history });

type Options = {
  name?: string;
  greeting?: string;
  tags?: string[];
  history?: Row[];
  scene?: ReturnType<typeof ledger>;
  suggestions?: string[];
  newChat?: boolean;
  routes?: Routes;
};

// 先に保留を書いた状態はそのまま使う。
const seedSession = (newChat: boolean) => {
  if (newChat) localStorage.setItem("v2-new-chat:a:key", "conversation-a");
  if (localStorage.getItem("v2-chat-session:a") === null) {
    writeChatSession("a", { version: 1, conversationId: "conversation-a", pending: null });
  }
};

const open = ({
  name = "霜月 鈴",
  greeting,
  tags,
  history = [],
  scene,
  suggestions = [],
  newChat = false,
  routes = [],
}: Options = {}) => {
  seedSession(newChat);
  const fetchMock = stubApi([
    ...routes,
    ["/history", historyOf(history)],
    ["/suggest", { suggestions }],
    ["/ledger", scene ?? { ledger: null }],
    ["/conversations", { conversations: [] }],
    ["/branch?", { siblings: [] }],
    ["/marks", { marks: [] }],
    ["/learned", { state: "done", memories: [] }],
    ["/api/settings", { safeMode: false }],
    ["/api/", {}],
  ]);
  render(
    <ChatView
      characterId="a"
      characterName={name}
      characterGreeting={greeting}
      characterTags={tags}
      newConversationKey={newChat ? "key" : undefined}
      onCallOpen={() => {}}
    />,
  );
  return fetchMock;
};

// 書いている途中のはじまりを、開き直した形で出す。
const openOpening = (events: Routes[number][1], options: Options = {}) => {
  writeChatSession("a", {
    version: 1,
    conversationId: "conversation-a",
    pending: {
      requestId: "request-a",
      conversationId: "conversation-a",
      characterId: "a",
      text: "はじまり",
      baseTurn: 1,
      accepted: true,
      opening: { relation: "" },
    },
  });
  open({
    name: "さくら",
    scene: ledger("夜", "いつもの居酒屋"),
    ...options,
    routes: [["/events", events]],
  });
};

const slowAfter = async (ms: number, show: () => void) => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  show();
  await act(() => vi.advanceTimersByTimeAsync(ms));
};

const found = (name: string | RegExp) => screen.findByRole("button", { name });

// はじまりを書いている間は場面の記録がまだ無い。板の時と場所は見本なので比べない。
const NO_SCENE_YET = ["夜・いつもの居酒屋", "いまの場面を開く 夜・いつもの居酒屋"];
// 時と場所が無くても、場面を開くボタンは在る。
const sceneButtonShown = () => found(/^いまの場面を開く/);

describeBoard("TalkFirst", {
  はじめての会話: {
    show: async () => {
      open({
        name: "ひなた",
        greeting: `${narration("ベンチに座っていたひなたが、顔を上げた。")}${dialogue(
          "あ…おはようございます。\n夜勤明けです。\n少し付き合って？",
        )}<inner>眠いのに、まだ帰りたくない。</inner>`,
        tags: ["夜勤明けの看護師", "初対面"],
        scene: ledger("朝", "駅前のベンチ"),
        suggestions: ["おつかれ", "おごるよ", "駅まで歩く", "眠くないの？"],
        newChat: true,
      });
      await found("眠くないの？");
      await screen.findByText("眠いのに、まだ帰りたくない。");
      await found(/いまの場面を開く 朝/);
    },
  },
  "前に話した子と、新しく話し始めた時": {
    show: async () => {
      open({
        greeting: `${narration("鈴はイヤホンを片方だけ外して、顔を上げた。")}${dialogue(
          "…ん。来たんだ。\n今日は、何する？",
        )}`,
        scene: ledger("土曜の昼", "鈴の部屋"),
        suggestions: ["顔見に来た", "何描いてる", "ひま？", "となり座っていい？"],
        newChat: true,
        routes: [
          ["/conversations", { conversations: [{ id: "old", name: "会話", updatedAt: 1 }] }],
          [
            "conversationId=old",
            historyOf([userRow("ただいま"), replyRow(dialogue("…起きてる？ 鍵、開けといた"))]),
          ],
        ],
      });
      await found("となり座っていい？");
      await screen.findByText("ゆうべのつづき");
      await found(/いまの場面を開く 土曜の昼/);
    },
  },
  はじまりを書いている時: {
    show: async () => {
      openOpening(pending);
      await screen.findByRole("status", { name: "はじまりを書いています" });
      await sceneButtonShown();
    },
    sample: NO_SCENE_YET,
  },
  はじまりを書くのに時間がかかっている時: {
    show: async () => {
      await slowAfter(15_000, () => openOpening(openStream(frame("attempt", { attempt: 1 }, 1))));
      await sceneButtonShown();
    },
    sample: NO_SCENE_YET,
  },
  はじまりを書けなかった時: {
    show: async () => {
      openOpening(
        openStream(
          frame("attempt", { attempt: 1 }, 1),
          frame("error", { message: "失敗", terminal: true }, 2),
        ),
      );
      await screen.findByText("はじまりを書けませんでした。");
      await found(/いまの場面を開く 夜/);
    },
  },
  会話を読み込んでいる時: {
    show: async () => {
      open({ greeting: "こんにちは。", routes: [["/history", pending]] });
      await screen.findByRole("status", { name: "読み込んでいます" });
    },
  },
  読み込みが長引いた時: {
    show: async () => {
      await slowAfter(5_000, () => open({ routes: [["/history", pending]] }));
      await screen.findByText("時間がかかっています。");
    },
  },
  会話を読み込めなかった時: {
    show: async () => {
      open({ routes: [["/history", failed(500)]] });
      await found("もう一度");
    },
  },
  オフラインで読み込めなかった時: {
    show: async () => {
      vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
      open({ routes: [["/history", offline]] });
      await found("もう一度");
    },
  },
  // 子が消えた会話は route の loader が 404 にして、この画面を出す。
  この子がもう居ない時: {
    show: () => {
      render(<TalkRouteGone />);
    },
  },
});

const OWN = "ただいま。少しだけ、話を聞いて。";
const ROOM = ledger("金曜の夜", "鈴の部屋", "intimate");
const BEFORE = replyRow(
  `${narration("鈴は画面から目を離さずに、片手だけ上げた。")}${dialogue("…おかえり。\n遅かったじゃん")}`,
);
const REPLY = `${narration("鈴はペンを置き、ソファの端を空けた。")}${dialogue(
  "ん。…座れば。\nコーヒー、ぬるいけど",
)}`;
const answered = [userRow(OWN), replyRow(REPLY)];

const send = async () => {
  const input = await screen.findByRole("textbox", { name: "メッセージ" });
  await waitFor(() => expect(input).toBeEnabled());
  await act(async () => Promise.resolve());
  fireEvent.change(input, { target: { value: OWN } });
  fireEvent.click(screen.getByRole("button", { name: "送信" }));
};

const type = (value: string) =>
  fireEvent.change(screen.getByRole("textbox", { name: "メッセージ" }), { target: { value } });

// 会話の前の返事がある所から送る。
const sendWith = async (reply: Routes[number][1]) => {
  open({
    history: [{ ...BEFORE, turn: 0, id: "a0" }],
    scene: ROOM,
    routes: [["POST /api/chat/a", reply]],
  });
  await screen.findByText("鈴は画面から目を離さずに、片手だけ上げた。");
  await found(/いまの場面を開く 金曜の夜/);
  await send();
};

const arriving = openStream(
  frame("attempt", { attempt: 1 }, 1),
  chunk(0, narration("鈴はペンを置き、ソファの端を空けた。")),
  chunk(1, dialogue("ん。…座れば。")),
);

describeBoard("TalkWaiting", {
  送った直後: {
    show: async () => {
      await sendWith(openStream(frame("attempt", { attempt: 1 }, 1)));
      await screen.findByRole("status", { name: "返事を書いています" });
    },
  },
  文が届きはじめた時: {
    show: async () => {
      await sendWith(
        openStream(
          frame("attempt", { attempt: 1 }, 1),
          chunk(0, narration("鈴はペンを置き、ソファの端を空けた。")),
          chunk(1, "<dialogue>「ん。…座れば。</dialogue>"),
          // 3 つ目はまだ先にして、続きを待つ点が出た形にする。
          chunk(2, dialogue("コーヒー、ぬるいけど")),
          frame(
            "done",
            {
              conversationId: "conversation-a",
              turn: 1,
              generationId: null,
              sendAt: [0, 0, 60_000],
            },
            5,
          ),
        ),
      );
      await screen.findByText("鈴はペンを置き、ソファの端を空けた。");
      type("今日はね、");
    },
  },
  長くかかっている時: {
    show: async () => {
      await slowAfter(0, () => {});
      await sendWith(openStream(frame("attempt", { attempt: 1 }, 1)));
      await act(() => vi.advanceTimersByTimeAsync(15_000));
    },
  },
  返事を再生成している時: {
    show: async () => {
      open({ history: answered, routes: [["POST /api/chat/a/branch", pending]] });
      fireEvent.click(await found("再生成"));
      await screen.findByText("別の返事を書いています");
    },
  },
  届いたあと: {
    show: async () => {
      open({
        history: answered,
        suggestions: ["隣に座る", "ぐちを言う", "もらうよ", "今日のこと話す"],
        routes: [
          [
            "/learned",
            {
              state: "done",
              memories: [{ id: "m1", content: "帰りが遅かったこと", kind: "fact", pinned: false }],
            },
          ],
        ],
      });
      await found("今日のこと話す");
      await screen.findByText("覚えた：帰りが遅かったこと");
      type("今日はね、");
    },
  },
  "「止める」を押したあと": {
    show: async () => {
      open({
        history: answered,
        routes: [
          ["/stop", { outcome: "truncated", turn: 1 }],
          ["POST /api/chat/a", arriving],
        ],
      });
      await screen.findByText("鈴はペンを置き、ソファの端を空けた。");
      await send();
      fireEvent.click(await found("返事を止める"));
      await screen.findByText("ここで止めました");
    },
  },
  長い発言と長い返事: {
    show: async () => {
      open({
        history: [
          userRow(
            "ただいま。今日は朝から会議が三つ続いて、昼も食べそこねて、帰りの電車は止まるし、駅からの道で雨にも降られた。とにかく、だれかに聞いてほしかった。",
          ),
          replyRow(
            `${narration(
              "鈴はタブレットを伏せ、ひざの毛布を半分こっちへ寄こした。濡れた上着に気づくと、黙って立ち上がり、タオルを一枚持って戻ってくる。",
            )}${dialogue(
              "…はい、これ。頭、ちゃんと拭いて。\n会議三つって、それもう罰ゲームじゃん。昼も抜きとか、ばかなの。\n…お湯わかすから。カップ麺でよければ、あるけど",
            )}${narration("言い方はそっけないのに、台所へ向かう足は速かった。")}${dialogue(
              "で、どの会議がいちばん最悪だった？\n順番に聞くから",
            )}`,
          ),
        ],
        suggestions: ["二つめ", "ありがとう", "麺、ほしい", "鈴はどうだった？"],
      });
      await found("鈴はどうだった？");
      await found("再生成");
    },
  },
  返事の候補を切っている時: {
    show: async () => {
      localStorage.setItem("v2-suggest:a", "0");
      open({ history: answered });
      await found("再生成");
    },
  },
});
