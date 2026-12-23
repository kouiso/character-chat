// 板 ChapterEdit の「挿絵・4コマ・クリップ」。行は chapter-media-row。
import { useState } from "react";

import { Link } from "@tanstack/react-router";

import { ChapterMediaRow } from "./chapter-media-row";
import { imageSrc, Panels, videoSrc } from "./chapter-media-thumbnail";
import { MediaViewer } from "./chapter-media-viewer";
import { AlertIcon, ArrowIcon } from "./make-screen";

import type { MediaKind, useChapterMedia } from "./chapter-media-state";

const KINDS: MediaKind[] = ["illustration", "comic", "clip"];

const leadLines = (written: boolean, gone: boolean): string[] => {
  if (gone)
    return [
      "この子は削除されているので、新しくは描けません。",
      "いまある挿絵・4コマ・クリップは残ります。",
    ];
  return written
    ? ["保存した本文とナレーションから描きます。"]
    : ["本文を書いて保存すると、描けます。"];
};

const NoVisualCard = ({ characterId }: { characterId: string }) => (
  <div role="alert" className="v2-make-error v2-chapter-no-visual">
    <div className="v2-make-error-head">
      <div className="v2-make-error-line">
        <span className="v2-make-error-icon">
          <AlertIcon />
        </span>
        <span>挿絵と4コマを描けません。</span>
      </div>
      <div className="v2-make-error-note">
        この子の「絵の見た目」が空です。
        <br />
        キャラの編集で入れると、描けます。
      </div>
    </div>
    <Link
      to="/characters/$id"
      params={{ id: characterId }}
      className="v2-make-surface-button small v2-chapter-to-character"
    >
      <span>キャラの編集へ</span>
      <ArrowIcon size={18} />
    </Link>
  </div>
);

const viewerTitle = { illustration: "挿絵", comic: "4コマ", clip: "クリップ" };

const Viewing = ({
  kind,
  chapterId,
  media,
  onClose,
}: {
  kind: MediaKind;
  chapterId: string;
  media: ReturnType<typeof useChapterMedia>["media"];
  onClose: () => void;
}) => (
  <MediaViewer title={viewerTitle[kind]} onClose={onClose}>
    {kind === "illustration" && (
      <img src={imageSrc(chapterId, media.illustration ?? "", 0)} alt="章の挿絵" />
    )}
    {kind === "comic" && (
      <div className="v2-chapter-viewer-comic">
        <Panels chapterId={chapterId} media={media} attempt={0} />
      </div>
    )}
    {kind === "clip" && (
      <video src={videoSrc(chapterId, media.clip ?? "", 0)} controls autoPlay playsInline />
    )}
  </MediaViewer>
);

export const ChapterMediaSection = ({
  chapterId,
  characterId,
  state,
  written,
  gone,
}: {
  chapterId: string;
  characterId: string;
  state: ReturnType<typeof useChapterMedia>;
  // 保存した本文がある
  written: boolean;
  gone: boolean;
}) => {
  const [open, setOpen] = useState<MediaKind | null>(null);
  return (
    <>
      <h2 className="v2-story-heading">挿絵・4コマ・クリップ</h2>
      <div className="v2-chapter-lead">
        {leadLines(written, gone).map((line) => (
          <div key={line}>{line}</div>
        ))}
      </div>
      {state.noVisual && !gone && <NoVisualCard characterId={characterId} />}
      <ul className="v2-chapter-rows">
        {KINDS.map((kind) => (
          <ChapterMediaRow
            key={kind}
            kind={kind}
            chapterId={chapterId}
            state={state}
            drawable={written && !gone}
            gone={gone}
            onOpen={setOpen}
          />
        ))}
      </ul>
      {open && (
        <Viewing
          kind={open}
          chapterId={chapterId}
          media={state.media}
          onClose={() => setOpen(null)}
        />
      )}
    </>
  );
};
