// 板 GroupTalk の 19 状態を、板の状態名で 1 つずつ出して確かめる。
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { encodeGroupEvent, type GroupEvent } from "../lib/group-event";
import { Route } from "../routes/groups/$id";
import { failed, pending, stubApi, type Routes } from "../test/api-stub";
import { describeBoard } from "../test/board";
import { renderAt } from "../test/render-at";

import { GroupTalk } from "./group-talk";

import type { GroupView } from "../server/api-group";

vi.mock("../server/groups", () => ({ getGroupView: vi.fn(async () => null) }));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

const member = (characterId: string, name: string) => ({ characterId, name, avatar: null });
const RIN = member("rin", "霜月 鈴");
const HINATA = member("hinata", "ひなた");
const MANY = [
  RIN,
  HINATA,
  member("mio", "霧島 澪"),
  member("sakura", "さくら"),
  member("tsumugi", "朝比奈 紬"),
  member("rei", "氷室 玲"),
];

const RIN_LINE = "「…ん。おつかれ」";
const HINATA_LINE =
  "「おつかれさまです。隣、いいですか？」<inner>帰ってきてくれて、ほっとした。</inner>";
const HELLO = "ただいま。二人とも居たんだ。";
const RIN_REPLY = "鈴はペンを置き、ソファの真ん中を空けた。\n「ん。…ここ、座れば」";

const message = (turn: number, speakerId: string | null, content: string) => ({
  turn,
  speakerCharacterId: speakerId,
  speakerName: speakerId,
  content,
  voiceMismatch: null,
});

const TALK = [message(1, "rin", RIN_LINE), message(2, "hinata", HINATA_LINE)];

const makeView = ({
  messages = TALK,
  members = [RIN, HINATA],
  title = "宅飲みの夜",
  userRole = "王様",
}: Partial<Pick<GroupView, "messages" | "members">> & {
  title?: string;
  userRole?: string;
} = {}): GroupView => ({
  group: {
    id: "g1",
    title,
    scene: "金曜の夜・鈴の部屋",
    userRole,
    lead: "user",
    replyCount: 2,
    showInner: true,
  },
  members,
  messages,
});

const stream = (events: GroupEvent[], { open = false } = {}) => {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder();
      for (const event of events) controller.enqueue(encoder.encode(encodeGroupEvent(event)));
      if (!open) controller.close();
    },
  });
  return () => new Response(body);
};

const open = async (view: GroupView | null = makeView(), routes: Routes = []) => {
  localStorage.setItem("v2-group-mood:g1", "親しい");
  const fetchMock = stubApi(routes);
  await renderAt(<GroupTalk groupId="g1" view={view} />, "/groups/g1", ["/groups"]);
  return fetchMock;
};

const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const input = () => screen.getByRole<HTMLInputElement>("textbox", { name: "メッセージ" });
const send = (text: string) => {
  fireEvent.change(input(), { target: { value: text } });
  press("送信");
};

// 直前の返事を 2 回作り直して 1 つ戻り、「別の返事 2/3」にする
const openWithVariants = async (view = makeView()) => {
  const last = view.messages.at(-1)!;
  const speaker = last.speakerCharacterId!;
  const replies = [last.content, "「もう一つの返事」"];
  await open(view, [
    [
      "POST /api/groups/g1/messages",
      () =>
        stream([
          { type: "speaker", characterId: speaker },
          { type: "reply", characterId: speaker, turn: last.turn, text: replies.shift()! },
          { type: "done" },
        ])(),
    ],
    ["PUT /api/groups/g1/messages", { saved: true }],
  ]);
  press("再生成");
  await screen.findByText("2/2");
  press("再生成");
  await screen.findByText("3/3");
  press("前の返事");
  await screen.findByText("2/3");
};

const startSending = async (events: GroupEvent[], options: { open?: boolean } = {}) => {
  const fetchMock = await open(makeView({ messages: [] }), [
    ["POST /api/groups/g1/messages", stream([{ type: "user", turn: 1 }, ...events], options)],
  ]);
  send(HELLO);
  return fetchMock;
};

const rinReplied: GroupEvent[] = [
  { type: "speaker", characterId: "rin" },
  { type: "reply", characterId: "rin", turn: 2, text: RIN_REPLY },
  { type: "speaker", characterId: "hinata" },
];

const failSending = async (reply: unknown = failed()) => {
  const fetchMock = await open(
    makeView({
      messages: [message(1, "hinata", "「おかえりなさい。\n先に、あなたの分ついであります」")],
    }),
    [["POST /api/groups/g1/messages", reply]],
  );
  send("この部屋、落ち着くね。");
  return fetchMock;
};

