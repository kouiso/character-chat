// 板 Groups の 15 状態を、板の状態名で 1 つずつ出して確かめる。
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Route } from "../routes/groups/index";
import { failed, offline, pending, stubApi } from "../test/api-stub";
import { describeBoard } from "../test/board";
import { renderAt } from "../test/render-at";

import { GroupCreateScreen } from "./group-create-screen";
import { GroupListScreen } from "./group-list-screen";

import type { GroupContinuationRow } from "@v2/db";
import type { CharacterListItem } from "../server/characters";

vi.mock("../server/groups", () => ({ listSavedGroups: vi.fn(async () => []) }));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const NAMES = [
  "霜月 鈴",
  "ひなた",
  "さくら",
  "霧島 澪",
  "朝比奈 紬",
  "氷室 玲",
  "橘 夜々",
  "真壁 志乃",
  "葉山 凛",
];
const CHARACTERS: CharacterListItem[] = NAMES.map((name) => ({
  id: name,
  name,
  avatar: null,
  tags: [],
  canEdit: false,
  playCount: 0,
}));
const [SUZU, HINATA, SAKURA, MIO, TSUMUGI, REI, YOYO, SHINO] = NAMES;

// 板の日付の見本（きのう・火曜・10月30日…）が出る「いま」
const NOW = Date.parse("2026-11-06T12:00:00+09:00");

const group = (
  title: string,
  date: string,
  memberIds: string[],
  lastMessage: string,
): GroupContinuationRow => ({
  id: title,
  title,
  updatedAt: Date.parse(`2026-${date}T12:00:00+09:00`),
  speakerCharacterId: memberIds[0] ?? null,
  lastMessage,
  memberIds,
});

const GROUPS = [
  group("宅飲みの夜", "11-05", [SUZU, HINATA], "おつかれさまです。隣、いいですか？"),
  group("夜勤明けの朝ごはん", "11-03", [HINATA, SAKURA], "パン、焼けましたよ"),
  group("閉店後のカウンターで", "10-30", [MIO, TSUMUGI, REI], "もう一杯だけね"),
];

const LONG_GROUPS = [
  group(
    "締め切り明けに、みんなで鍋をかこむ夜",
    "10-28",
    [SUZU, HINATA, MIO, SAKURA, TSUMUGI, REI],
    "おかわり、まだあるよ",
  ),
  group("終電のあとのベンチ", "10-12", ["削除済み"], "缶コーヒー、3 本買ってきたよ"),
  group("日曜の昼、ベランダで", "09-30", [SAKURA, TSUMUGI], "洗濯物、もう乾いてますよ"),
  group("雨の日の資料室", "09-21", [REI, YOYO, SHINO], "傘、1 本しか無いんだけど"),
];

const SCENE = "金曜の夜、鈴の部屋。仕事帰りに寄ったら、夜勤明けのひなたも来ていた。";

const showList = async (groups: GroupContinuationRow[]) => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  await renderAt(
    <GroupListScreen
      groups={groups}
      characters={CHARACTERS}
      onCreate={() => {}}
      onDeleted={() => {}}
    />,
    "/groups",
    ["/create", "/groups/$id"],
  );
};

const openCreate = async () => {
  const onCreated = vi.fn();
  const onBack = vi.fn();
  await renderAt(
    <GroupCreateScreen characters={CHARACTERS} onBack={onBack} onCreated={onCreated} />,
    "/groups",
    [],
  );
  return { onCreated, onBack };
};

const pick = (name: string) => fireEvent.click(screen.getByRole("checkbox", { name }));
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

const fill = async ({ title = "宅飲みの夜", scene = SCENE } = {}) => {
  const view = await openCreate();
  pick(SUZU);
  pick(HINATA);
  type("グループの題", title);
  type("場面（任意）", scene);
  return view;
};

const submitted = async (reply: unknown) => {
  const fetchMock = stubApi([["POST /api/groups", reply]]);
  const view = await fill();
  press("グループをつくる");
  return { ...view, fetchMock };
};

const Pending = Route.options.pendingComponent!;
const Failure = Route.options.errorComponent!;
const showError = async () => {
  // errorComponent は「使わない（false）」も書ける型なので、置いてある事を確かめてから描く
  if (typeof Failure !== "function") throw new Error("errorComponent がありません");
  await renderAt(<Failure error={new Error("x")} reset={() => {}} />, "/groups", ["/create"]);
};

