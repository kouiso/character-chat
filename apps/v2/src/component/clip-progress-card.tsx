// つくっている間の札と、止めたあとの札（板 Clips・ClipCreate で同じ形）。
import { useEffect, useState } from "react";

import "./clip-screen.css";

// 上流は途中の割合を返さないので、経った時間からの目安。終わるまで満たない所で止める
export const CLIP_EXPECTED_MS = 5 * 60 * 1000;

const clipProgress = (elapsedMs: number): number =>
  Math.min(88, 8 + Math.round((Math.max(0, elapsedMs) / CLIP_EXPECTED_MS) * 92));

// 経った時間。今の時刻はサーバー描画と画面で食い違うので、画面に出てから数え始める
export const useElapsed = (since: number): number => {
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    const tick = () => setElapsed(Date.now() - since);
    tick();
    const timer = window.setInterval(tick, 5000);
    return () => window.clearInterval(timer);
  }, [since]);
  return elapsed;
};

export const ClipProgressCard = ({
  title,
  elapsedMs,
  note,
  onStop,
}: {
  title: string;
  elapsedMs: number;
  note?: string;
  onStop: () => void;
}) => (
  <div className="v2-clip-progress-card" role="status">
    <div className="v2-clip-progress-head">
      <span>{title}</span>
      <button type="button" aria-label="クリップをつくるのを止める" onClick={onStop}>
        止める
      </button>
    </div>
    <div className="v2-clip-progress" aria-hidden="true">
      <div style={{ width: `${clipProgress(elapsedMs)}%` }} />
    </div>
    {note && <div className="v2-clip-progress-note">{note}</div>}
  </div>
);

export const ClipStoppedCard = ({ onAgain }: { onAgain: () => void }) => (
  <div className="v2-clip-stopped" role="status">
    <span>つくるのを止めました</span>
    <button type="button" onClick={onAgain}>
      もう一度つくる
    </button>
  </div>
);
