// 画像・動画の生成が置く行は返事ではない。最新の返事の数え方と吹き出しは、これを見て外す。
export const IMAGE_PLACEHOLDER = "（画像を生成した）";
export const VIDEO_PLACEHOLDER = "（動画を生成した）";
export const COMIC_LABEL_HEAD = "（4コマ ";

const PLACEHOLDERS = ["", IMAGE_PLACEHOLDER, VIDEO_PLACEHOLDER];

type Bubble = { text: string; imageUrl?: string };

export const isMediaRow = ({ text, imageUrl }: Bubble): boolean =>
  imageUrl !== undefined && (PLACEHOLDERS.includes(text) || text.startsWith(COMIC_LABEL_HEAD));

// 仮の本文だけの行は、吹き出しを出さない。4コマの札は何コマ目かを伝えるので残す。
export const isPlaceholderRow = ({ text, imageUrl }: Bubble): boolean =>
  imageUrl !== undefined && PLACEHOLDERS.includes(text);
