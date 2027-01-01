import { afterEach, describe, expect, it, vi } from "vitest";

import { readMeetTaste, sortByTaste, writeMeetTaste } from "./meet-taste";

let restoreDeniedSetItem: (() => void) | undefined;

// Node 版と jsdom の組合せで、実体へ効くのが instance 側か prototype 側か変わる。
// 片方だけ刺すと CI と手元で結果が分かれるので、壊す試験では両方へ同じ失敗を入れる。
const denySetItem = (): (() => void) => {
  const spies = [localStorage, Storage.prototype].map((target) =>
    vi.spyOn(target, "setItem").mockImplementation(() => {
      throw new Error("denied");
    }),
  );
  return () => spies.forEach((spy) => spy.mockRestore());
};

afterEach(() => {
  restoreDeniedSetItem?.();
  restoreDeniedSetItem = undefined;
  localStorage.clear();
});

describe("sortByTaste", () => {
  const a = { id: "a", tags: ["甘々"] };
  const b = { id: "b", tags: ["職場", "強気"] };
  const c = { id: "c", tags: ["職場", "強気", "再会"] };

  it("好みが空なら並びを変えない", () => {
    expect(sortByTaste([a, b, c], [])).toEqual([a, b, c]);
  });

  it("あまり選ばない子は、端末の札に合っても後ろのまま", () => {
    const avoided = { id: "d", tags: ["職場", "再会"], avoided: true };
    expect(sortByTaste([a, c, avoided], ["職場", "再会"]).map((i) => i.id)).toEqual([
      "c",
      "a",
      "d",
    ]);
  });

  it("手で選んだ札に合う数は、端末の札より先に効く", () => {
    const chosen = { id: "e", tags: ["甘々"], liked: 1 };
    const avoided = { id: "f", tags: ["職場"], liked: 1, avoided: true };
    expect(sortByTaste([c, avoided, chosen], ["職場", "再会"]).map((i) => i.id)).toEqual([
      "e",
      "c",
      "f",
    ]);
  });

  // 札を両方で選べるので、利用者が後に選んだ方を先にする
  it.each([
    { name: "端末の札を後で選ぶと、端末の札", chosenAt: 200, expected: ["c", "e", "f"] },
    { name: "手の札を後で選ぶと、手の札", chosenAt: 50, expected: ["e", "c", "f"] },
    { name: "端末の札に時刻が無いと、手の札", chosenAt: undefined, expected: ["e", "c", "f"] },
  ])("$nameが先に効き、あまり選ばない子は後ろのまま", ({ chosenAt, expected }) => {
    const chosen = { id: "e", tags: ["甘々"], liked: 1, likedAt: 100 };
    const avoided = { id: "f", tags: ["職場", "再会"], liked: 1, likedAt: 100, avoided: true };
    const sorted = sortByTaste([avoided, chosen, c], ["職場", "再会"], chosenAt);
    expect(sorted.map((i) => i.id)).toEqual(expected);
  });

  it("合う札が多い順に先へ寄せ、同点は元の順を保つ", () => {
    expect(sortByTaste([a, b, c], ["職場", "再会"]).map((i) => i.id)).toEqual(["c", "b", "a"]);
    expect(sortByTaste([b, a, c], ["強気"]).map((i) => i.id)).toEqual(["b", "c", "a"]);
  });

  it("札の一部が合う子も合うと数える", () => {
    const x = { id: "x", tags: ["幼なじみ"] };
    const y = { id: "y", tags: ["同棲中の恋人"] };
    expect(sortByTaste([x, y], ["同棲"]).map((i) => i.id)).toEqual(["y", "x"]);
  });

  it("何も合わなくても子を外さず、元の順のまま返す", () => {
    expect(sortByTaste([a, b], ["禁断"]).map((i) => i.id)).toEqual(["a", "b"]);
  });
});

describe("readMeetTaste / writeMeetTaste", () => {
  it("未回答・回答済み・飛ばした場合を分ける", () => {
    expect(readMeetTaste()).toEqual({ answered: false, tags: [] });
    writeMeetTaste(["職場"]);
    expect(readMeetTaste()).toEqual({ answered: true, tags: ["職場"] });
    writeMeetTaste([]);
    expect(readMeetTaste()).toEqual({ answered: true, tags: [] });
  });

  it("選んだ時刻も残し、数でない時刻は時刻なしとして読む", () => {
    writeMeetTaste(["職場"], 100);
    expect(readMeetTaste()).toEqual({ answered: true, tags: ["職場"], chosenAt: 100 });
    localStorage.setItem("v2-meet-taste", JSON.stringify({ tags: ["職場"], chosenAt: "100" }));
    expect(readMeetTaste()).toEqual({ answered: true, tags: ["職場"] });
  });

  it("壊れた値や知らない札は捨て、壊れた値は未回答に戻す", () => {
    localStorage.setItem("v2-meet-taste", "{");
    expect(readMeetTaste()).toEqual({ answered: false, tags: [] });
    localStorage.setItem("v2-meet-taste", JSON.stringify({ tags: ["職場", "知らない札", 3] }));
    expect(readMeetTaste()).toEqual({ answered: true, tags: ["職場"] });
    localStorage.setItem("v2-meet-taste", JSON.stringify("x"));
    expect(readMeetTaste()).toEqual({ answered: true, tags: [] });
    localStorage.setItem("v2-meet-taste", JSON.stringify({ tags: "職場" }));
    expect(readMeetTaste()).toEqual({ answered: true, tags: [] });
  });

  it("端末へ書けない時は false を返す", () => {
    restoreDeniedSetItem = denySetItem();
    expect(writeMeetTaste(["職場"])).toBe(false);
  });
});
