// 始まり方は作るたびに課金する。画面の読み込みから本物の API まで通して、model を呼ぶ回数を数える。
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { handleOpeningsRequest } from "../server/api-openings";

import { clearOpeningsCache, forgetOpenings, sharedOpenings, StartSheet } from "./start-sheet";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  background: "夜勤明けの朝に駅前で会う",
  openingScenes: new Array<string>(),
}));

vi.mock("../server/platform", () => ({
  getPlatform: async () => ({ env: { DB: {}, OPENROUTER_API_KEY: "test-key" } }),
}));
vi.mock("../server/user-settings", () => ({
  readSafeMode: async () => false,
  readChatMode: async () => "light",
}));
vi.mock("../server/character-data.server", () => ({
  readCharacter: async () => ({ ok: { name: "案内役", systemPrompt: "" } }),
}));
vi.mock("../server/identity", () => ({
  LOCAL_USER_ID: "local",
  resolveEditorUserId: async () => "local",
}));
vi.mock("@v2/engine", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createModelChain: () => [{ name: "m", model: { invoke: mocks.invoke } }],
}));
vi.mock("@v2/db", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createDb: () => ({}),
  readCharacterDetail: async () => ({
    content: {
      name: "案内役",
      bio: "",
      personality: "旅の案内人",
      background: mocks.background,
      worldSetting: "",
      userRelationship: "",
      openingScenes: mocks.openingScenes,
    },
  }),
}));

const made = JSON.stringify([{ scene: "雨の駅前で", relation: "初めて会う人" }]);

// 返事が届く前に切れた時を作る
let drop = false;

beforeEach(() => {
  drop = false;
  mocks.background = "夜勤明けの朝に駅前で会う";
  mocks.openingScenes = [];
  mocks.invoke.mockReset().mockResolvedValue({ content: made });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const response = await handleOpeningsRequest(
        "c1",
        new Request(new URL(url, "https://app.example"), init),
      );
      if (drop) throw new TypeError("Failed to fetch");
      return response;
    }),
  );
});

afterEach(() => {
  cleanup();
  // 壊した端末の保存を戻してから消す。順が逆だと次の試験へ残る
  vi.unstubAllGlobals();
  clearOpeningsCache();
});

const scenes = async () => (await sharedOpenings("c1")).map((opening) => opening.scene);
// 再読み込み。画面の中の記憶だけが消える
const reload = () => forgetOpenings("c1");

