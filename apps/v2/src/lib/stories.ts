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

// 画面が状態を出し分けるので、失敗は status を持たせて投げる（サーバーの文は出さない）
export class ApiError extends Error {
  readonly status: number;
  constructor(status: number) {
    super(`api ${status}`);
    this.status = status;
  }
}

const readJson = async <T>(res: Response): Promise<T> => {
  if (!res.ok) throw new ApiError(res.status);
  return (await res.json()) as T;
};

// 本文を使わない呼び出しも、失敗は投げて画面の失敗の状態へ回す
const ensureOk = (res: Response): void => {
  if (!res.ok) throw new ApiError(res.status);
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

const chapterUrl = (storyId: string, chapterId: string): string =>
  `/api/stories/${encodeURIComponent(storyId)}/chapters/${encodeURIComponent(chapterId)}`;

// 404 は別の所で消し終わっている（deleteStory と同じ扱い）
export const deleteChapter = (storyId: string, chapterId: string): Promise<void> =>
  fetch(chapterUrl(storyId, chapterId), { method: "DELETE" }).then((res) => {
    if (res.status !== 404) ensureOk(res);
  });

export const reorderChapters = (storyId: string, ids: string[]): Promise<void> =>
  fetch(`/api/stories/${encodeURIComponent(storyId)}/chapters/reorder`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ids }),
  }).then(ensureOk);

export type DrawKind = "illustration" | "comic";

// job は「止める」で、この 1 回の生成だけを指すための番号
export const generateIllustration = (
  storyId: string,
  chapterId: string,
  job: string,
): Promise<{ imageKey: string }> =>
  fetch(`${chapterUrl(storyId, chapterId)}/illustration?job=${job}`, { method: "POST" }).then(
    (res) => readJson<{ imageKey: string }>(res),
  );

export const generateComic = (
  storyId: string,
  chapterId: string,
  job: string,
): Promise<{ panels: (string | null)[] }> =>
  fetch(`${chapterUrl(storyId, chapterId)}/comic?job=${job}`, { method: "POST" }).then((res) =>
    readJson<{ panels: (string | null)[] }>(res),
  );

export const stopDrawing = (
  storyId: string,
  chapterId: string,
  kind: DrawKind,
  job: string,
): Promise<void> =>
  fetch(`${chapterUrl(storyId, chapterId)}/${kind}?job=${job}`, { method: "DELETE" }).then(
    ensureOk,
  );

export const startVideo = (storyId: string, chapterId: string): Promise<{ status: string }> =>
  fetch(`${chapterUrl(storyId, chapterId)}/video`, { method: "POST" }).then((res) =>
    readJson<{ status: string }>(res),
  );

export const stopVideo = (storyId: string, chapterId: string): Promise<void> =>
  fetch(`${chapterUrl(storyId, chapterId)}/video`, { method: "DELETE" }).then(ensureOk);

export const pollVideo = (storyId: string, chapterId: string): Promise<{ status: string }> =>
  fetch(`${chapterUrl(storyId, chapterId)}/video`).then((res) => readJson<{ status: string }>(res));
