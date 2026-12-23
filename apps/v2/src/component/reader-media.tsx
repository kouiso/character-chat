// リーダーの本文に差し込む絵とクリップ。読み込めなかった分は、その場で取り直せる。
import { useRef, useState } from "react";

import { ClientOnly, Link } from "@tanstack/react-router";

import { parseComicKeys } from "../lib/stories";
import { RouteState } from "./route-state";

import type { ChapterRow } from "../server/api-stories";

const chapterUrl = (kind: "media" | "video", chapterId: string) =>
  `/api/chapter-${kind}/${encodeURIComponent(chapterId)}`;

// 同じ URL だと取り直さないので、やり直しの回数を足す
const withAttempt = (url: string, attempt: number) =>
  attempt === 0 ? url : `${url}${url.includes("?") ? "&" : "?"}retry=${attempt}`;

const useRetry = () => {
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  return {
    failed,
    attempt,
    fail: () => setFailed(true),
    retry: () => {
      setFailed(false);
      setAttempt((value) => value + 1);
    },
  };
};

export const Illustration = ({ chapterId, number }: { chapterId: string; number: number }) => {
  const { failed, attempt, fail, retry } = useRetry();
  if (failed) {
    return (
      <RouteState
        state="error"
        title="挿絵を読み込めませんでした。"
        onRetry={retry}
        retryLabel="もう一度 挿絵を読み込む"
      />
    );
  }
  return (
    <div className="v2-reader-illustration">
      {/* サーバー描画の img は画面が動き出す前に失敗すると onError が来ない */}
      <ClientOnly>
        <img
          src={withAttempt(chapterUrl("media", chapterId), attempt)}
          alt={`第${number}章の挿絵`}
          onError={fail}
        />
      </ClientOnly>
    </div>
  );
};

const ImageIcon = () => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.75"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <rect x="3.5" y="5" width="17" height="14" rx="2.5" />
    <circle cx="9" cy="10" r="1.5" />
    <path d="M4.5 17l4.5-4.5 3.5 3.5 2.5-2.5 4.5 4.5" />
  </svg>
);

export const ChevronRightIcon = () => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M9 5l7 7-7 7" />
  </svg>
);

export const Comic = ({
  storyId,
  chapter,
  number,
}: {
  storyId: string;
  chapter: ChapterRow;
  number: number;
}) => {
  const { failed, attempt, fail, retry } = useRetry();
  const panels = parseComicKeys(chapter.comicKeys);
  const missing = panels.flatMap((key, i) => (key ? [] : [i + 1]));
  if (failed) {
    return (
      <RouteState
        state="error"
        title="4コマを読み込めませんでした。"
        onRetry={retry}
        retryLabel="もう一度 4コマを読み込む"
      />
    );
  }
  return (
    <div className="v2-reader-comic-block">
      <div className="v2-reader-comic">
        {panels.map((key, i) =>
          key ? (
            <span key={i} className="v2-reader-panel">
              <ClientOnly>
                <img
                  src={withAttempt(`${chapterUrl("media", chapter.id)}?panel=${i}`, attempt)}
                  alt={`第${number}章 コマ${i + 1}`}
                  onError={fail}
                />
              </ClientOnly>
            </span>
          ) : (
            <span key={i} className="v2-reader-panel v2-reader-panel--missing" aria-hidden="true">
              <ImageIcon />
            </span>
          ),
        )}
      </div>
      {missing.length > 0 && (
        <>
          <div className="v2-reader-note">{missing.join("、")} コマめは、まだ描けていません。</div>
          <Link to="/stories/$id" params={{ id: storyId }} className="v2-reader-more">
            <span>編集で描き直す</span>
            <ChevronRightIcon />
          </Link>
        </>
      )}
    </div>
  );
};

const PlayIcon = ({ playing }: { playing: boolean }) => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d={playing ? "M9 6v12M15 6v12" : "M8 5.5l11 6.5-11 6.5z"} />
  </svg>
);

export const Clip = ({ chapter, number }: { chapter: ChapterRow; number: number }) => {
  const { failed, attempt, fail, retry } = useRetry();
  const video = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  const [percent, setPercent] = useState(0);
  if (failed) {
    return (
      <RouteState
        state="error"
        title="クリップを再生できませんでした。"
        onRetry={() => {
          setPlaying(false);
          setPercent(0);
          retry();
        }}
        retryLabel="もう一度 クリップを再生する"
      />
    );
  }
  const toggle = () => {
    const element = video.current;
    if (!element) return;
    if (playing) {
      element.pause();
      return;
    }
    // 再生できない中身は video の error でも届く。ここでは握りつぶしを避けて同じ札にする
    void element.play().catch((error: unknown) => {
      if (error instanceof DOMException && error.name === "NotSupportedError") fail();
    });
  };
  const seek = (event: React.MouseEvent<HTMLDivElement>) => {
    const element = video.current;
    const box = event.currentTarget.getBoundingClientRect();
    if (!element || !Number.isFinite(element.duration) || box.width === 0) return;
    element.currentTime = ((event.clientX - box.left) / box.width) * element.duration;
  };
  return (
    <div className="v2-reader-clip" role="group" aria-label={`第${number}章のクリップ`}>
      <ClientOnly>
        <video
          ref={video}
          src={withAttempt(chapterUrl("video", chapter.id), attempt)}
          poster={chapter.imageKey ? chapterUrl("media", chapter.id) : undefined}
          preload="metadata"
          playsInline
          onClick={toggle}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onTimeUpdate={(event) => {
            const { currentTime, duration } = event.currentTarget;
            if (duration > 0) setPercent(Math.round((currentTime / duration) * 100));
          }}
          onError={fail}
        />
      </ClientOnly>
      <div className="v2-reader-clip-bar">
        <button
          type="button"
          aria-label={playing ? "クリップを一時停止" : "クリップを再生"}
          onClick={toggle}
        >
          <PlayIcon playing={playing} />
        </button>
        <div className="v2-reader-clip-seek" onClick={seek}>
          <div
            className="v2-reader-clip-track"
            role="progressbar"
            aria-label="再生の位置"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
          >
            <div style={{ width: `${percent}%` }} />
          </div>
        </div>
      </div>
    </div>
  );
};
