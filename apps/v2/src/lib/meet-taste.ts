// 出会うの「好み」。初回に選んだ札を端末へ残し、出会うの並びの先頭へ寄せる。
export const RELATION_CHIPS = ["同棲", "職場", "禁断", "再会", "初対面"] as const;
export const ATTITUDE_CHIPS = ["甘々", "強気", "受け身", "ツンデレ", "そっけない"] as const;

const TASTE_KEY = "v2-meet-taste";

export type MeetTaste = {
  // 初回の画面で選ぶか飛ばすかを済ませたか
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
    // 読めない時は選び直してもらう。端末が読めないなら出し続けても害は小さい
    return { answered: false, tags: [] };
  }
};

// 飛ばす時は空の配列で残す。次から画面を出さず、並びも変えない。
export const writeMeetTaste = (tags: readonly string[]): void => {
  try {
    localStorage.setItem(TASTE_KEY, JSON.stringify({ tags }));
  } catch {
    // 書けなくても今のセッションの並びには効く
  }
};

// 選んだ札を多く含む子を先へ寄せる。同点は元の順のまま。外す子は無いので、選んでも空にならない。
export const sortByTaste = <T extends { tags: readonly string[] }>(
  items: readonly T[],
  tags: readonly string[],
): readonly T[] => {
  if (tags.length === 0) return items;
  const score = (item: T) =>
    tags.filter((chip) => item.tags.some((tag) => tag.includes(chip))).length;
  return items
    .map((item, index) => ({ item, index, score: score(item) }))
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map(({ item }) => item);
};
