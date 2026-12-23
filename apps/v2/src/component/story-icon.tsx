// ストーリーの画面だけで使う線画（板 Stories・StoryEdit の SVG）。
const Line = ({ size = 18, children }: { size?: number; children: React.ReactNode }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.75"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    {children}
  </svg>
);

export const MoreIcon = () => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <circle cx="5" cy="12" r="2" />
    <circle cx="12" cy="12" r="2" />
    <circle cx="19" cy="12" r="2" />
  </svg>
);

export const TrashIcon = () => (
  <Line>
    <path d="M5 7h14" />
    <path d="M9 7V5h6v2" />
    <path d="M7 7l1 12a1 1 0 0 0 1 1h6a1 1 0 0 0 1-1l1-12" />
  </Line>
);

export const EditIcon = () => (
  <Line>
    <path d="M4 20l1-4L16 5l3 3L8 19l-4 1z" />
    <path d="M14 7l3 3" />
  </Line>
);

export const GripIcon = () => (
  <Line>
    <path d="M5 9h14" />
    <path d="M5 15h14" />
  </Line>
);

// 削除された子の顔の代わり（WORDING 10'「面の色の丸＋人の図像」）
export const GoneFace = () => (
  <span className="v2-make-face v2-story-gone" aria-hidden="true">
    <Line size={20}>
      <circle cx="12" cy="8.5" r="3.5" />
      <path d="M5.5 19.5c.8-3.2 3.4-5 6.5-5s5.7 1.8 6.5 5" />
    </Line>
  </span>
);
