// クリップの再生・位置・読めなかった時の取り直し。リーダーと一覧で同じ振る舞いにする。
import { useRef, useState, type SyntheticEvent } from "react";

export const useVideoPlayback = (url: string) => {
  const video = useRef<HTMLVideoElement>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [percent, setPercent] = useState(0);
  const toggle = () => {
    const element = video.current;
    if (!element) return;
    if (playing) {
      element.pause();
      return;
    }
    // 再生できない中身は video の error でも届く。ここでは握りつぶしを避けて同じ札にする
    void element.play().catch((error: unknown) => {
      if (error instanceof DOMException && error.name === "NotSupportedError") setFailed(true);
    });
  };
  const retry = () => {
    setFailed(false);
    setPlaying(false);
    setPercent(0);
    setAttempt((value) => value + 1);
  };
  return {
    failed,
    playing,
    percent,
    toggle,
    retry,
    videoProps: {
      ref: video,
      // 同じ URL だと取り直さないので、やり直しの回数を足す
      src: attempt === 0 ? url : `${url}${url.includes("?") ? "&" : "?"}retry=${attempt}`,
      playsInline: true,
      onClick: toggle,
      onPlay: () => setPlaying(true),
      onPause: () => setPlaying(false),
      onTimeUpdate: (event: SyntheticEvent<HTMLVideoElement>) => {
        const { currentTime, duration } = event.currentTarget;
        if (duration > 0) setPercent(Math.round((currentTime / duration) * 100));
      },
      onError: () => setFailed(true),
    },
  };
};
