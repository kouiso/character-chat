// 板 GroupTalk の 19 状態を、板の状態名で 1 つずつ出して確かめる。
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CHECK_TIMEOUT_MS } from "../hook/use-group-talk";
import { encodeGroupEvent, type GroupEvent } from "../lib/group-event";
import { Route } from "../routes/groups/$id";
import { failed, pending, stubApi, type Routes } from "../test/api-stub";
import { describeBoard } from "../test/board";
import { renderAt } from "../test/render-at";

import { getGroupView } from "../server/groups";
import { getUserSettings } from "../server/settings";

import { GroupTalk } from "./group-talk";
import { ToastHost } from "./toast";

import type { GroupView } from "../server/api-group";

vi.mock("../server/groups", () => ({ getGroupView: vi.fn(async () => null) }));
vi.mock("../server/settings", () => ({ getUserSettings: vi.fn(async () => null) }));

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

const failSending = async (reply: unknown = failed(), extra: Routes = []) => {
  const fetchMock = await open(
    makeView({
      messages: [message(1, "hinata", "「おかえりなさい。\n先に、あなたの分ついであります」")],
    }),
    [["POST /api/groups/g1/messages", reply], ...extra],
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

// 板の文の照合は絵の alt を外すので、絵が出る事はここで確かめる
describe("絵の帯と顔", () => {
  const pictured = (m: ReturnType<typeof member>) => ({ ...m, avatar: `${m.characterId}.jpg` });
  const bandImage = (name: string) => screen.queryByRole("img", { name });
  const lineup = () => screen.queryByRole("img", { name: /^顔ぶれ/ });
  const faces = () => [...document.querySelectorAll(".v2-group-talk-name .v2-make-face")];

  it("2 人とも絵があれば帯に 2 人の絵を出し、返事の名前の前に顔を出す", async () => {
    await open(makeView({ members: [pictured(RIN), pictured(HINATA)] }));

    expect(bandImage("霜月 鈴")).toHaveAttribute(
      "src",
      expect.stringContaining("/api/characters/rin/avatar"),
    );
    expect(bandImage("ひなた")).toBeInTheDocument();
    expect(lineup()).toBeNull();
    expect(faces().map((face) => face.querySelector("img")?.getAttribute("src"))).toEqual([
      expect.stringContaining("/api/characters/rin/avatar"),
      expect.stringContaining("/api/characters/hinata/avatar"),
    ]);
  });

  it("絵の無い子が居る 2 人は顔ぶれにし、その子の顔は頭文字の札にする", async () => {
    await open(makeView({ members: [pictured(RIN), HINATA] }));

    expect(bandImage("霜月 鈴")).toBeNull();
    expect(lineup()).toBeInTheDocument();
    expect(faces()[1]).toHaveTextContent("ひ");
    expect(faces()[1]?.querySelector("img")).toBeNull();
  });

  it("返事を待つ表示にも、書いている子の顔を出す", async () => {
    await startSending(rinReplied, { open: true });
    const dots = await screen.findByRole("status", { name: "ひなたが書いています" });

    expect(dots.closest(".v2-group-talk-reply")?.querySelector(".v2-make-face")).toHaveTextContent(
      "ひ",
    );
  });
});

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
    },
  },
  "「返事の数」を開いた時": {
    show: async () => {
      await openWithVariants();
      press("ひらく（画像・しおり・場面）");
      press("返事の数を変える いまは 2");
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
    const fetchMock = await failSending(failed(), [
      ["GET /api/groups/g1/messages", makeView({ messages: [] })],
    ]);
    await screen.findByRole("alert");
    expect(screen.getByText("この部屋、落ち着くね。")).toBeInTheDocument();
    fireEvent.change(input(), { target: { value: "別の文" } });
    expect(screen.getByRole("button", { name: "送信" })).toBeDisabled();
    expect(posts(fetchMock)).toHaveLength(1);
    press("入力に戻す");
    // 打ちかけの文は後ろに残る
    await waitFor(() => expect(input()).toHaveValue("この部屋、落ち着くね。 別の文"));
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

  const rewritable = () =>
    makeView({ messages: [message(1, null, "一"), message(2, "rin", RIN_LINE)] });

  it("書き直し中の候補の送信と、取り消した後の送信は、過去を消さない", async () => {
    const fetchMock = await open(rewritable(), [["POST /api/groups/g1/messages", pending]]);
    fireEvent.change(input(), { target: { value: "打ちかけ" } });
    press("自分の発言の操作（書き直す・ここから戻る）");
    press("書き直す");
    press("取り消す");
    expect(input()).toHaveValue("打ちかけ");
    press("自分の発言の操作（書き直す・ここから戻る）");
    press("書き直す");
    press("話を聞く");
    expect(sent(fetchMock, 0)).toEqual({ content: "話を聞く", mood: "親しい" });
  });

  it("書き直しの文を全部消したら、次の送信は過去を消さない", async () => {
    const fetchMock = await open(rewritable(), [["POST /api/groups/g1/messages", pending]]);
    press("自分の発言の操作（書き直す・ここから戻る）");
    press("書き直す");
    fireEvent.change(input(), { target: { value: "" } });
    send("別の話");
    expect(sent(fetchMock, 0)).toEqual({ content: "別の話", mood: "親しい" });
  });

  it("待つ間に打った文があっても、止めると両方残る", async () => {
    await open(makeView({ messages: [] }), [
      ["POST /api/groups/g1/messages", pending],
      ["GET /api/groups/g1/messages", makeView({ messages: [] })],
    ]);
    send("一つ目");
    fireEvent.change(input(), { target: { value: "二つ目" } });
    press("返事を止める");
    await waitFor(() => expect(input()).toHaveValue("一つ目 二つ目"));
  });

  it.each(["もう一度", "入力に戻す"])(
    "保存後に応答だけ失われた時、「%s」で二重に積まない",
    async (name) => {
      const fetchMock = await open(makeView({ messages: [] }), [
        ["POST /api/groups/g1/messages", () => Promise.reject(new TypeError("x"))],
        ["GET /api/groups/g1/messages", makeView({ messages: [message(1, null, "やあ")] })],
      ]);
      send("やあ");
      await screen.findByRole("alert");
      press(name);
      expect(await screen.findByText("返事が届きませんでした。")).toBeInTheDocument();
      expect(posts(fetchMock)).toHaveLength(1);
      expect(input()).toHaveValue("");
    },
  );

  it("圏外で「もう一度」を押しても、やり直しは残る", async () => {
    await startSending([
      { type: "speaker", characterId: "rin" },
      { type: "failed", characterId: "rin" },
      { type: "done" },
    ]);
    await screen.findByRole("alert");
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    press("もう一度");
    expect(screen.getByRole("alert")).toBeInTheDocument();
  });

  it("同じ子が 2 回届いても、名前は 1 回だけ出す", async () => {
    await startSending([
      { type: "speaker", characterId: "rin" },
      { type: "reply", characterId: "rin", turn: 2, text: "「あ」" },
      { type: "speaker", characterId: "hinata" },
      { type: "failed", characterId: "hinata" },
      { type: "speaker", characterId: "rin" },
      { type: "reply", characterId: "rin", turn: 3, text: "「い」" },
      { type: "done" },
    ]);
    expect(await screen.findByRole("alert")).not.toHaveTextContent("鈴と鈴");
  });

  it("止めた直前に保存された返事も出す", async () => {
    await open(makeView({ messages: [] }), [
      [
        "POST /api/groups/g1/messages",
        stream(
          [
            { type: "user", turn: 1 },
            { type: "speaker", characterId: "rin" },
          ],
          {
            open: true,
          },
        ),
      ],
      [
        "GET /api/groups/g1/messages",
        makeView({ messages: [message(1, null, "やあ"), message(2, "rin", "「保存済み」")] }),
      ],
    ]);
    send("やあ");
    await screen.findByRole("status", { name: "鈴が書いています" });
    press("返事を止める");
    expect(await screen.findByText("「保存済み」")).toBeInTheDocument();
  });

  it("一覧へ戻って入り直すと、最新の会話を読む", async () => {
    stubApi([]);
    const saved = [message(1, null, "古い")];
    vi.mocked(getGroupView).mockImplementation(async () => makeView({ messages: [...saved] }));
    const root = createRootRoute();
    const talk = createRoute({
      getParentRoute: () => root,
      path: "/groups/$id",
      gcTime: Route.options.gcTime,
      loader: () => getGroupView({ data: "g1" }),
      component: () => <GroupTalk groupId="g1" view={talk.useLoaderData()} />,
    });
    const list = createRoute({
      getParentRoute: () => root,
      path: "/groups",
      component: () => <p>一覧</p>,
    });
    const router = createRouter({
      routeTree: root.addChildren([talk, list]),
      history: createMemoryHistory({ initialEntries: ["/groups/g1"] }),
    });
    render(<RouterProvider router={router} />);
    await screen.findByText("古い");
    await act(() => router.history.push("/groups"));
    await screen.findByText("一覧");
    saved.push(message(2, null, "新しい"));
    await act(() => router.history.push("/groups/g1"));
    expect(await screen.findByText("新しい")).toBeInTheDocument();
  });

  it("送れず、確かめもできない時の「もう一度」は、理由を知らせる", async () => {
    const fetchMock = await failSending();
    await screen.findByRole("alert");
    render(<ToastHost />);
    press("もう一度");
    expect(
      await screen.findByText("送れたかを確かめられないため、まだ送り直していません。"),
    ).toBeInTheDocument();
    expect(posts(fetchMock)).toHaveLength(1);
  });

  it("送れず、確かめもできない時の「入力に戻す」は、戻さず知らせる", async () => {
    const fetchMock = await failSending();
    await screen.findByRole("alert");
    render(<ToastHost />);
    press("入力に戻す");
    expect(
      await screen.findByText("入力を戻せませんでした。再試行してください。"),
    ).toBeInTheDocument();
    expect(input()).toHaveValue("");
    expect(screen.getByText("この部屋、落ち着くね。")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "入力に戻す" })).toBeInTheDocument();
    expect(posts(fetchMock)).toHaveLength(1);
  });

  it("圏外で送っていない文は、確かめずに入力へ戻せる", async () => {
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    const fetchMock = await open(makeView({ messages: [] }));
    send(HELLO);
    press("入力に戻す");
    await waitFor(() => expect(input()).toHaveValue(HELLO));
    expect(fetchMock).not.toHaveBeenCalled();
    online.mockRestore();
  });

  it("断られた文は保存されていないので、確かめられなくても入力へ戻せる", async () => {
    await failSending(() => Response.json({ message: "保存できません" }, { status: 422 }));
    await screen.findByRole("alert");
    press("入力に戻す");
    await waitFor(() => expect(input()).toHaveValue("この部屋、落ち着くね。"));
  });

  const copyReply = async (showInner: boolean, content: string) => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { onLine: true, clipboard: { writeText } });
    const view = makeView({ messages: [message(1, "hinata", content)] });
    await open({ ...view, group: { ...view.group, showInner } });
    press("もっと（この返事の操作）");
    press("コピー");
    return writeText;
  };

  it.each([
    ["オフ", false, HINATA_LINE, "「おつかれさまです。隣、いいですか？」"],
    ["オフで閉じ忘れ", false, "「うん」<inner>ほっとした。", "「うん」"],
    ["オン", true, "「うん」\n<inner>ほっとした。</inner>", "「うん」\nほっとした。"],
  ])("心の声が%sの時のコピー", async (_, showInner, content, copied) => {
    const writeText = await copyReply(showInner, content);
    expect(writeText).toHaveBeenCalledWith(copied);
  });

  it.each([
    ["left", "left"],
    ["right", "right"],
  ] as const)("持つ手の設定（%s）を、画面の読み込みから入力欄へ渡す", async (handedness, hand) => {
    vi.mocked(getUserSettings).mockResolvedValue({ handedness } as Awaited<
      ReturnType<typeof getUserSettings>
    >);
    vi.mocked(getGroupView).mockResolvedValue(makeView());
    stubApi([]);
    const root = createRootRoute();
    const talk = createRoute({
      getParentRoute: () => root,
      path: "/groups/$id",
      loader: () =>
        (Route.options.loader as (context: object) => Promise<unknown>)({
          params: { id: "g1" },
          abortController: new AbortController(),
        }),
      component: Route.options.component,
    });
    const router = createRouter({
      routeTree: root.addChildren([talk]),
      history: createMemoryHistory({ initialEntries: ["/groups/g1"] }),
    });
    render(<RouterProvider router={router} />);
    const box = await screen.findByRole("textbox", { name: "メッセージ" });
    expect(box.closest("form")).toHaveAttribute("data-hand", hand);
  });

  it("持つ手が左の時は、送信と止めるを左、「＋」を右に並べる", () => {
    const css = readFileSync(resolve(__dirname, "group-talk.css"), "utf8");
    const form = String.raw`\.v2-group-talk-composer\[data-hand="left"\]`;
    expect(css).toMatch(new RegExp(String.raw`${form} input \{\s+order: 2;`));
    expect(css).toMatch(
      new RegExp(
        String.raw`${form} button\[type="submit"\],\s+${form} \.v2-turn-stop \{\s+order: 1;`,
      ),
    );
    expect(css).toMatch(new RegExp(String.raw`${form} \.v2-group-talk-plus \{\s+order: 3;`));
  });

  it("止めた後の確かめが返らなくても、時間切れで送れるようになる", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const hang = (_url: string, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("timeout")));
      });
    await open(makeView({ messages: [] }), [
      ["POST /api/groups/g1/messages", pending],
      ["GET /api/groups/g1/messages", hang],
    ]);
    send("やあ");
    press("返事を止める");
    fireEvent.change(input(), { target: { value: "次の文" } });
    expect(screen.getByRole("button", { name: "送信" })).toBeDisabled();
    await act(() => vi.advanceTimersByTimeAsync(CHECK_TIMEOUT_MS));
    expect(screen.getByRole("button", { name: "送信" })).toBeEnabled();
    expect(input()).toHaveValue("やあ 次の文");
  });

  it("みんな削除されたグループは読み返すだけで、送る入口も書き直す入口も出さない", async () => {
    await open(
      makeView({
        members: [],
        messages: [message(1, null, "また来たよ。"), message(2, "gone", "「おかえり」")],
      }),
    );
    expect(screen.getByText("また来たよ。")).toBeInTheDocument();
    const notice = screen.getByRole("status");
    expect(notice).toHaveTextContent(
      "みんな削除されたグループです。これまでの会話は、このまま読めます。",
    );
    expect(notice).toHaveClass("v2-group-talk-closed");
    expect(
      within(notice).getByRole("link", { name: "一覧へ" }).querySelector("svg"),
    ).not.toBeNull();
    expect(screen.getByText("削除された子").querySelector(".v2-gone-face")).not.toBeNull();
    press("メニュー");
    expect(screen.getByText("みんな削除されました")).toBeInTheDocument();
    press("メニューを閉じる");
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    for (const name of ["送信", "成り行きで", "再生成", /自分の発言の操作/]) {
      expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
    }
  });

  it.each([
    ["この場で書いた立場", "王様", "幼なじみ"],
    ["保存してあった立場", "幼なじみ", null],
  ])("%sは、定型を選んで閉じた後も「自由に書く」で戻る", async (_, userRole, typed) => {
    await open(makeView({ userRole }), [["PATCH /api/groups/g1", { saved: true }]]);
    const openRole = () => {
      press("ひらく（画像・しおり・場面）");
      press(/^あなたの立場を決める/);
    };
    const choose = (name: string) => fireEvent.click(screen.getByRole("radio", { name }));
    const freeInput = () => screen.getByLabelText("自由に書く立場");
    openRole();
    if (typed) {
      choose("自由に書く");
      fireEvent.change(freeInput(), { target: { value: typed } });
    }
    choose("社長");
    press("自分で決めるを閉じる");
    openRole();
    choose("自由に書く");
    expect(freeInput()).toHaveValue("幼なじみ");
  });
});
