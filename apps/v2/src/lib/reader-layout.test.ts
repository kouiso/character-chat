import { describe, expect, it } from "vitest";

import { layoutChapter } from "./reader-layout";

const lines = (count: number) => Array.from({ length: count }, (_, i) => `段落${i + 1}`).join("\n");
const shape = (input: Parameters<typeof layoutChapter>[0]) =>
  layoutChapter(input).map((block) => (block.kind === "text" ? block.text : block.media));
const base = { narration: "", body: "", imageKey: null, comicKeys: null, videoKey: null };

describe("章の絵を本文の途中へ置く決まり", () => {
  it("挿絵 1 枚は段落の前半（切り上げ）の後に置く（板の途中の章: 9 段なら 5 段めの後）", () => {
    const result = shape({ ...base, narration: "前置き", body: lines(8), imageKey: "a" });
    expect(result.indexOf("illustration")).toBe(5);
    expect(result).toHaveLength(10);
  });

  it("3 種そろう章は残りを半分ずつ使う（板の最初の章: 6 段なら 3・5・6 段めの後）", () => {
    const result = shape({
      narration: "前置き",
      body: lines(5),
      imageKey: "a",
      comicKeys: '["a",null,"b","c"]',
      videoKey: "v",
    });
    expect(result).toEqual([
      "前置き",
      "段落1",
      "段落2",
      "illustration",
      "段落3",
      "段落4",
      "comic",
      "段落5",
      "clip",
    ]);
  });

  it("空行は段落に数えない", () => {
    expect(shape({ ...base, body: "一\n\n  \n二", imageKey: "a" })).toEqual([
      "一",
      "illustration",
      "二",
    ]);
  });

  it("段落が 1 つなら、絵はその後に順に並ぶ", () => {
    expect(shape({ ...base, body: "一", imageKey: "a", videoKey: "v" })).toEqual([
      "一",
      "illustration",
      "clip",
    ]);
  });

  it("本文が無ければ絵だけが残る", () => {
    expect(shape({ ...base, videoKey: "v" })).toEqual(["clip"]);
    expect(shape(base)).toEqual([]);
  });
});
