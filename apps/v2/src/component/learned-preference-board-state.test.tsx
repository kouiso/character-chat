import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { dismissToast, TOAST_MS } from "../lib/toast";
import { failed, pending, stubApi, type Routes } from "../test/api-stub";
import { describeBoard } from "../test/board";
import { renderAt } from "../test/render-at";

import { LearnedPreferenceScreen } from "./learned-preference-screen";
import { ToastHost } from "./toast";

afterEach(() => {
  cleanup();
  dismissToast();
  vi.unstubAllGlobals();
});

const yesterday = Date.now() - 86_400_000;
const entry = (value: string, source: "talk" | "meet" | "manual" = "talk") => ({
  value,
  source,
  updatedAt: yesterday,
});
const PERSONA = "30 代の会社員。仕事帰りに寄る。";
const LONG_PERSONA =
  "30 代の会社員。聞き上手で、自分の話はあまりしない。仕事帰りに寄ることが多く、金曜は帰りが遅い。甘い物が好きで、コーヒーは砂糖なし。雨の日は口数が減る。";
const PREFS = {
  callName: entry("あなた"),
  persona: entry(PERSONA),
  likedTags: entry("再会・甘々", "meet"),
  avoidedTags: entry("強気", "meet"),
  scenes: entry("夜の店・帰り道"),
  voice: null,
};
const SAVED = { ...PREFS, callName: entry("ユウ", "manual"), undoable: true };
const NONE = {
  callName: null,
  persona: null,
  likedTags: null,
  avoidedTags: null,
  scenes: null,
  voice: null,
};

const open = async (routes: Routes, loaded = true) => {
  stubApi(routes);
  await renderAt(
    <>
      <LearnedPreferenceScreen />
      <ToastHost />
    </>,
    "/preferences",
    ["/settings", "/my"],
  );
  if (loaded) await screen.findByRole("button", { name: "もっと（最初に戻す）" });
};
const ready = (extra: Routes = [], prefs: unknown = PREFS) =>
  open([...extra, ["GET /api/preferences", prefs]]);

const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByRole("textbox", { name: label }), { target: { value } });

const openCallName = async (extra: Routes = [], prefs: unknown = PREFS) => {
  await ready(extra, prefs);
  click("呼ばれ方を書き換える");
};
const saveName = async (reply: unknown) => {
  await openCallName([["PATCH /api/preferences", reply]]);
  type("呼ばれ方", "ユウ");
  click("保存");
};
const askReset = async (extra: Routes = []) => {
  await ready(extra);
  click("もっと（最初に戻す）");
  click("おぼえた好みを最初に戻す");
};

