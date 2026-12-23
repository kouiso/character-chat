// 章の行（板 StoryEdit）。左の印をつまんで並べ替える。キーボードは上下の矢印。
import { useRef, useState } from "react";

import type { ComponentRef } from "react";

import { Link } from "@tanstack/react-router";

import { ChevronIcon } from "./make-screen";
import { GripIcon } from "./story-icon";

import type { StoryChapter } from "../lib/stories";

const moved = (ids: string[], from: number, to: number) => {
  const next = [...ids];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
};

export const chapterName = (chapter: StoryChapter) => chapter.title || "無題";

export const StoryChapterList = ({
  storyId,
  storyTitle,
  chapters,
  disabled,
  onReorder,
}: {
  storyId: string;
  storyTitle: string;
  chapters: StoryChapter[];
  disabled: boolean;
  onReorder: (ids: string[]) => void;
}) => {
  const list = useRef<ComponentRef<"ol">>(null);
  const [preview, setPreview] = useState<string[] | null>(null);
  const ids = chapters.map((chapter) => chapter.id);
  const byId = new Map(chapters.map((chapter) => [chapter.id, chapter]));
  const shown = (preview ?? ids).flatMap((id) => byId.get(id) ?? []);

  // 並びが変わるとつまんだ行の要素も動くので、追うのは window で受ける
  const grab = (id: string) => {
    let order = ids;
    const move = (event: PointerEvent) => {
      const rows = [...(list.current?.children ?? [])];
      const below = rows.findIndex((row) => event.clientY < row.getBoundingClientRect().bottom);
      order = moved(order, order.indexOf(id), below === -1 ? rows.length - 1 : below);
      setPreview(order);
    };
    const end = (event: PointerEvent) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      setPreview(null);
      if (event.type === "pointerup" && order.some((value, i) => value !== ids[i])) {
        onReorder(order);
      }
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  };

  const step = (from: number, to: number) => {
    if (to >= 0 && to < ids.length) onReorder(moved(ids, from, to));
  };

  return (
    <ol ref={list} className="v2-story-chapters">
      {shown.map((chapter, index) => (
        <li key={chapter.id}>
          <button
            type="button"
            className="v2-story-grip"
            aria-label={`「${chapterName(chapter)}」をつまんで並べ替える`}
            aria-disabled={disabled}
            onPointerDown={() => {
              if (!disabled) grab(chapter.id);
            }}
            onKeyDown={(event) => {
              if (disabled) return;
              const delta = { ArrowUp: -1, ArrowDown: 1 }[event.key];
              if (delta === undefined) return;
              event.preventDefault();
              step(index, index + delta);
            }}
          >
            <GripIcon />
          </button>
          <Link
            to="/stories/$id/chapters/$cid"
            params={{ id: storyId, cid: chapter.id }}
            state={{ chapterHead: { number: index + 1, storyTitle } }}
            aria-label={`第${index + 1}章「${chapterName(chapter)}」を編集`}
            className="v2-story-chapter"
          >
            <span className="v2-story-chapter-number">{index + 1}</span>
            <span className="v2-story-chapter-title">{chapterName(chapter)}</span>
            <ChevronIcon />
          </Link>
        </li>
      ))}
    </ol>
  );
};