const route = async (part: "pendingComponent" | "errorComponent") => {
  const Component = Route.options[part];
  // 「使わない（false）」も書ける型なので、置いてある事を確かめてから描く
  if (typeof Component !== "function") throw new Error(`${part} がありません`);
  await renderAt(<Component error={new Error("x")} reset={() => {}} />, "/groups/g1", ["/groups"]);
};

describeBoard("GroupTalk", {
  会話: { show: () => openWithVariants() },
  返事を待っている間: {
    show: async () => {
      await startSending(rinReplied, { open: true });
      await screen.findByRole("status", { name: "ひなたが書いています" });
    },
  },
  返事が長くかかっている時: {
    show: async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      await startSending(rinReplied, { open: true });
      await screen.findByRole("status", { name: "ひなたが書いています" });
      await act(() => vi.advanceTimersByTimeAsync(5000));
    },
  },
  "「＋」をひらいた時": {
    show: async () => {
      await openWithVariants();
      press("ひらく（画像・しおり・場面）");
    },
  },
  "「あなたの立場」を押した時": {
    show: async () => {
      await openWithVariants();
      press("ひらく（画像・しおり・場面）");
      press("あなたの立場を決める いまは王様");
      press("閉じる");
    },
  },
  "「返事の数」を開いた時": {
    show: async () => {
      await openWithVariants();
      press("ひらく（画像・しおり・場面）");
      press("返事の数を変える いまは 2");
      press("閉じる");
    },
  },
  メニューを開いた時: {
    show: async () => {
      await openWithVariants();
      press("メニュー");
    },
  },
  "はじめてのグループ（まだ発言が無い）": {
    show: async () => void (await open(makeView({ messages: [] }))),
  },
  "人数が多く、題が長い時（あなたと 6 人）": {
    show: () =>
      openWithVariants(
        makeView({
          title: "締め切り明けに、みんなで鍋をかこむ夜",
          members: MANY,
          messages: [
            message(1, null, "乾杯。みんな、おつかれ。"),
            message(2, "mio", "「おつかれ。お鍋、もう煮えてるよ」"),
            message(3, "sakura", "「取り皿、足りてますか？」"),
          ],
        }),
      ),
  },
  送れなかった時: {
    show: async () => {
      await failSending();
      await screen.findByRole("alert");
    },
  },
  "1 人だけ返事が届かなかった時": {
    show: async () => {
      await startSending([
        ...rinReplied,
        { type: "failed", characterId: "hinata" },
        { type: "done" },
      ]);
      await screen.findByRole("alert");
    },
  },
  だれの返事も届かなかった時: {
    show: async () => {
      await startSending([
        { type: "speaker", characterId: "rin" },
        { type: "failed", characterId: "rin" },
        { type: "speaker", characterId: "hinata" },
        { type: "failed", characterId: "hinata" },
        { type: "done" },
      ]);
      await screen.findByRole("alert");
    },
  },
  "「止める」を押したあと": {
    show: async () => {
      await startSending(rinReplied, { open: true });
      await screen.findByRole("status", { name: "ひなたが書いています" });
      press("返事を止める");
    },
  },
  参加していた子が削除された時: {
    show: () =>
      openWithVariants(
        makeView({
          messages: [
            message(1, "gone", "「グラス、もう 1 つ出しとくね」"),
            message(2, null, "ありがとう。乾杯しよう。"),
            message(3, "rin", RIN_LINE),
          ],
        }),
      ),
  },
  みんな削除された時: {
    show: async () => void (await open(makeView({ members: [] }))),
  },
  グループが見つからない時: { show: async () => void (await open(null)) },
  読み込みが長引いた時: {
    show: async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      await route("pendingComponent");
      await act(() => vi.advanceTimersByTimeAsync(5000));
    },
  },
  読み込めない時: { show: () => route("errorComponent") },
  オフラインの時: {
    show: async () => {
      vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
      await route("errorComponent");
    },
  },
});

const posts = (fetchMock: ReturnType<typeof stubApi>) =>
  fetchMock.mock.calls.filter(([, init]) => init?.method === "POST");
const sent = (fetchMock: ReturnType<typeof stubApi>, index: number) =>
  JSON.parse(String(posts(fetchMock)[index]?.[1]?.body));

