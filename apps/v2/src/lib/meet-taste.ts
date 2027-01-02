export const RELATION_CHIPS = ["同棲", "職場", "禁断", "再会", "初対面"] as const;
export const ATTITUDE_CHIPS = ["甘々", "強気", "受け身", "ツンデレ", "そっけない"] as const;

const TASTE_KEY = "v2-meet-taste";

export type MeetTaste = {
  answered: boolean;
  tags: string[];
  // 選んだ時刻。時刻を残す前の端末の札には無い
  chosenAt?: number;
};

const KNOWN_CHIPS: readonly string[] = [...RELATION_CHIPS, ...ATTITUDE_CHIPS];

const readChosenAt = (parsed: unknown): number | undefined =>
  typeof parsed === "object" &&
  parsed !== null &&
  "chosenAt" in parsed &&
  typeof parsed.chosenAt === "number"
    ? parsed.chosenAt
    : undefined;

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
    return { answered: true, tags, chosenAt: readChosenAt(parsed) };
  } catch {
    return { answered: false, tags: [] };
  }
};

export const writeMeetTaste = (tags: readonly string[], chosenAt?: number): boolean => {
  try {
    localStorage.setItem(TASTE_KEY, JSON.stringify({ tags, chosenAt }));
    return true;
  } catch {
    return false;
  }
};

// avoided はおぼえた「あまり選ばない札」の子。端末の札に合っても後ろに置く。
// liked は利用者が手で選んだ「よく選ぶ札」に合う数、likedAt はその札を選んだ時刻。
// 端末の札も手の札も選び直せるので、後で選んだ方を先にする。端末の札に時刻が無い時は手の札を先にする
export const sortByTaste = <
  T extends { tags: readonly string[]; avoided?: boolean; liked?: number; likedAt?: number },
>(
  items: readonly T[],
  tags: readonly string[],
  chosenAt?: number,
): readonly T[] => {
  if (tags.length === 0) return items;
  const score = (item: T) =>
    tags.filter((chip) => item.tags.some((tag) => tag.includes(chip))).length;
  // どちらを先にするかは子ごとに変えず、並び全体で 1 つに決める
  const tasteFirst =
    chosenAt !== undefined && items.every((item) => (item.likedAt ?? 0) < chosenAt);
  return items
    .map((item, index) => ({ item, index, score: score(item) }))
    .sort(
      (a, b) =>
        Number(a.item.avoided ?? false) - Number(b.item.avoided ?? false) ||
        (tasteFirst ? 0 : (b.item.liked ?? 0) - (a.item.liked ?? 0)) ||
        b.score - a.score ||
        a.index - b.index,
    )
    .map(({ item }) => item);
};
