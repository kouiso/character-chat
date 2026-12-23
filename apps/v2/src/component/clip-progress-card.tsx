// つくっている間の札と、止めたあとの札（板 Clips・ClipCreate で同じ形）。
import "./clip-screen.css";

// 上流は途中の割合を返さないので、経った時間からの目安。終わるまで満たない所で止める
export const CLIP_EXPECTED_MS = 5 * 60 * 1000;

export const clipProgress = (elapsedMs: number): number =>
  Math.min(88, 8 + Math.round((Math.max(0, elapsedMs) / CLIP_EXPECTED_MS) * 92));

export const ClipProgressCard = ({
  title,
  percent,
  note,
  onStop,
}: {
  title: string;
  percent: number;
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
      <div style={{ width: `${percent}%` }} />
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