describeBoard("LearnedPrefs", {
  ふだん: { show: () => ready() },
  "行を押した時（呼ばれ方を書き換える）": {
    // 板は一覧が保存済みの「あなた」のまま、シートの欄だけが「ユウ」
    show: async () => {
      await openCallName();
      type("呼ばれ方", "ユウ");
    },
  },
  "呼ばれ方を空にした時（保存すると消える）": {
    show: async () => {
      await openCallName();
      type("呼ばれ方", "");
    },
  },
  呼ばれ方が長すぎる時: {
    show: async () => {
      await openCallName();
      type("呼ばれ方", "ユウくん、いつもおつかれさま");
    },
  },
  "長い文を書き換える時（あなたの人物像）": {
    show: async () => {
      await ready();
      click("あなたの人物像を書き換える");
      type("あなたの人物像", "30 代の会社員。聞き上手。\n仕事帰りに寄ることが多い。");
    },
  },
  札の行を押した時: {
    show: async () => {
      await ready();
      click("よく選ぶ札を書き換える");
    },
  },
  保存している間: {
    show: () => saveName(pending),
  },
  保存できなかった時: {
    show: async () => {
      await saveName(failed(500));
      await screen.findByRole("alert");
    },
  },
  保存できた時: {
    show: async () => {
      await saveName(SAVED);
      await screen.findByRole("button", { name: "元に戻す" });
    },
  },
  書きかけで閉じようとした時: {
    show: async () => {
      await openCallName();
      type("呼ばれ方", "ユウ");
      click("書き換えるのをやめる");
    },
  },
  "右上の「…」を押した時": {
    show: async () => {
      await ready();
      click("もっと（最初に戻す）");
    },
  },
  最初に戻す前の確かめ: { show: () => askReset() },
  最初に戻している間: {
    show: async () => {
      await askReset([["DELETE /api/preferences", pending]]);
      click("最初に戻す");
    },
  },
  最初に戻せなかった時: {
    show: async () => {
      await askReset([["DELETE /api/preferences", failed(500)]]);
      click("最初に戻す");
      await screen.findByRole("button", { name: "もう一度" });
    },
  },
  最初に戻したあと: {
    show: async () => {
      await askReset([["DELETE /api/preferences", {}]]);
      click("最初に戻す");
      await screen.findByText("最初に戻しました");
    },
  },
  まだ何もおぼえていない時: { show: () => ready([], NONE) },
  おぼえた文が長い時: { show: () => ready([], { ...PREFS, persona: entry(LONG_PERSONA) }) },
  読み込んでいる間: { show: () => open([["GET /api/preferences", pending]], false) },
  好みを読み込めなかった時: {
    show: async () => {
      await open([["GET /api/preferences", failed(500)]], false);
      await screen.findByRole("button", { name: "もう一度" });
    },
  },
});

describe("書き換えのシート", () => {
  // 前の値はサーバーが持つので、書き換えの上限より長くても戻せる
  it("前の値が上限より長くても「元に戻す」を出す", async () => {
    await ready([["PATCH /api/preferences", SAVED]], {
      ...PREFS,
      persona: entry("あ".repeat(501), "manual"),
    });
    click("あなたの人物像を書き換える");
    type("あなたの人物像", "会社員");
    click("保存");
    await screen.findByText("あなたの人物像を書き換えました");
    expect(screen.getByRole("button", { name: "元に戻す" })).toBeInTheDocument();
  });

  it("サーバーが戻せないと返した保存の知らせには「元に戻す」を出さない", async () => {
    await saveName({ ...SAVED, undoable: false });
    await screen.findByText("呼ばれ方を書き換えました");
    expect(screen.queryByRole("button", { name: "元に戻す" })).toBeNull();
  });

  it("保存している間にシートが閉じられても開き直す", async () => {
    await saveName(pending);
    const dialog = screen.getByRole("dialog", { name: "呼ばれ方を書き換える" });
    // Esc の 2 回目は cancel を飛ばして close だけが来る
    dialog.removeAttribute("open");
    fireEvent(dialog, new Event("close"));
    await waitFor(() => expect(dialog).toHaveAttribute("open"));
  });
});

