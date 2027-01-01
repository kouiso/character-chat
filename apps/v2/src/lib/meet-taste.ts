export const RELATION_CHIPS = ["同棲", "職場", "禁断", "再会", "初対面"] as const;
export const ATTITUDE_CHIPS = ["甘々", "強気", "受け身", "ツンデレ", "そっけない"] as const;

const TASTE_KEY = "v2-meet-taste";

export type MeetTaste = {
  answered: boolean;
  tags: string[];
};

const KNOWN_CHIPS: readonly string[] = [...RELATION_CHIPS, ...ATTITUDE_CHIPS];

export const readMeetTaste = (): MeetTaste => {
  try {
    const raw = localStorage.getItem(TASTE_KEY);
    if (raw === null) return { answered: false, tags: [] };
    const parsed: unknown = JSON.parse(raw);
    const tags =
      typeof parsed === "object" &&
      parsed !== null &&
      "tags" in parsed &&
      Array.isArray(parsed.tags)
        ? parsed.tags.filter(
            (tag): tag is string => typeof tag === "string" && KNOWN_CHIPS.includes(tag),
          )
        : [];
    return { answered: true, tags };
  } catch {
    return { answered: false, tags: [] };
  }
};

export const writeMeetTaste = (tags: readonly string[]): boolean => {
  try {
    localStorage.setItem(TASTE_KEY, JSON.stringify({ tags }));
    return true;
  } catch {
    return false;
  }
};

// avoided はおぼえた「あまり選ばない札」の子。端末の札に合っても後ろに置く。
// liked は利用者が手で選んだ「よく選ぶ札」に合う数。端末の札は最初に 1 回答えた物なので、後で選んだ方を先にする
export const sortByTaste = <
  T extends { tags: readonly string[]; avoided?: boolean; liked?: number },
>(
  items: readonly T[],
  tags: readonly string[],
): readonly T[] => {
  if (tags.length === 0) return items;
  const score = (item: T) =>
    tags.filter((chip) => item.tags.some((tag) => tag.includes(chip))).length;
  return items
    .map((item, index) => ({ item, index, score: score(item) }))
    .sort(
      (a, b) =>
        Number(a.item.avoided ?? false) - Number(b.item.avoided ?? false) ||
        (b.item.liked ?? 0) - (a.item.liked ?? 0) ||
        b.score - a.score ||
        a.index - b.index,
    )
    .map(({ item }) => item);
};
