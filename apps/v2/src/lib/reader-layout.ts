import { parseComicKeys } from "./stories";

export type ReaderMedia = "illustration" | "comic" | "clip";

export type ReaderBlock =
  | { kind: "text"; text: string; narration: boolean }
  | { kind: "media"; media: ReaderMedia };

type ChapterContent = {
  narration: string;
  body: string;
  imageKey: string | null;
  comicKeys: string | null;
  videoKey: string | null;
};

const paragraphs = (source: string, narration: boolean): ReaderBlock[] =>
  source
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((text) => ({ kind: "text", text, narration }));

// 章には差し込み位置の列が無いので段落数で割る。残りの段落の前半（切り上げ）の後に
// 次の絵を置くと、文と絵が交互になり、板 Reader の 2 つの章と同じ位置になる。
export const layoutChapter = (chapter: ChapterContent): ReaderBlock[] => {
  const texts = [...paragraphs(chapter.narration, true), ...paragraphs(chapter.body, false)];
  const media: ReaderMedia[] = [];
  if (chapter.imageKey) media.push("illustration");
  if (parseComicKeys(chapter.comicKeys).length > 0) media.push("comic");
  if (chapter.videoKey) media.push("clip");

  const blocks: ReaderBlock[] = [];
  let used = 0;
  for (const item of media) {
    const next = used + Math.ceil((texts.length - used) / 2);
    blocks.push(...texts.slice(used, next), { kind: "media", media: item });
    used = next;
  }
  return [...blocks, ...texts.slice(used)];
};
