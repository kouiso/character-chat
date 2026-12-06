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

export type StoryDetail = Omit<StorySummary, "chapterCount" | "characterName"> & {
  createdAt: number;
  chapters: StoryChapter[];
};

export type StoryForeshadow = {
  id: string;
  storyId: string;
  hint: string;
  condition: string;
  reveal: string;
  ord: number;
  createdAt: number;
  updatedAt: number;
};

export type ForeshadowInput = {
  hint: string;
  condition: string;
  reveal: string;
};

const readJson = async <T>(res: Response): Promise<T> => {
  if (!res.ok) throw new Error(`api ${res.status}`);
  return (await res.json()) as T;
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
  }).then(() => undefined);

export const deleteStory = (id: string): Promise<void> =>
  fetch(`/api/stories/${encodeURIComponent(id)}`, { method: "DELETE" }).then(() => undefined);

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
  }).then(() => undefined);

export const deleteChapter = (storyId: string, chapterId: string): Promise<void> =>
  fetch(`/api/stories/${encodeURIComponent(storyId)}/chapters/${encodeURIComponent(chapterId)}`, {
    method: "DELETE",
  }).then(() => undefined);

export const reorderChapters = (storyId: string, ids: string[]): Promise<void> =>
  fetch(`/api/stories/${encodeURIComponent(storyId)}/chapters/reorder`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ids }),
  }).then(() => undefined);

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

export type ForeshadowUnlock = {
  foreshadowId: string;
  unlockedTurn: number;
  unlockedBy: "model" | "manual";
};

export const loadForeshadows = (storyId: string): Promise<StoryForeshadow[]> =>
  fetch(`/api/stories/${encodeURIComponent(storyId)}/foreshadows`).then((res) =>
    readJson<StoryForeshadow[]>(res),
  );

export const addForeshadow = (storyId: string, input: ForeshadowInput): Promise<{ id: string }> =>
  fetch(`/api/stories/${encodeURIComponent(storyId)}/foreshadows`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  }).then((res) => readJson<{ id: string }>(res));

export const saveForeshadow = (
  storyId: string,
  foreshadowId: string,
  input: Partial<ForeshadowInput>,
): Promise<void> =>
  fetch(
    `/api/stories/${encodeURIComponent(storyId)}/foreshadows/${encodeURIComponent(foreshadowId)}`,
    {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    },
  )
    .then((res) => readJson<{ ok: boolean }>(res))
    .then(() => undefined);

export const deleteForeshadow = (storyId: string, foreshadowId: string): Promise<void> =>
  fetch(
    `/api/stories/${encodeURIComponent(storyId)}/foreshadows/${encodeURIComponent(foreshadowId)}`,
    { method: "DELETE" },
  )
    .then((res) => readJson<{ ok: boolean }>(res))
    .then(() => undefined);

const unlockUrl = (storyId: string, foreshadowId: string, conversationId?: string) => {
  const base = `/api/stories/${encodeURIComponent(storyId)}/foreshadows/${encodeURIComponent(foreshadowId)}/unlock`;
  return conversationId ? `${base}?conversationId=${encodeURIComponent(conversationId)}` : base;
};

export const loadForeshadowUnlocks = (
  storyId: string,
  foreshadowId: string,
  conversationId: string,
): Promise<ForeshadowUnlock[]> =>
  fetch(unlockUrl(storyId, foreshadowId, conversationId)).then((res) =>
    readJson<ForeshadowUnlock[]>(res),
  );

export const unlockForeshadow = (
  storyId: string,
  foreshadowId: string,
  conversationId: string,
): Promise<void> =>
  fetch(unlockUrl(storyId, foreshadowId), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ conversationId }),
  })
    .then((res) => readJson<{ ok: boolean }>(res))
    .then(() => undefined);

export const relockForeshadow = (
  storyId: string,
  foreshadowId: string,
  conversationId: string,
): Promise<void> =>
  fetch(unlockUrl(storyId, foreshadowId, conversationId), { method: "DELETE" })
    .then((res) => readJson<{ ok: boolean }>(res))
    .then(() => undefined);
