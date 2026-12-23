// ストーリー API クライアント（RIT-214）。
export type StorySummary = {
  id: string;
  title: string;
  characterId: string;
  characterName: string | null;
  worldview: string;
  chapterCount: number;
  updatedAt: number;
};

export type StoryChapter = {
  id: string;
  ord: number;
  title: string;
  body: string;
  narration: string;
  imageKey: string | null;
  comicKeys: string | null;
  videoKey: string | null;
  videoTaskId: string | null;
  updatedAt: number;
};

// comic_keys の JSON。壊れていても画面を落とさず空へ倒す。
export const parseComicKeys = (raw: string | null): (string | null)[] => {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as (string | null)[]) : [];
  } catch {
    return [];
  }
};

export type StoryDetail = Omit<StorySummary, "chapterCount"> & {
  createdAt: number;
  chapters: StoryChapter[];
};

const readJson = async <T>(res: Response): Promise<T> => {
  if (!res.ok) throw new Error(`api ${res.status}`);
  return (await res.json()) as T;
};

// 本文を使わない呼び出しも、失敗は投げて画面の失敗の状態へ回す
const ensureOk = (res: Response): void => {
  if (!res.ok) throw new Error(`api ${res.status}`);
};

export const loadStories = (): Promise<StorySummary[]> =>
  fetch("/api/stories").then((res) => readJson<StorySummary[]>(res));

export const createStory = (input: {
  characterId: string;
  title: string;
  worldview?: string;
}): Promise<{ id: string }> =>
  fetch("/api/stories", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  }).then((res) => readJson<{ id: string }>(res));

export const loadStory = (id: string): Promise<StoryDetail> =>
  fetch(`/api/stories/${encodeURIComponent(id)}`).then((res) => readJson<StoryDetail>(res));

export const saveStory = (
  id: string,
  input: { title?: string; worldview?: string },
): Promise<void> =>
  fetch(`/api/stories/${encodeURIComponent(id)}`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  }).then(ensureOk);

// 404 は別の所で消し終わっている。残っていると言うと嘘になるので成功にする
export const deleteStory = (id: string): Promise<void> =>
  fetch(`/api/stories/${encodeURIComponent(id)}`, { method: "DELETE" }).then((res) => {
    if (res.status !== 404) ensureOk(res);
  });

export const addChapter = (storyId: string): Promise<{ id: string }> =>
  fetch(`/api/stories/${encodeURIComponent(storyId)}/chapters`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({}),
  }).then((res) => readJson<{ id: string }>(res));

export const saveChapter = (
  storyId: string,
  chapterId: string,
  input: { title?: string; body?: string; narration?: string },
): Promise<void> =>
  fetch(`/api/stories/${encodeURIComponent(storyId)}/chapters/${encodeURIComponent(chapterId)}`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  }).then(ensureOk);

export const deleteChapter = (storyId: string, chapterId: string): Promise<void> =>
  fetch(`/api/stories/${encodeURIComponent(storyId)}/chapters/${encodeURIComponent(chapterId)}`, {
    method: "DELETE",
  }).then(ensureOk);

export const reorderChapters = (storyId: string, ids: string[]): Promise<void> =>
  fetch(`/api/stories/${encodeURIComponent(storyId)}/chapters/reorder`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ids }),
  }).then(ensureOk);

export const generateIllustration = (
  storyId: string,
  chapterId: string,
): Promise<{ imageUrl: string }> =>
  fetch(
    `/api/stories/${encodeURIComponent(storyId)}/chapters/${encodeURIComponent(chapterId)}/illustration`,
    { method: "POST" },
  ).then((res) => readJson<{ imageUrl: string }>(res));

export const generateComic = (
  storyId: string,
  chapterId: string,
): Promise<{ panels: (string | null)[]; comicUrls: (string | null)[] }> =>
  fetch(
    `/api/stories/${encodeURIComponent(storyId)}/chapters/${encodeURIComponent(chapterId)}/comic`,
    { method: "POST" },
  ).then((res) => readJson<{ panels: (string | null)[]; comicUrls: (string | null)[] }>(res));

export const startVideo = (storyId: string, chapterId: string): Promise<{ status: string }> =>
  fetch(
    `/api/stories/${encodeURIComponent(storyId)}/chapters/${encodeURIComponent(chapterId)}/video`,
    { method: "POST" },
  ).then((res) => readJson<{ status: string }>(res));

export const pollVideo = (
  storyId: string,
  chapterId: string,
): Promise<{ status: string; videoUrl?: string }> =>
  fetch(
    `/api/stories/${encodeURIComponent(storyId)}/chapters/${encodeURIComponent(chapterId)}/video`,
  ).then((res) => readJson<{ status: string; videoUrl?: string }>(res));