describeBoard("Groups", {
  一覧: { show: () => showList(GROUPS) },
  一覧が空の時: { show: () => showList([]) },
  "長い一覧（長い題・大人数・みんな削除された子）": {
    show: () => showList([...GROUPS, ...LONG_GROUPS]),
  },
  "グループをつくる（入れ終わった所）": {
    show: async () => {
      await fill();
    },
  },
  場面が長すぎる時: {
    show: async () => {
      await fill({ scene: "あ".repeat(2006) });
    },
  },
  "「自分で決める」を押した時": {
    show: async () => {
      await fill();
      fireEvent.click(screen.getByRole("button", { name: /自分で決める/ }));
      fireEvent.click(screen.getByRole("radio", { name: "王様" }));
      press("あなたが主導");
    },
  },
  "グループをつくる（開いた直後）": {
    show: async () => {
      await openCreate();
    },
  },
  "1 人だけ・題が空のまま押した時": {
    show: async () => {
      await openCreate();
      pick(SUZU);
      type("場面（任意）", SCENE);
      press("グループをつくる");
    },
  },
  "入れかけで「戻る」を押した時": {
    show: async () => {
      await fill();
      press("戻る");
    },
  },
  これ以上選べない時: {
    show: async () => {
      await openCreate();
      NAMES.forEach(pick);
    },
  },
  つくっている間: {
    show: async () => {
      await submitted(pending);
    },
  },
  つくれなかった時: {
    show: async () => {
      await submitted(failed());
      await screen.findByRole("alert");
    },
  },
  読み込みが長引いた時: {
    show: async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      await renderAt(<Pending />, "/groups", ["/create"]);
      await act(() => vi.advanceTimersByTimeAsync(5000));
    },
  },
  読み込めない時: { show: showError },
  オフラインの時: {
    show: async () => {
      vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
      await showError();
    },
  },
});

describe("グループの一覧とつくるの操作", () => {
  it("場面・立場・主導を送り、二度押しても POST は 1 回", async () => {
    const fetchMock = stubApi([["POST /api/groups", { id: "new" }]]);
    const { onCreated } = await fill();
    fireEvent.click(screen.getByRole("button", { name: /自分で決める/ }));
    fireEvent.click(screen.getByRole("radio", { name: "先輩" }));
    press("みんなが主導");
    press("自分で決めるを閉じる");
    const submit = screen.getByRole("button", { name: "グループをつくる" });
    fireEvent.click(submit);
    fireEvent.click(submit);
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith("new"));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({
      title: "宅飲みの夜",
      characterIds: [SUZU, HINATA],
      scene: SCENE,
      userRole: "先輩",
      lead: "member",
    });
  });

  it("場面が長すぎる時は、人数と題の案内を出さない", async () => {
    await fill({ scene: "あ".repeat(2001) });
    expect(screen.queryByText("2 人以上を選んで題を入れると、つくれます。")).toBeNull();
  });

  it.each([100, 101])("立場が %i 文字の時", async (length) => {
    const fetchMock = stubApi([["POST /api/groups", { id: "new" }]]);
    await fill();
    fireEvent.click(screen.getByRole("button", { name: /自分で決める/ }));
    fireEvent.click(screen.getByRole("radio", { name: "自由に書く" }));
    type("自由に書く立場", "あ".repeat(length));
    press("自分で決めるを閉じる");
    press("グループをつくる");
    const reason = screen.queryByText(/あなたの立場は 100 文字までです。/);
    if (length === 100) {
      expect(reason).toBeNull();
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    } else {
      expect(reason).toBeInTheDocument();
      expect(fetchMock).not.toHaveBeenCalled();
    }
  });

  it("送っている間は戻れない", async () => {
    const { onBack } = await submitted(pending);
    expect(screen.getByRole("button", { name: "戻る" })).toBeDisabled();
    expect(screen.getByRole("status")).toHaveTextContent("つくっています");
    press("戻る");
    expect(onBack).not.toHaveBeenCalled();
  });

  it("選んだ子が居なくなっていた時は、理由を出して「もう一度」は出さない", async () => {
    const message = "存在しないキャラが含まれています。";
    await submitted(() => Response.json({ message }, { status: 404 }));
    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    expect(screen.queryByRole("button", { name: "もう一度" })).toBeNull();
  });

  it("圏外でつくれなくても入れた内容は残る", async () => {
    await submitted(offline);
    await screen.findByRole("alert");
    expect(screen.getByLabelText("グループの題")).toHaveValue("宅飲みの夜");
    expect(screen.getByLabelText("場面（任意）")).toHaveValue(SCENE);
  });

  it("18 歳未満の確認で断られた時は、理由を出す", async () => {
    await submitted(() => Response.json({ message: "保存できません" }, { status: 422 }));
    expect(await screen.findByRole("alert")).toHaveTextContent("保存できません");
    expect(screen.queryByRole("button", { name: "もう一度" })).toBeNull();
  });

  it("入れていなければ、戻るは確かめずに閉じる", async () => {
    const { onBack } = await openCreate();
    press("戻る");
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it("一覧の行から削除の確かめを開ける", async () => {
    await showList(GROUPS);
    press("「宅飲みの夜」を削除");
    const dialog = screen.getByRole("alertdialog", { name: "このグループを削除しますか？" });
    expect(within(dialog).getByText("「宅飲みの夜」が消えます。")).toBeInTheDocument();
  });
});
