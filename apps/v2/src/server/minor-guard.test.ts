import { describe, expect, it } from "vitest";

import { assertAdultOnly, MINOR_NEGATIVE_TAGS, MinorContentError } from "./minor-guard";

describe("assertAdultOnly", () => {
  it("年齢が 18 未満の文は通さない", () => {
    expect(() => assertAdultOnly(["17歳"])).toThrow(MinorContentError);
  });
  it("成人の文は通す", () => {
    expect(() => assertAdultOnly(["25歳の店主。花の話が好き。", null])).not.toThrow();
  });
  it("全角の数字で書いても通さない", () => {
    expect(() => assertAdultOnly(["１７歳"])).toThrow(MinorContentError);
  });
  it("画像の語の重みは年齢と読まない", () => {
    expect(() => assertAdultOnly(["(vintage:1.2), (village:1.1)"])).not.toThrow();
    expect(() => assertAdultOnly(["(age 15:1.3)"])).toThrow(MinorContentError);
  });
  it("画像の除外語は短い固定の 2 語", () => {
    expect(MINOR_NEGATIVE_TAGS).toBe("child, underage");
  });
});
