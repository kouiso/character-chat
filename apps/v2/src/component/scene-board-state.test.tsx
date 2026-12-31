// 板 Scene（8 状態）と SceneEdit（10 状態）を、板の状態名で 1 つずつ出して確かめる。
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { failed, offline, pending, stubApi, type Routes } from "../test/api-stub";
import { describeBoard } from "../test/board";
import { ChatView } from "./chat-view";
import { LedgerPanel } from "./ledger-panel";

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const LEDGER = {
  phase: "intimate",
  location: "鈴の部屋",
  time: "金曜の夜",
  present: ["霜月 鈴", "あなた"],
  clothing: { 黒いジャケット: "肩に掛けている", 白いシャツ: "着ている" },
  position: "ソファの端に座っている",
  items: {},
  lastEvents: [
    "鈴が机の灯りだけを残した。",
    "あなたが部屋に入ってきた。",
    "鈴がペンを置いて、ソファの端を空けた。",
  ],
};

const LONG_EVENT = "ひなたが夜勤明けの話を始めたので、鈴はスケッチブックを閉じて、聞く側に回った。";

const MANY = {
  ...LEDGER,
  location: "駅前の商店街を抜けた先にある、古い喫茶店のいちばん奥の席",
  time: "土曜の夕方、雨が上がったあと",
  present: ["霜月 鈴", "ひなた", "あなた"],
  clothing: {
    黒いジャケット: "椅子の背に掛けている",
    白いシャツ: "袖をまくっている",
    細い銀のネックレス: "着けている",
    黒いスラックス: "着ている",
    革のショートブーツ: "履いている",
  },
  items: {
    スケッチブック: "テーブルの上",
    黒い傘: "椅子の横に立てかけてある",
    飲みかけのカフェオレ: "鈴の手もと",
  },
  position: "テーブルに片ひじをついて、窓の外を見ている",
  lastEvents: [LONG_EVENT],
};

// 直す画面の「欄が多い」状態のもと。足すボタンで 5 つめを出す。
const CROWDED = {
  ...LEDGER,
  clothing: {
    黒いジャケット: "椅子の背に掛けている",
    白いシャツ: "袖をまくっている",
    細い銀のネックレス: "着けている",
    黒いスラックス: "着ている",
  },
  lastEvents: [
    "鈴が先に店へ着いて、奥の席を取った。",
    "あなたが傘をたたんで入ってきた。",
    "ひなたが遅れて合流した。",
  ],
};

const button = (name: string) => screen.getByRole("button", { name });
const click = (name: string) => fireEvent.click(button(name));
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

const open = (get: unknown, patch: unknown = { turn: 3 }) => {
  const fetchMock = stubApi([
    ["PATCH /api/chat/a/ledger", patch],
    ["/api/chat/a/ledger", get],
  ]);
  render(<LedgerPanel characterId="a" getConversationId={() => "conv"} />);
  click("いまの場面");
  return fetchMock;
};

const view = async (ledger: unknown, patch?: unknown) => {
  const fetchMock = open({ ledger }, patch);
  await screen.findByRole("button", { name: "直す" });
  return fetchMock;
};

const edit = async (ledger: unknown = LEDGER, patch?: unknown) => {
  const fetchMock = await view(ledger, patch);
  click("直す");
  return fetchMock;
};

const crowd = async (long: string) => {
  await edit(CROWDED);
  click("服を足す");
  click("できごとを足す");
  type("できごと 4つめ", long);
  click("できごとを足す");
};

const saveFails = async (patch: unknown, found: string) => {
  const fetchMock = await edit(LEDGER, patch);
  click("保存");
  await screen.findByText(found);
  return fetchMock;
};

const patchCalls = (fetchMock: ReturnType<typeof stubApi>) =>
  fetchMock.mock.calls.filter(([, init]) => init?.method === "PATCH");

const patchedLedger = (fetchMock: ReturnType<typeof stubApi>): unknown =>
  JSON.parse(String(patchCalls(fetchMock)[0]?.[1]?.body)).ledger;

// シートの後ろに見えるトークの文のうち、今の画面にまだ無い物。
// 持ち主の Task が入れたら、ここから外す。
const BEHIND_SHEET = [
  // 返事の版の切り替え（Task 19）
  "前の返事",
  "別の返事",
  "次の返事",
  // 画像の全画面表示（Task 22）
  "霜月 鈴の画像を全画面で見る",
];

