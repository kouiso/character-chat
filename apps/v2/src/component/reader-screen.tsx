// ストーリーのリーダー（板 Reader の 12 状態）。文と、その間に差し込む絵を章ごとに読む。
import { useRef, useState } from "react";

import { Link, useNavigate, useRouter } from "@tanstack/react-router";

import { layoutChapter } from "../lib/reader-layout";
import { ChevronRightIcon, Clip, Comic, Illustration } from "./reader-media";
import { RouteState } from "./route-state";
import { ArrowRightIcon, BackIcon, Skel } from "./screen-state";
import "./screen-state.css";
import "./reader-screen.css";

import type { ChapterRow, StoryDetailRow } from "../server/api-stories";

const ChevronLeftIcon = () => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M15 5l-7 7 7 7" />
  </svg>
);

const Header = ({ title, editId }: { title?: string; editId?: string }) => {
  const router = useRouter();
  return (
    <header className="v2-reader-header">
      <button
        type="button"
        aria-label="戻る"
        className="v2-reader-back"
        onClick={() => {
          // 直接開いた時は戻り先が無いので一覧へ
          if (router.history.canGoBack()) router.history.back();
          else void router.navigate({ to: "/stories" });
        }}
      >
        <BackIcon />
      </button>
      <div className="v2-reader-story">{title}</div>
      {editId && (
        <Link
          to="/stories/$id"
          params={{ id: editId }}
          aria-label="このストーリーを編集"
          className="v2-reader-edit"
        >
          編集
        </Link>
      )}
    </header>
  );
};

const TalkButton = ({ story }: { story: StoryDetailRow }) => {
  const navigate = useNavigate();
  const [leaving, setLeaving] = useState(false);
  return (
    <button
      type="button"
      className="v2-reader-primary"
      disabled={leaving}
      onClick={() => {
        setLeaving(true);
        void navigate({
          to: "/chat/$id",
          params: { id: story.characterId },
          search: { newChat: crypto.randomUUID(), storyId: story.id },
        });
      }}
    >
      <span className="v2-reader-primary-label">{story.characterName}と話す</span>
      <ArrowRightIcon />
    </button>
  );
};

const ChapterFlow = ({ storyId, chapter, number }: ChapterProps) => {
  const blocks = layoutChapter(chapter);
  const written = blocks.some((block) => block.kind === "text");
  return (
    <>
      {!written && (
        <div className="v2-reader-unwritten">
          <div className="v2-reader-sub">この章は、まだ本文がありません。</div>
          <Link to="/stories/$id" params={{ id: storyId }} className="v2-reader-more">
            <span>この章を書く</span>
            <ChevronRightIcon />
          </Link>
        </div>
      )}
      <div className="v2-reader-flow">
        {blocks.map((block, i) => (
          <div key={i} data-block={block.kind === "text" ? "text" : block.media}>
            {block.kind === "text" && (
              <p className={block.narration ? "v2-reader-sub" : undefined}>{block.text}</p>
            )}
            {block.kind === "media" && block.media === "illustration" && (
              <Illustration chapterId={chapter.id} number={number} />
            )}
            {block.kind === "media" && block.media === "comic" && (
              <Comic storyId={storyId} chapter={chapter} number={number} />
            )}
            {block.kind === "media" && block.media === "clip" && (
              <Clip chapter={chapter} number={number} />
            )}
          </div>
        ))}
      </div>
    </>
  );
};

type ChapterProps = { storyId: string; chapter: ChapterRow; number: number };

const NoChapters = ({ storyId }: { storyId: string }) => (
  <div className="v2-reader-empty">
    <RouteState
      state="empty"
      title="まだ、章はありません"
      description="編集で章を足すと、ここで読めます。"
      action={
        <Link to="/stories/$id" params={{ id: storyId }} className="v2-fill-btn">
          <span>編集へ</span>
          <ArrowRightIcon />
        </Link>
      }
    />
  </div>
);

