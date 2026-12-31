// 削除した子・全員削除されたグループの顔（WORDING 10'「面の色の丸＋人の図像」）。大きさと置き場は呼ぶ側の class が決める。
import "./gone-face.css";

export const GoneFace = ({ className }: { className: string }) => (
  <span className={`${className} v2-gone-face`} aria-hidden="true">
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="8.5" r="3.5" />
      <path d="M5 20a7 7 0 0 1 14 0" />
    </svg>
  </span>
);