describe("やり直しと取り消し", () => {
  const sent = (fetchMock: ReturnType<typeof stubApi>, method: string) =>
    fetchMock.mock.calls.filter(([, init]) => init?.method === method);
  const failOnce = (body: unknown) => {
    let calls = 0;
    return () => {
      calls += 1;
      return calls === 1 ? Response.json({}, { status: 500 }) : Response.json(body);
    };
  };
  const openWith = async (routes: Routes) => {
    const fetchMock = stubApi(routes);
    await renderAt(
      <>
        <LearnedPreferenceScreen />
        <ToastHost />
      </>,
      "/preferences",
      ["/settings", "/my"],
    );
    return fetchMock;
  };
  const saveAndUndo = async (undone: unknown) => {
    const fetchMock = await openWith([
      ["PATCH /api/preferences", SAVED],
      ["POST /api/preferences", undone],
      ["GET /api/preferences", PREFS],
    ]);
    await screen.findByRole("button", { name: "もっと（最初に戻す）" });
    click("呼ばれ方を書き換える");
    type("呼ばれ方", "ユウ");
    click("保存");
    fireEvent.click(await screen.findByRole("button", { name: "元に戻す" }));
    return fetchMock;
  };

  it("読み込みは「もう一度」で読み直す", async () => {
    await openWith([["GET /api/preferences", failOnce(PREFS)]]);
    fireEvent.click(await screen.findByRole("button", { name: "もう一度" }));
    expect(await screen.findByText("あなた")).toBeInTheDocument();
  });

  it("保存の「もう一度」は前の失敗を消して送り直す", async () => {
    let calls = 0;
    await openCallName([
      [
        "PATCH /api/preferences",
        () => (++calls === 1 ? Response.json({}, { status: 500 }) : pending()),
      ],
    ]);
    type("呼ばれ方", "ユウ");
    click("保存");
    await screen.findByRole("alert");
    click("もう一度");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(calls).toBe(2);
  });

  it("最初に戻すの「もう一度」は送り直して一覧を空にする", async () => {
    await askReset([["DELETE /api/preferences", failOnce(NONE)]]);
    click("最初に戻す");
    fireEvent.click(await screen.findByRole("button", { name: "もう一度" }));
    await screen.findByText("最初に戻しました");
    expect(screen.queryByText("あなた")).toBeNull();
  });

  it("最初に戻しても、手で書いた項目は画面に残る", async () => {
    await ready([["DELETE /api/preferences", NONE]], {
      ...PREFS,
      callName: entry("ハル", "manual"),
      persona: entry(PERSONA, "manual"),
      likedTags: entry("職場", "manual"),
      voice: entry("低め", "manual"),
    });
    click("もっと（最初に戻す）");
    click("おぼえた好みを最初に戻す");
    click("最初に戻す");
    await screen.findByText("最初に戻しました");
    for (const kept of ["ハル", PERSONA, "職場", "低め"]) {
      expect(screen.getByText(kept)).toBeInTheDocument();
    }
    // 会話と出会うからおぼえた札と場面は消える
    expect(screen.queryByText("強気")).toBeNull();
    expect(screen.queryByText("夜の店・帰り道")).toBeNull();
  });

  it("「元に戻す」の保存が終わるまで、最初に戻すと書き換えを始められない", async () => {
    let finish: (response: Response) => void = () => undefined;
    await saveAndUndo(
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        }),
    );
    const more = screen.getByRole("button", { name: "もっと（最初に戻す）" });
    const row = screen.getByRole("button", { name: "呼ばれ方を書き換える" });
    expect(more).toBeDisabled();
    expect(row).toBeDisabled();
    finish(Response.json(PREFS));
    await waitFor(() => expect(more).toBeEnabled());
    expect(row).toBeEnabled();
  });

  it("保存している間に戻る操作をしても、確かめは出ず画面に残る", async () => {
    stubApi([
      ["PATCH /api/preferences", pending],
      ["GET /api/preferences", PREFS],
    ]);
    const { router } = await renderAt(<LearnedPreferenceScreen />, "/preferences", [
      "/settings",
      "/my",
    ]);
    await screen.findByRole("button", { name: "もっと（最初に戻す）" });
    click("呼ばれ方を書き換える");
    type("呼ばれ方", "ユウ");
    click("保存");
    // 止められた移動の Promise は返らないので待たない
    await act(async () => {
      void router.navigate({ to: "/my" });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(screen.queryByText("保存せずに閉じる")).toBeNull();
    expect(router.state.location.pathname).toBe("/preferences");
    expect(screen.getByRole("button", { name: "保存しています" })).toBeInTheDocument();
  });

  // 前の値は画面が知らない隠れた行を落とすので送らず、どの書き換えかだけを送る
  it("「元に戻す」は、保存した時と同じ番号だけを送って一覧を戻す", async () => {
    const fetchMock = await saveAndUndo(PREFS);
    expect(await screen.findByText("あなた")).toBeInTheDocument();
    const [saved, undone] = ["PATCH", "POST"].map((method) =>
      JSON.parse(String(sent(fetchMock, method)[0][1]?.body)),
    );
    expect(saved).toEqual({ key: "callName", value: "ユウ", editId: expect.any(String) });
    expect(undone).toEqual({ key: "callName", editId: saved.editId });
  });

  it("保存の「もう一度」は、前と同じ番号で送る", async () => {
    const fetchMock = await openWith([
      ["PATCH /api/preferences", failOnce(SAVED)],
      ["GET /api/preferences", PREFS],
    ]);
    fireEvent.click(await screen.findByRole("button", { name: "呼ばれ方を書き換える" }));
    type("呼ばれ方", "ユウ");
    click("保存");
    await screen.findByRole("alert");
    click("もう一度");
    await screen.findByRole("button", { name: "元に戻す" });
    const ids = sent(fetchMock, "PATCH").map(([, init]) => JSON.parse(String(init?.body)).editId);
    expect(ids).toEqual([expect.any(String), ids[0]]);
  });

  // 送り直すまでに会話から覚えた分は、サーバーが消さずに返す
  it("空にして保存した後は、空でなくサーバーが返した値を出す", async () => {
    await openCallName([
      ["PATCH /api/preferences", { ...PREFS, callName: entry("タケ"), undoable: true }],
    ]);
    type("呼ばれ方", "");
    click("保存");
    await screen.findByRole("button", { name: "元に戻す" });
    expect(screen.getByText("タケ")).toBeInTheDocument();
  });

  // 記憶を消した後などは、送った文とサーバーに残る値が食い違う
  it("「元に戻す」の後は、前の値でなくサーバーが返した値を出す", async () => {
    await saveAndUndo({ ...PREFS, callName: entry("ハル") });
    expect(await screen.findByText("ハル")).toBeInTheDocument();
    expect(screen.queryByText("あなた")).toBeNull();
  });

  it("もう戻せない時はそう知らせて、今の好みを読み直す", async () => {
    let reads = 0;
    await openWith([
      ["PATCH /api/preferences", SAVED],
      ["POST /api/preferences", failed(409)],
      [
        "GET /api/preferences",
        () => Response.json(++reads === 1 ? PREFS : { ...PREFS, callName: entry("ハル") }),
      ],
    ]);
    fireEvent.click(await screen.findByRole("button", { name: "呼ばれ方を書き換える" }));
    type("呼ばれ方", "ユウ");
    click("保存");
    fireEvent.click(await screen.findByRole("button", { name: "元に戻す" }));
    expect(await screen.findByText("もう元に戻せません。")).toBeInTheDocument();
    expect(await screen.findByText("ハル")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "もっと（最初に戻す）" })).toBeEnabled();
  });

  // シートの裏の知らせは押せないので、開いている間に消えると取り消せなくなる
  it("「…」のシートを開いている間は知らせを消さず、閉じた後に「元に戻す」を押せる", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      await saveName({ ...PREFS, undoable: true });
      await screen.findByRole("button", { name: "元に戻す" });
      click("もっと（最初に戻す）");
      await act(() => vi.advanceTimersByTimeAsync(TOAST_MS * 2));
      click("操作を閉じる");
      expect(screen.getByRole("button", { name: "元に戻す" })).toBeInTheDocument();
      await act(() => vi.advanceTimersByTimeAsync(TOAST_MS));
      expect(screen.queryByRole("button", { name: "元に戻す" })).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("保存している間は札を変えられない", async () => {
    await ready([["PATCH /api/preferences", pending]]);
    click("よく選ぶ札を書き換える");
    click("職場");
    click("保存");
    expect(screen.getByRole("button", { name: "年上" })).toBeDisabled();
  });
});
