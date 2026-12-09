import { afterEach, describe, expect, it } from "vitest";

import { readMeetTaste, sortByTaste, writeMeetTaste } from "./meet-taste";

afterEach(() => localStorage.clear());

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
  });
});