const TALK_ROUTES: Routes = [
  [
    "/api/chat/a/conversation",
    { title: "金曜の夜・鈴の部屋", relation: "となりの部屋の住人", createdAt: 0, imageCount: 1 },
  ],
  [
    "/history",
    {
      turn: 3,
      history: [
        { id: "u1", turn: 1, role: "user", content: "ただいま。少しだけ、話を聞いて。" },
        {
          id: "i1",
          turn: 2,
          role: "assistant",
          content: "",
          imageUrl: "/api/media/i1",
          mediaKind: "image",
        },
        {
          id: "a1",
          turn: 2,
          role: "assistant",
          content: "鈴はペンを置き、ソファの端を空けた。\n「ん。…座れば。\nコーヒー、ぬるいけど」",
        },
      ],
    },
  ],
  ["/ledger", { ledger: LEDGER }],
  [
    "/branch",
    {
      siblings: [1, 2, 3].map((branchNo) => ({
        id: `b${branchNo}`,
        branchNo,
        active: branchNo === 2,
        content: "返事",
      })),
    },
  ],
  ["/suggest", { suggestions: ["隣に座る", "ぐちを言う", "もらうよ", "今日のこと話す"] }],
  ["/marks", { marks: [] }],
  ["/api/", { settings: { enabled: false }, memories: [], foreshadows: [], state: "done" }],
];

const openFromTalk = async () => {
  stubApi(TALK_ROUTES);
  render(
    <ChatView
      characterId="a"
      characterName="霜月 鈴"
      initialConversationId="conv"
      onCallOpen={() => {}}
    />,
  );
  await screen.findByText("隣に座る");
  await screen.findByText("2/3");
  fireEvent.click(await screen.findByRole("button", { name: /いまの場面を開く 金曜の夜/ }));
  await screen.findByRole("button", { name: "直す" });
};

describeBoard("Scene", {
  いまの場面を開いた時: { show: openFromTalk, sample: BEHIND_SHEET },
  直して保存したあと: {
    show: async () => {
      await edit();
      click("保存");
      await screen.findByRole("button", { name: "直す" });
    },
  },
  書いてある事が多い時: {
    show: async () => {
      await view(MANY);
    },
  },
  読み込んでいる間: {
    show: () => {
      open(pending);
    },
  },
  まだ記録が無い時: {
    show: async () => {
      open({ ledger: null });
      await screen.findByText("まだ、場面の記録はありません");
    },
  },
  読み込めなかった時: {
    show: async () => {
      open(failed(500));
      await screen.findByRole("button", { name: "もう一度" });
    },
  },
  オフラインの時: {
    show: async () => {
      open(offline);
      await screen.findByText("オフラインです。");
    },
  },
  会話が見つからない時: {
    show: async () => {
      open(failed(404));
      await screen.findByText("この会話が見つかりませんでした。");
    },
  },
});

describeBoard("SceneEdit", {
  "「直す」を押した時": {
    show: async () => {
      await edit();
    },
  },
  できごとが長すぎる時: { show: () => crowd("あ".repeat(217)) },
  "服やできごとを足した時（欄が多い・文が長い）": { show: () => crowd(LONG_EVENT) },
  保存している間: {
    show: async () => {
      await edit(LEDGER, pending);
      click("保存");
    },
  },
  入力が足りない時: {
    show: async () => {
      await edit();
      type("服装 1つめ なにを", "");
      click("保存");
    },
  },
  保存できなかった時: {
    show: async () => {
      await saveFails(failed(500), "場面を保存できませんでした。");
    },
  },
  オフラインで保存できなかった時: {
    show: async () => {
      await saveFails(offline, "オフラインです。");
    },
  },
  保存せずに閉じようとした時: {
    show: async () => {
      await edit();
      type("場所", "屋上");
      click("直すのをやめる");
    },
  },
  まだ場面の記録が無い時: {
    show: async () => {
      await saveFails(failed(409), "まだ、直せる場面はありません");
    },
  },
  会話が見つからない時: {
    show: async () => {
      await saveFails(failed(404), "この会話が見つかりませんでした。");
    },
  },
});

