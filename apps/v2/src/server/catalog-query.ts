// 公開カタログの絞り込みと並べ替え（GET /api/catalog の q・tag・sort）。
// DB に触らない純関数にして、境目の試験を D1 の模擬なしで書けるようにする。
import { z } from "zod";

import type { CatalogItem } from "./api-publish";

export const CATALOG_SORTS = ["new", "popular"] as const;
export type CatalogSort = (typeof CATALOG_SORTS)[number];

export type CatalogQuery = {
  // 名前・紹介・あいさつ・タグに含まれる語（大文字小文字は区別しない）。空なら絞らない。
  text: string;
  // タグの完全一致（大文字小文字は区別しない）。空なら絞らない。
  tag: string;
  sort: CatalogSort;
};

const TEXT_MAX = 100;
const tagsSchema = z.array(z.string());

// character.tags は JSON 文字列。壊れた行は札なしとして出す（api-meet.ts の parseTags と同じ扱い）。
export const parseTags = (raw: string | null): string[] => {
  if (!raw) return [];
  try {
    return tagsSchema.parse(JSON.parse(raw));
  } catch {
    return [];
  }
};

export const parseCatalogQuery = (
  params: URLSearchParams,
): { ok: true; value: CatalogQuery } | { ok: false; message: string } => {
  const text = (params.get("q") ?? "").trim();
  const tag = (params.get("tag") ?? "").trim();
  const sort = params.get("sort") ?? "new";
  if (text.length > TEXT_MAX || tag.length > TEXT_MAX)
    return { ok: false, message: `q と tag は${TEXT_MAX}字以内で指定してください。` };
  const parsedSort = CATALOG_SORTS.find((candidate) => candidate === sort);
  if (!parsedSort) return { ok: false, message: "sort は new か popular で指定してください。" };
  return { ok: true, value: { text, tag, sort: parsedSort } };
};

const fold = (value: string): string => value.toLowerCase();

export const queryCatalogItems = (items: CatalogItem[], query: CatalogQuery): CatalogItem[] => {
  const text = fold(query.text);
  const tag = fold(query.tag);
  const filtered = items.filter((item) => {
    if (tag && !item.tags.some((candidate) => fold(candidate) === tag)) return false;
    if (!text) return true;
    return [item.name, item.summary ?? "", item.greeting, ...item.tags].some((field) =>
      fold(field).includes(text),
    );
  });
  // 人気順は再生数の多い順。同数は新しい順に倒して、並びが毎回同じになるようにする。
  return [...filtered].sort((a, b) =>
    query.sort === "popular"
      ? b.playCount - a.playCount || b.publishedAt - a.publishedAt
      : b.publishedAt - a.publishedAt,
  );
};
