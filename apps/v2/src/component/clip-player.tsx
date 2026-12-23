// クリップの再生面（板 Clips・ClipCreate「できあがり」）。位置は見るだけで動かさない。
import { useState } from "react";

import { ClientOnly } from "@tanstack/react-router";

import { useVideoPlayback } from "../hook/use-video-playback";
import { ErrorCard } from "./make-screen";
import { PlayIcon } from "./reader-media";

import "./clip-screen.css";

const Controls = ({
  label,
  playing,
  percent,
  onToggle,
}: {
  label: string;
  playing: boolean;
  percent: number;
  onToggle: () => void;
}) => (
  <div className="v2-clip-controls">
    <button
      type="button"
      aria-label={playing ? `${label}を一時停止` : `${label}を再生`}
      onClick={onToggle}
    >
      <PlayIcon playing={playing} />
    </button>
    <div
      className="v2-clip-track"
      role="progressbar"
      aria-label="再生の位置"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
    >
      <div style={{ width: `${percent}%` }} />
    </div>
  </div>
);

// 一覧で音が重ならんよう、鳴らすのは 1 本だけにする
const pauseOthers = (current: HTMLVideoElement) => {
  for (const other of document.querySelectorAll<HTMLVideoElement>(".v2-clip-player video")) {
    if (other !== current) other.pause();
  }
};

export const ClipPlayer = ({
  url,
  poster,
  label,
  deleted = false,
  autoPlay = false,
  onFirstPlay,
}: {
  url: string;
  poster?: string;
  label: string;
  // 居ない子は止め絵を使わず、面に再生の印だけを置く
  deleted?: boolean;
  autoPlay?: boolean;
  onFirstPlay?: () => void;
}) => {
  const { failed, playing, percent, toggle, retry, videoProps } = useVideoPlayback(url);
  const [started, setStarted] = useState(autoPlay);
  if (failed) {
    return (
      <ErrorCard
        message="クリップを再生できませんでした。"
        note="クリップは残っています。"
        onRetry={() => {
          setStarted(false);
          retry();
        }}
      />
    );
  }
  return (
    <div className="v2-clip-player">
      <div className={deleted ? "v2-clip-stage deleted" : "v2-clip-stage"}>
        <ClientOnly>
          <video
            {...videoProps}
            className={deleted && !started ? "hidden" : undefined}
            poster={poster}
            preload={deleted ? "none" : "metadata"}
            autoPlay={autoPlay}
            aria-label={label}
            onPlay={(event) => {
              videoProps.onPlay();
              pauseOthers(event.currentTarget);
              setStarted(true);
              onFirstPlay?.();
            }}
          />
        </ClientOnly>
        {!started && (
          <button
            type="button"
            className="v2-clip-play"
            aria-label={`${label}を再生`}
            onClick={toggle}
          >
            <PlayIcon playing={false} />
          </button>
        )}
      </div>
      {started && <Controls label={label} playing={playing} percent={percent} onToggle={toggle} />}
    </div>
  );
};
