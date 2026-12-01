// @vitest-environment node
import { describe, expect, it } from "vitest";

import type { CatalogItem } from "./api-publish";
import { parseCatalogQuery, parseTags, queryCatalogItems } from "./catalog-query";

const item = (over: Partial<CatalogItem> & { characterId: string }): CatalogItem => ({
  name: over.characterId,
  avatar: null,
  greeting: "",
  tags: [],
  summary: null,
  authorUserId: "u",
  publishedAt: 0,
  playCount: 0,
  ...over,
});

const ITEMS = [
  item({
    characterId: "a",
    name: "ミア",
    tags: ["幼なじみ", "Fantasy"],
    publishedAt: 10,
    playCount: 5,
  }),
  item({ characterId: "b", name: "ルカ", summary: "海辺の案内人", publishedAt: 30, playCount: 5 }),
  item({
    characterId: "c",
    name: "ノア",
    greeting: "おはよう",
    tags: ["先輩"],
    publishedAt: 20,
    playCount: 9,
  }),
];

const ids = (list: CatalogItem[]) => list.map((i) => i.characterId);
const query = (q: string) => {
  const parsed = parseCatalogQuery(new URLSearchParams(q));
  if (!parsed.ok) throw new Error(parsed.message);
  return parsed.value;
};

describe("parseCatalogQuery", () => {
  it("何も無ければ絞らず新着順", () => {
    expect(query("")).toEqual({ text: "", tag: "", sort: "new" });
  });
  it("前後の空白は落とす", () => {
    expect(query("q=%20ミア%20&tag=%20先輩")).toMatchObject({ text: "ミア", tag: "先輩" });
  });
  it("sort が不正なら 422 相当のエラー", () => {
    expect(parseCatalogQuery(new URLSearchParams("sort=rank")).ok).toBe(false);
  });
  it("100字ちょうどは通り、101字は止める", () => {
    expect(parseCatalogQuery(new URLSearchParams(`q=${"あ".repeat(100)}`)).ok).toBe(true);
    expect(parseCatalogQuery(new URLSearchParams(`q=${"あ".repeat(101)}`)).ok).toBe(false);
    expect(parseCatalogQuery(new URLSearchParams(`tag=${"あ".repeat(101)}`)).ok).toBe(false);
  });
  it("絵文字は見えるとおり1字と数え、100字以内なら通す", () => {
    expect(parseCatalogQuery(new URLSearchParams(`q=${"😀".repeat(100)}`)).ok).toBe(true);
    expect(parseCatalogQuery(new URLSearchParams(`q=${"😀".repeat(101)}`)).ok).toBe(false);
  });
});

describe("queryCatalogItems", () => {
  it("新着順は公開日時の新しい順", () => {
    expect(ids(queryCatalogItems(ITEMS, query("")))).toEqual(["b", "c", "a"]);
  });
  it("人気順は再生数の多い順で、同数は新しい順", () => {
    expect(ids(queryCatalogItems(ITEMS, query("sort=popular")))).toEqual(["c", "b", "a"]);
  });
  it("タグは完全一致で絞る（部分一致・大文字小文字違いの扱い）", () => {
    expect(ids(queryCatalogItems(ITEMS, query("tag=先輩")))).toEqual(["c"]);
    expect(ids(queryCatalogItems(ITEMS, query("tag=fantasy")))).toEqual(["a"]);
    expect(ids(queryCatalogItems(ITEMS, query("tag=幼")))).toEqual([]);
  });
  it("言葉は名前・紹介・あいさつ・タグのどれに入っていても拾う", () => {
    expect(ids(queryCatalogItems(ITEMS, query("q=ミア")))).toEqual(["a"]);
    expect(ids(queryCatalogItems(ITEMS, query("q=海辺")))).toEqual(["b"]);
    expect(ids(queryCatalogItems(ITEMS, query("q=おはよ")))).toEqual(["c"]);
    expect(ids(queryCatalogItems(ITEMS, query("q=幼なじ")))).toEqual(["a"]);
  });
  it("ギリシャ語の語末シグマ（ς）でも大文字の語で部分一致する", () => {
    const greek = [
      item({ characterId: "g", name: "ΟΣΚΑΡ" }),
      item({ characterId: "h", name: "ΑΟΣ" }),
    ];
    expect(ids(queryCatalogItems(greek, query("q=ΟΣ"))).sort()).toEqual(["g", "h"]);
    expect(ids(queryCatalogItems(greek, query("q=αος")))).toEqual(["h"]);
  });
  it("タグと言葉は両方満たす物だけ残し、人気順とも組み合わせられる", () => {
    expect(ids(queryCatalogItems(ITEMS, query("tag=先輩&q=ミア")))).toEqual([]);
    expect(ids(queryCatalogItems(ITEMS, query("tag=先輩&q=ノア&sort=popular")))).toEqual(["c"]);
  });
  it("一致が無ければ空配列、公開が0件でも空配列", () => {
    expect(queryCatalogItems(ITEMS, query("q=存在しない"))).toEqual([]);
    expect(queryCatalogItems([], query("sort=popular"))).toEqual([]);
  });
  it("元の配列の並びは変えない", () => {
    const before = ids(ITEMS);
    queryCatalogItems(ITEMS, query("sort=popular"));
    expect(ids(ITEMS)).toEqual(before);
  });
});

describe("parseTags", () => {
  it("壊れた JSON・配列でない値・null は札なし", () => {
    expect(parseTags(null)).toEqual([]);
    expect(parseTags("{")).toEqual([]);
    expect(parseTags('{"a":1}')).toEqual([]);
    expect(parseTags('["a","b"]')).toEqual(["a", "b"]);
  });
});
