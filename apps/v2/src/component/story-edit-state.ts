// 編集画面の状態。章の操作と保存は互いに待たせるので、持ち主を 1 か所にする。
import { useRef, useState } from "react";

import { addChapter, reorderChapters, saveStory } from "../lib/stories";
import { STORY_TITLE_MAX, STORY_WORLDVIEW_MAX } from "../lib/story-limits";
import { showToast } from "../lib/toast";

import type { StoryDetail } from "../lib/stories";

export type SaveState = "idle" | "busy" | "failed";

export const useStoryChapters = (
  storyId: string,
  story: StoryDetail,
  setStory: React.Dispatch<React.SetStateAction<StoryDetail>>,
) => {
  const [adding, setAdding] = useState<"idle" | "busy" | "failed">("idle");
  const [reordering, setReordering] = useState(false);
  // 失敗した並びを持っておき、「もう一度」で同じ並びを送る
  const [reorderFailed, setReorderFailed] = useState<string[] | null>(null);
  // 同じ描画の間の二度押しは state では防げない
  const running = useRef(false);

  const add = async () => {
    if (running.current) return;
    running.current = true;
    setAdding("busy");
    try {
      const { id } = await addChapter(storyId);
      // 読み直しに失敗して「足せませんでした」と出すと、やり直しで二重に足される
      setStory((current) => ({
        ...current,
        chapters: [
          ...current.chapters,
          {
            id,
            ord: current.chapters.length,
            title: "",
            body: "",
            narration: "",
            imageKey: null,
            comicKeys: null,
            videoKey: null,
            videoTaskId: null,
            updatedAt: Date.now(),
          },
        ],
      }));
      setAdding("idle");
    } catch {
      setAdding("failed");
    }
    running.current = false;
  };

  const reorder = async (ids: string[]) => {
    if (running.current) return;
    running.current = true;
    const before = story.chapters;
    const byId = new Map(before.map((chapter) => [chapter.id, chapter]));
    setReorderFailed(null);
    setReordering(true);
    setStory((current) => ({ ...current, chapters: ids.flatMap((id) => byId.get(id) ?? []) }));
    try {
      await reorderChapters(storyId, ids);
    } catch {
      setStory((current) => ({ ...current, chapters: before }));
      setReorderFailed(ids);
    }
    setReordering(false);
    running.current = false;
  };

  return { adding, add, reordering, reorder, reorderFailed };
};

export const useStoryForm = (
  storyId: string,
  story: StoryDetail,
  setStory: React.Dispatch<React.SetStateAction<StoryDetail>>,
) => {
  const [title, setTitle] = useState(story.title);
  const [synopsis, setSynopsis] = useState(story.worldview);
  const [save, setSave] = useState<SaveState>("idle");
  const [titleMissing, setTitleMissing] = useState(false);
  const saving = useRef(false);

  const titleTooLong = title.trim().length > STORY_TITLE_MAX;
  const tooLong = titleTooLong || synopsis.length > STORY_WORLDVIEW_MAX;

  const submit = async () => {
    if (saving.current || tooLong) return;
    const sent = { title: title.trim(), worldview: synopsis };
    if (!sent.title) {
      setTitleMissing(true);
      return;
    }
    saving.current = true;
    setSave("busy");
    try {
      await saveStory(storyId, sent);
      setStory((current) => ({ ...current, ...sent }));
      // 送っている間に打ち足した分は消さない
      setTitle((current) => (current === title ? sent.title : current));
      setSave("idle");
      showToast({ text: "保存しました" });
    } catch {
      setSave("failed");
    }
    saving.current = false;
  };

  return {
    title,
    changeTitle: (value: string) => {
      setTitle(value);
      setTitleMissing(false);
    },
    synopsis,
    setSynopsis,
    dirty: title !== story.title || synopsis !== story.worldview,
    save,
    titleMissing,
    titleTooLong,
    tooLong,
    submit,
  };
};