describe("グループの会話の操作", () => {
  it("送れなかった文は画面に残り、次を送っても消えず、入力に戻せる", async () => {
    const fetchMock = await failSending();
    await screen.findByRole("alert");
    expect(screen.getByText("この部屋、落ち着くね。")).toBeInTheDocument();
    fireEvent.change(input(), { target: { value: "別の文" } });
    expect(screen.getByRole("button", { name: "送信" })).toBeDisabled();
    expect(posts(fetchMock)).toHaveLength(1);
    press("入力に戻す");
    expect(input()).toHaveValue("この部屋、落ち着くね。");
  });

  it("返事を待つ間は二重に送らない", async () => {
    const fetchMock = await failSending(pending);
    fireEvent.change(input(), { target: { value: "もう一度" } });
    fireEvent.submit(input().closest("form")!);
    expect(posts(fetchMock)).toHaveLength(1);
  });

  it("届かなかった子だけを、利用者の発言を足さずに送り直す", async () => {
    const fetchMock = await startSending([
      ...rinReplied,
      { type: "failed", characterId: "hinata" },
      { type: "done" },
    ]);
    await screen.findByRole("alert");
    press("もう一度");
    await waitFor(() => expect(posts(fetchMock)).toHaveLength(2));
    expect(sent(fetchMock, 1)).toEqual({ speakers: ["hinata"], mood: "親しい" });
  });

  it("指名した子だけに話してもらう", async () => {
    const fetchMock = await open(makeView(), [["POST /api/groups/g1/messages", pending]]);
    press("鈴に、すぐ話してもらう");
    expect(sent(fetchMock, 0)).toEqual({ speakers: ["rin"], mood: "親しい" });
  });

  it("18 歳未満の確認で断られた時は、理由を出して入力に戻せる", async () => {
    await failSending(() => Response.json({ message: "保存できません" }, { status: 422 }));
    expect(await screen.findByRole("alert")).toHaveTextContent("保存できません");
    expect(screen.queryByRole("button", { name: "もう一度" })).toBeNull();
  });

  it("書き直しは、送る時にその発言から後ろを差し替える", async () => {
    const fetchMock = await open(
      makeView({ messages: [message(1, null, "一"), ...TALK.slice(1)] }),
      [["POST /api/groups/g1/messages", pending]],
    );
    press("自分の発言の操作（書き直す・ここから戻る）");
    press("書き直す");
    expect(posts(fetchMock)).toHaveLength(0);
    press("送信");
    expect(sent(fetchMock, 0)).toMatchObject({ content: "一", rewindTo: 1 });
  });

  it("保存される前に止めたら、打った文を入力欄へ返す", async () => {
    await open(makeView({ messages: [] }), [
      ["POST /api/groups/g1/messages", pending],
      ["GET /api/groups/g1/messages", makeView({ messages: [] })],
    ]);
    send(HELLO);
    press("返事を止める");
    await waitFor(() => expect(input()).toHaveValue(HELLO));
  });

  const rewrite = async (saved: GroupView["messages"]) => {
    const view = makeView({ messages: [message(1, null, "一"), ...TALK.slice(1)] });
    const fetchMock = await open(view, [
      ["POST /api/groups/g1/messages", pending],
      ["GET /api/groups/g1/messages", { ...view, messages: saved }],
    ]);
    press("自分の発言の操作（書き直す・ここから戻る）");
    press("書き直す");
    fireEvent.change(input(), { target: { value: "直した文" } });
    press("送信");
    press("返事を止める");
    return fetchMock;
  };

  it("書き直しを止めた時、保存されていれば入力欄へ返さない", async () => {
    await rewrite([message(1, null, "直した文")]);
    await waitFor(() => expect(screen.getByText("直した文")).toBeInTheDocument());
    expect(input()).toHaveValue("");
  });

  it("書き直しを保存の前に止めたら、文と書き直しの印を返す", async () => {
    const fetchMock = await rewrite([message(1, null, "一"), ...TALK.slice(1)]);
    await waitFor(() => expect(input()).toHaveValue("直した文"));
    press("送信");
    expect(sent(fetchMock, 1)).toMatchObject({ content: "直した文", rewindTo: 1 });
  });

  it("返事の途中で切れても、届いた子は残し、残りの子だけ送り直す", async () => {
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({
      start(value) {
        controller = value;
        const events: GroupEvent[] = [{ type: "user", turn: 1 }, ...rinReplied];
        for (const event of events) {
          value.enqueue(new TextEncoder().encode(encodeGroupEvent(event)));
        }
      },
    });
    const fetchMock = await open(makeView({ messages: [] }), [
      ["POST /api/groups/g1/messages", () => new Response(body)],
      [
        "GET /api/groups/g1/messages",
        makeView({ messages: [message(1, null, HELLO), message(2, "rin", RIN_REPLY)] }),
      ],
    ]);
    send(HELLO);
    await screen.findByRole("status", { name: "ひなたが書いています" });
    act(() => controller.error(new Error("切断")));
    expect(await screen.findByRole("alert")).toHaveTextContent("鈴の返事は残っています。");
    press("もう一度");
    await waitFor(() => expect(posts(fetchMock)).toHaveLength(2));
    expect(sent(fetchMock, 1)).toEqual({ speakers: ["hinata"], mood: "親しい" });
  });
});