// 下の帯。最後の章は「次の章」の代わりに話す。子が削除されていれば一覧へ送る。
const Footer = ({
  story,
  current,
  onOpen,
}: {
  story: StoryDetailRow;
  current: number;
  onOpen: (index: number) => void;
}) => {
  const last = current === story.chapters.length - 1;
  const deleted = story.characterName === null;
  return (
    <footer className="v2-reader-footer">
      {current > 0 && (
        <button type="button" className="v2-reader-prev" onClick={() => onOpen(current - 1)}>
          <ChevronLeftIcon />
          <span>前の章</span>
        </button>
      )}
      {!last && (
        <button type="button" className="v2-reader-primary" onClick={() => onOpen(current + 1)}>
          <span>次の章</span>
          <ArrowRightIcon />
        </button>
      )}
      {last && !deleted && <TalkButton story={story} />}
      {last && deleted && (
        <Link to="/stories" className="v2-reader-primary">
          <span>一覧へ</span>
          <ArrowRightIcon />
        </Link>
      )}
    </footer>
  );
};

export const ReaderScreen = ({ story }: { story: StoryDetailRow }) => {
  const [index, setIndex] = useState(0);
  const top = useRef<HTMLDivElement>(null);
  const total = story.chapters.length;
  if (total === 0) {
    return (
      <div className="v2-reader">
        <Header title={story.title} />
        <NoChapters storyId={story.id} />
      </div>
    );
  }
  const current = Math.min(index, total - 1);
  const chapter = story.chapters[current];
  const number = current + 1;
  const last = number === total;
  const open = (next: number) => {
    setIndex(next);
    top.current?.scrollIntoView?.();
  };
  return (
    <div className="v2-reader" ref={top}>
      <Header title={story.title} editId={story.id} />
      <div className="v2-reader-body">
        <div className="v2-reader-heading">
          <div className="v2-reader-position">
            <span>{last ? "さいごの章" : `第${number}章`}</span>
            <span>全{total}章</span>
          </div>
          <h1>{chapter.title || `第${number}章`}</h1>
        </div>
        {/* 章を替えたら、前の章の再生や失敗の印を持ち越さない */}
        <ChapterFlow key={chapter.id} storyId={story.id} chapter={chapter} number={number} />
        {last && (
          <div className="v2-reader-end">
            <span>おしまい</span>
            {story.characterName !== null && (
              <Link to="/stories" className="v2-reader-more">
                <span>一覧へ</span>
                <ChevronRightIcon />
              </Link>
            )}
          </div>
        )}
      </div>
      <Footer story={story} current={current} onOpen={open} />
    </div>
  );
};

const SkeletonLines = ({ widths }: { widths: number[] }) => (
  <div className="v2-reader-skel-lines">
    {widths.map((width) => (
      <Skel key={width} width={width} height={12} />
    ))}
  </div>
);

export const ReaderNotFound = () => (
  <div className="v2-reader">
    <Header />
    <div className="v2-reader-empty">
      <RouteState
        state="unavailable"
        title="このストーリーが見つかりませんでした"
        action={
          <Link to="/stories" className="v2-fill-btn">
            <span>一覧へ</span>
            <ArrowRightIcon />
          </Link>
        }
      />
    </div>
  </div>
);

// 読み込む前は題が分からないので、頭は戻るだけにする
export const ReaderLoading = () => (
  <div className="v2-reader">
    <Header />
    <div className="v2-reader-body">
      <div role="status" aria-label="読み込んでいます" className="v2-skel-anim">
        <div className="v2-reader-skel-heading">
          <Skel width={72} height={12} hi />
          <Skel width={168} height={16} hi />
        </div>
        <SkeletonLines widths={[336, 288, 312, 200]} />
        <div className="v2-reader-skel-image" aria-hidden="true" />
        <SkeletonLines widths={[320, 264]} />
      </div>
    </div>
  </div>
);

export const ReaderError = ({ onRetry }: { onRetry: () => void }) => (
  <div className="v2-reader">
    <Header />
    <div className="v2-reader-body v2-reader-failed">
      <RouteState
        state="error"
        title="ストーリーを読み込めませんでした。"
        onRetry={onRetry}
        retryLabel="もう一度 読み込む"
      />
    </div>
  </div>
);
