// 章の挿絵・4コマ・クリップの小さい絵と、配信の URL。
import { AlertIcon } from "./make-screen";

import type { ChapterMediaKeys, MediaKind } from "./chapter-media-state";

const src = (path: string, key: string, attempt: number) =>
  `${path}${path.includes("?") ? "&" : "?"}v=${encodeURIComponent(key)}${attempt ? `&r=${attempt}` : ""}`;

export const imageSrc = (chapterId: string, key: string, attempt: number, panel?: number) => {
  const base = `/api/chapter-media/${encodeURIComponent(chapterId)}`;
  return src(panel === undefined ? base : `${base}?panel=${panel}`, key, attempt);
};

export const videoSrc = (chapterId: string, key: string, attempt: number) =>
  src(`/api/chapter-video/${encodeURIComponent(chapterId)}`, key, attempt);

export const Glyph = ({ kind }: { kind: MediaKind }) => (
  <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" className="v2-chapter-glyph">
    {kind === "clip" ? (
      <path d="M8 5.5l11 6.5-11 6.5z" />
    ) : (
      <>
        <rect x="4" y="5" width="16" height="14" rx="2" />
        <circle cx="9" cy="10" r="1.5" />
        <path d="M5 17l5-4 3 2 3-3 4 4" />
      </>
    )}
  </svg>
);

type Source = { chapterId: string; media: ChapterMediaKeys; attempt: number };

export const Panels = ({
  chapterId,
  media,
  attempt,
  onError,
}: Source & { onError?: () => void }) => (
  <>
    {media.comic.map((key, i) => (
      <span key={i} className="v2-chapter-panel">
        {key ? (
          <img src={imageSrc(chapterId, key, attempt, i)} alt={`コマ${i + 1}`} onError={onError} />
        ) : (
          <span className="v2-chapter-panel-missing" role="img" aria-label={`コマ${i + 1}は無し`}>
            <AlertIcon />
          </span>
        )}
      </span>
    ))}
  </>
);

// クリップの小さい絵は動画そのもの。読み込めない事もここで分かる
export const Thumbnail = ({
  kind,
  poster,
  onError,
  ...source
}: Source & { kind: MediaKind; poster: string | undefined; onError: () => void }) => {
  const { chapterId, media, attempt } = source;
  if (kind === "comic") return <Panels {...source} onError={onError} />;
  const key = media[kind] ?? "";
  if (kind === "illustration")
    return <img src={imageSrc(chapterId, key, attempt)} alt="" onError={onError} />;
  return (
    <>
      <video
        src={videoSrc(chapterId, key, attempt)}
        poster={poster}
        preload="metadata"
        muted
        playsInline
        onError={onError}
      />
      <span className="v2-chapter-play">
        <Glyph kind="clip" />
      </span>
    </>
  );
};
