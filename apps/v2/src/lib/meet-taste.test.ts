import { afterEach, describe, expect, it, vi } from "vitest";

import { readMeetTaste, sortByTaste, writeMeetTaste } from "./meet-taste";

let setItemSpy: ReturnType<typeof vi.spyOn> | undefined;

afterEach(() => {
  setItemSpy?.mockRestore();
  setItemSpy = undefined;
  localStorage.clear();
});

describe("sortByTaste", () => {
  const a = { id: "a", tags: ["甘々"] };
  const b = { id: "b", tags: ["職場", "強気"] };
  const c = { id: "c", tags: ["職場", "強気", "再会"] };

  it("好みが空なら並びを変えない", () => {
    expect(sortByTaste([a, b, c], [])).toEqual([a, b, c]);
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
    setItemSpy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("denied");
    });
    expect(writeMeetTaste(["職場"])).toBe(false);
  });
});