describe("いまの場面の操作", () => {
  it("記録が無い・読めない時は、直すも自動で書き換わる案内も出さない", async () => {
    for (const get of [pending, { ledger: null }, failed(500), offline, failed(404)]) {
      open(get);
      if (get !== pending) await vi.waitFor(() => expect(screen.queryByRole("status")).toBeNull());
      expect(screen.queryByRole("button", { name: "直す" })).toBeNull();
      expect(screen.queryByText("返事が届くたびに、自動で書き換わります。")).toBeNull();
      cleanup();
    }
  });

  it.each([
    { lines: 1, long: false },
    { lines: 2, long: true },
  ])("できごとが $lines 行の時の行送り", async ({ lines, long }) => {
    // jsdom は組版しないので、欄の高さを行数から与える
    const spy = [
      vi.spyOn(HTMLTextAreaElement.prototype, "clientHeight", "get").mockReturnValue(46),
      vi
        .spyOn(HTMLTextAreaElement.prototype, "scrollHeight", "get")
        .mockReturnValue(22 + 24 * lines),
    ];
    await edit();
    expect(screen.getByLabelText("できごと 1つめ").classList.contains("long")).toBe(long);
    for (const item of spy) item.mockRestore();
  });

  it("服と持ち物は、2 件までは 1 行に並べ、3 件からは積む", async () => {
    await view({ ...LEDGER, items: MANY.items });
    const row = (what: string) => screen.getByText(what).parentElement;
    expect(row("黒いジャケット")).not.toHaveClass("v2-scene-pair-stacked");
    expect(row("黒い傘")).toHaveClass("v2-scene-pair-stacked");
  });

  it("読み込めなかった時の「もう一度」で読み直す", async () => {
    let count = 0;
    open(() => {
      count += 1;
      return count === 1 ? new Response(null, { status: 500 }) : Response.json({ ledger: LEDGER });
    });
    fireEvent.click(await screen.findByRole("button", { name: "もう一度" }));
    expect(await screen.findByRole("button", { name: "直す" })).toBeInTheDocument();
  });

  it("保存できなかった時は欄の値が残り、「もう一度」で同じ中身を送る", async () => {
    const fetchMock = await edit(LEDGER, failed(500));
    type("場所", "屋上");
    click("保存");
    await screen.findByText("場面を保存できませんでした。");
    expect(screen.getByLabelText("場所")).toHaveValue("屋上");
    expect(screen.queryByText("保存すると、次の返事から反映されます。")).toBeNull();
    click("もう一度");
    await vi.waitFor(() => expect(patchCalls(fetchMock)).toHaveLength(2));
  });

  it("保存している間は、二重に送らず閉じない", async () => {
    const fetchMock = await edit(LEDGER, pending);
    click("保存");
    fireEvent.click(button("保存しています"));
    click("直すのをやめる");
    expect(patchCalls(fetchMock)).toHaveLength(1);
    expect(button("保存しています")).toBeDisabled();
  });

  it("空の行は落とし、足した行と持ち物を形どおりに送る", async () => {
    const onSaved = vi.fn();
    const fetchMock = stubApi([
      ["PATCH /api/chat/a/ledger", { turn: 3 }],
      ["/api/chat/a/ledger", { ledger: LEDGER }],
    ]);
    render(<LedgerPanel characterId="a" getConversationId={() => "conv"} onSaved={onSaved} />);
    click("いまの場面");
    fireEvent.click(await screen.findByRole("button", { name: "直す" }));
    type("持ち物 1つめ なにを", "鍵");
    type("持ち物 1つめ どこに", "机の上");
    click("持ち物を足す");
    click("服を足す");
    type("服装 3つめ なにを", "白いシャツ");
    type("服装 3つめ どんなふうに", "袖をまくっている");
    type("居る人", "霜月 鈴、あなた、ひなた");
    type("できごと 1つめ", "");
    click("保存");
    await screen.findByRole("button", { name: "直す" });

    expect(patchedLedger(fetchMock)).toEqual({
      ...LEDGER,
      present: ["霜月 鈴", "あなた", "ひなた"],
      // 同じ名前の行は、片方を黙って消さずにつなぐ
      clothing: { 黒いジャケット: "肩に掛けている", 白いシャツ: "着ている、袖をまくっている" },
      items: { 鍵: "机の上" },
      lastEvents: LEDGER.lastEvents.slice(1),
    });
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  it("持ち物の「どこに」だけの行は、黙って捨てずに送らない", async () => {
    const fetchMock = await edit();
    type("持ち物 1つめ どこに", "机の上");
    click("保存");
    expect(screen.getByLabelText("持ち物 1つめ なにを")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByLabelText("持ち物 1つめ なにを")).toHaveFocus();
    expect(patchCalls(fetchMock)).toHaveLength(0);
  });

  it("200 文字を超える間は送らない", async () => {
    const fetchMock = await edit();
    type("できごと 1つめ", "あ".repeat(201));
    click("保存");
    expect(button("保存")).toHaveAttribute("aria-disabled", "true");
    expect(patchCalls(fetchMock)).toHaveLength(0);
  });

  it("変えた後の Esc は確かめを出し、「編集に戻る」で入れた値のまま戻る", async () => {
    await edit();
    type("場所", "屋上");
    const dialog = screen.getByRole("dialog", { name: "いまの場面を直す" });
    const cancel = new Event("cancel", { cancelable: true });
    fireEvent(dialog, cancel);
    expect(cancel.defaultPrevented).toBe(true);
    click("編集に戻る");
    expect(screen.getByLabelText("場所")).toHaveValue("屋上");
    click("直すのをやめる");
    click("保存せずに閉じる");
    expect(screen.getByRole("button", { name: "直す" })).toBeInTheDocument();
    expect(screen.queryByText("屋上")).toBeNull();
  });

  it("cancel を飛ばして閉じられても、開き直して入れた値を残す", async () => {
    await edit();
    type("場所", "屋上");
    const dialog = screen.getByRole("dialog", { name: "いまの場面を直す" });
    // Esc を続けて押した端末は、cancel を止めていても閉じる事がある
    dialog.removeAttribute("open");
    fireEvent(dialog, new Event("close"));
    expect(dialog).toHaveAttribute("open");
    click("編集に戻る");
    expect(screen.getByLabelText("場所")).toHaveValue("屋上");
  });
});