describe("始まり方の使い回し", () => {
  it("開き直しても再読み込みしても、model は 1 回", async () => {
    expect(await scenes()).toEqual(["雨の駅前で"]);
    reload();
    expect(await scenes()).toEqual(["雨の駅前で"]);
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
  });

  it("キャラの設定が変わった時だけ作り直す", async () => {
    await scenes();
    reload();
    mocks.background = "港の喫茶店で働く";
    await scenes();
    reload();
    await scenes();
    expect(mocks.invoke).toHaveBeenCalledTimes(2);
  });

  it("手で足した始まり方を挟んで同じ資料へ戻っても、model は 1 回", async () => {
    await scenes();
    reload();
    mocks.openingScenes = ["図書館の窓ぎわで"];
    expect(await scenes()).toEqual(["図書館の窓ぎわで"]);
    reload();
    mocks.openingScenes = [];
    expect(await scenes()).toEqual(["雨の駅前で"]);
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
  });

  it("2 つのタブで同時に開いても 1 回", async () => {
    // 端末に 1 つだけの lock の代わり
    let queue: Promise<unknown> = Promise.resolve();
    vi.stubGlobal("navigator", {
      onLine: true,
      locks: {
        request: (_name: string, task: () => Promise<unknown>) => {
          const run = queue.then(task, task);
          queue = run.catch(() => {});
          return run;
        },
      },
    });
    const first = sharedOpenings("c1");
    // 別のタブは画面の中の記憶を持たない
    reload();
    const second = sharedOpenings("c1");
    await Promise.all([first, second]);
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
  });

  it("失敗は、開き直しても自動では呼び直さない", async () => {
    mocks.invoke.mockRejectedValue(new Error("upstream down"));
    await expect(scenes()).rejects.toThrow();
    reload();
    await expect(scenes()).rejects.toThrow();
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
  });

  it("返事が届かなかった時も、開き直しでは呼び直さない", async () => {
    drop = true;
    await expect(scenes()).rejects.toThrow();
    drop = false;
    reload();
    await expect(scenes()).rejects.toThrow();
    reload();
    await expect(scenes()).rejects.toThrow();
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
  });

  // 再読み込みやタブを閉じると、読み込みは答えも失敗も返さずに消える
  it("作っている途中で再読み込みしても、呼び直さない", async () => {
    const real = fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        await real(url, init);
        return new Promise<Response>(() => {});
      }),
    );
    void sharedOpenings("c1");
    await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledTimes(1));
    reload();
    vi.stubGlobal("fetch", real);
    await expect(scenes()).rejects.toThrow();
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
  });

  it("本文が途中で切れた時も、呼び直さない", async () => {
    const real = fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        const response = await real(url, init);
        return new Response("{", { status: response.status, headers: response.headers });
      }),
    );
    await expect(scenes()).rejects.toThrow();
    reload();
    vi.stubGlobal("fetch", real);
    await expect(scenes()).rejects.toThrow();
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["圏外", false, null],
    ["見えない子", true, 404],
  ])("%sで作っていない時は、次に開くと作る", async (_name, onLine, status) => {
    const real = fetch;
    vi.stubGlobal("navigator", { onLine });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        if (status === null) throw new TypeError("Failed to fetch");
        return new Response("{}", { status });
      }),
    );
    await expect(scenes()).rejects.toThrow();
    reload();
    vi.stubGlobal("navigator", { onLine: true });
    vi.stubGlobal("fetch", real);
    expect(await scenes()).toEqual(["雨の駅前で"]);
  });

  it("確かめられない時は、前に読めた物を出す", async () => {
    await scenes();
    reload();
    drop = true;
    expect(await scenes()).toEqual(["雨の駅前で"]);
  });

  // 資料を変えた後の作り直しが、答えを残せずに終わる形
  it.each([
    ["通信が切れた", () => Promise.reject(new TypeError("Failed to fetch"))],
    ["再読み込みやタブを閉じた", () => new Promise<Response>(() => {})],
    ["鍵の無い 5xx が返った", () => Promise.resolve(new Response("{}", { status: 503 }))],
  ])("読めた後の作り直しで%s時、「もう一度」まで呼び直さない", async (_name, after) => {
    await scenes();
    reload();
    mocks.background = "港の喫茶店で働く";
    const real = fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        await real(url, init);
        return after();
      }),
    );
    void sharedOpenings("c1").catch(() => {});
    await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledTimes(2));
    vi.stubGlobal("fetch", real);
    for (let count = 0; count < 3; count += 1) {
      reload();
      await expect(scenes()).rejects.toThrow();
    }
    expect(mocks.invoke).toHaveBeenCalledTimes(2);
    reload();
    await sharedOpenings("c1", { retry: true });
    expect(mocks.invoke).toHaveBeenCalledTimes(3);
  });

  it.each([
    ["通信が切れた", () => Promise.reject(new TypeError("Failed to fetch"))],
    ["鍵の無い 5xx が返った", () => Promise.resolve(new Response("{}", { status: 503 }))],
  ])("手で足した分を読んだ後の取得で%s時、前に作った場面を出さない", async (_name, after) => {
    await scenes();
    reload();
    mocks.openingScenes = ["図書館の窓ぎわで"];
    expect(await scenes()).toEqual(["図書館の窓ぎわで"]);
    const real = fetch;
    vi.stubGlobal("fetch", vi.fn(after));
    for (let count = 0; count < 2; count += 1) {
      reload();
      await expect(scenes()).rejects.toThrow();
    }
    vi.stubGlobal("fetch", real);
    // 手で足した分を消せば、残してあった答えをそのまま使う
    reload();
    mocks.openingScenes = [];
    expect(await scenes()).toEqual(["雨の駅前で"]);
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
  });

  it("返事が届かなくても、資料が同じなら前に読めた物を出し続ける", async () => {
    await scenes();
    reload();
    drop = true;
    await scenes();
    drop = false;
    reload();
    expect(await scenes()).toEqual(["雨の駅前で"]);
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
  });

  it("送った後に圏外になった時も、呼び直さない", async () => {
    const real = fetch;
    vi.stubGlobal("navigator", { onLine: true });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        await real(url, init);
        vi.stubGlobal("navigator", { onLine: false });
        throw new TypeError("Failed to fetch");
      }),
    );
    await expect(scenes()).rejects.toThrow();
    reload();
    vi.stubGlobal("navigator", { onLine: true });
    vi.stubGlobal("fetch", real);
    await expect(scenes()).rejects.toThrow();
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
  });

  it("失敗の後に圏外で「もう一度」を押しても、次に開いただけでは呼ばない", async () => {
    mocks.invoke.mockRejectedValueOnce(new Error("upstream down"));
    await expect(scenes()).rejects.toThrow();
    reload();
    const real = fetch;
    vi.stubGlobal("navigator", { onLine: false });
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    await expect(sharedOpenings("c1", { retry: true })).rejects.toThrow();
    reload();
    vi.stubGlobal("navigator", { onLine: true });
    vi.stubGlobal("fetch", real);
    await expect(scenes()).rejects.toThrow();
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
  });

  const denied = () => {
    throw new DOMException("denied", "QuotaExceededError");
  };
  // 置き換えるのは localStorage そのもの。使えない端末と満杯の端末を作る
  const breakStorage = (broken: { getItem?: boolean; setItem?: boolean }) => {
    const real = localStorage;
    vi.stubGlobal("localStorage", {
      getItem: broken.getItem ? denied : (key: string) => real.getItem(key),
      setItem: broken.setItem ? denied : (key: string, value: string) => real.setItem(key, value),
      removeItem: (key: string) => real.removeItem(key),
    });
  };

  it.each([
    ["読めない", { getItem: true }],
    ["書けない", { setItem: true }],
    ["読み書きできない", { getItem: true, setItem: true }],
  ])("端末の保存が%s時も、開き直しは model 1 回", async (_name, broken) => {
    breakStorage(broken);
    await scenes();
    reload();
    expect(await scenes()).toEqual(["雨の駅前で"]);
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
  });

  it("端末の保存が満杯で古い答えが残っていても、作り直しは 1 回", async () => {
    await scenes();
    reload();
    breakStorage({ setItem: true });
    mocks.background = "港の喫茶店で働く";
    await scenes();
    reload();
    await scenes();
    expect(mocks.invoke).toHaveBeenCalledTimes(2);
  });

  it("始まり方を選ぶシートは、「もう一度」を押した時だけ作り直す", async () => {
    mocks.invoke.mockRejectedValueOnce(new Error("upstream down"));
    const sheet = () => (
      <StartSheet characterId="c1" characterName="案内役" onStart={vi.fn()} onClose={vi.fn()} />
    );
    const first = render(sheet());
    await screen.findByText("始まり方を読み込めませんでした。");
    first.unmount();
    reload();
    render(sheet());
    await screen.findByText("始まり方を読み込めませんでした。");
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "もう一度" }));
    await screen.findByText("雨の駅前で");
    expect(mocks.invoke).toHaveBeenCalledTimes(2);
  });
});
