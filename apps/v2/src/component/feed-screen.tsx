// その子のつぶやき（板 Feed の 10 状態）。
import { useEffect, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";

import { usePostPage } from "../hook/use-post-page";
import { shortCharacterName } from "../lib/character-name";
import { postTimeLabel } from "../lib/post-label";
import {
  ChevronRightIcon,
  NewMark,
  PostBackButton,
  PostFailure,
  PostMore,
  PostRetryButton,
  PostSkeleton,
} from "./post-part";
import { AlertIcon, ArrowRightIcon, LampIcon } from "./screen-state";

import type { FeedItem } from "../lib/post";

const PhotoViewer = ({
  src,
  name,
  onClose,
}: {
  src: string;
  name: string;
  onClose: () => void;
}) => {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className="v2-post-viewer"
      aria-label={`${name}の写真`}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <button type="button" className="v2-post-retry" onClick={onClose}>
        閉じる
      </button>
      <img src={src} alt="" />
    </dialog>
  );
};

const Photo = ({ src, name }: { src: string; name: string }) => {
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [open, setOpen] = useState(false);
  if (failed) {
    return (
      <div className="v2-post-photo-failure" role="alert">
        <div className="v2-post-failure-line">
          <AlertIcon />
          <span>写真を読み込めませんでした。</span>
        </div>
        <PostRetryButton
          onRetry={() => {
            setFailed(false);
            setAttempt((count) => count + 1);
          }}
        />
      </div>
    );
  }
  return (
    <>
      <button
        type="button"
        className="v2-post-photo"
        aria-label={`${name}の写真を全画面で見る`}
        onClick={() => setOpen(true)}
      >
        <img key={attempt} src={src} alt="" onError={() => setFailed(true)} />
      </button>
      {open && <PhotoViewer src={src} name={name} onClose={() => setOpen(false)} />}
    </>
  );
};

const useSeen = (characterId: string, item: FeedItem) => {
  const [seen, setSeen] = useState(item.seen);
  const [failed, setFailed] = useState(false);
  const sending = useRef(false);
  const mark = async () => {
    if (seen || sending.current) return;
    sending.current = true;
    setFailed(false);
    try {
      const response = await fetch(
        `/api/characters/${encodeURIComponent(characterId)}/feed/${encodeURIComponent(item.id)}/seen`,
        { method: "POST" },
      );
      if (response.ok) setSeen(true);
      else setFailed(true);
    } catch {
      setFailed(true);
    } finally {
      sending.current = false;
    }
  };
  return { seen, failed, mark };
};

const PostCard = ({
  item,
  characterId,
  characterName,
}: {
  item: FeedItem;
  characterId: string;
  characterName: string;
}) => {
  const { seen, failed, mark } = useSeen(characterId, item);
  const when = postTimeLabel(item.createdAt);
  return (
    <article className={item.fresh ? "v2-post-card v2-post-card--fresh" : "v2-post-card"}>
      {item.fresh ? <NewMark time={when} /> : <div className="v2-post-time">{when}</div>}
      <div className="v2-post-body">{item.body}</div>
      {item.imageUrl && <Photo src={item.imageUrl} name={characterName} />}
      <div className="v2-post-actions">
        <button
          type="button"
          className="v2-post-seen"
          aria-pressed={seen}
          aria-label={`${when} のつぶやきに「見たよ」を残す`}
          onClick={() => void mark()}
        >
          <LampIcon />
          <span>見たよ</span>
        </button>
        <Link
          to="/chat/$id"
          params={{ id: characterId }}
          className={item.fresh ? "v2-fill-btn v2-post-talk-main" : "v2-post-talk"}
          aria-label={`${when} のつぶやきの話をする`}
        >
          <span>この話をする</span>
          {item.fresh ? <ArrowRightIcon /> : <ChevronRightIcon />}
        </Link>
      </div>
      {failed && (
        <div className="v2-post-inline-failure" role="alert">
          <AlertIcon />
          <span>「見たよ」を残せませんでした。</span>
          <PostRetryButton onRetry={() => void mark()} />
        </div>
      )}
    </article>
  );
};

export type FeedScreenProps = {
  characterId: string;
  characterName: string;
  // 名前の横の短い肩書き（先頭の札）
  role?: string;
  intro?: string;
};

export const FeedScreen = ({ characterId, characterName, role, intro }: FeedScreenProps) => {
  const { page, failed, retry, more, loadMore } = usePostPage<FeedItem>(
    `/api/characters/${encodeURIComponent(characterId)}/feed`,
  );
  const short = shortCharacterName(characterName);

  const body = () => {
    if (failed) {
      return (
        <div className="v2-post-list">
          <PostFailure text="つぶやきを読み込めませんでした。" onRetry={retry} />
        </div>
      );
    }
    if (!page) return <PostSkeleton />;
    return (
      <>
        <div className="v2-post-profile">
          <div className="v2-post-profile-head">
            <div className="v2-post-name">{characterName}</div>
            {role && <span className="v2-post-time">{role}</span>}
          </div>
          {intro && <div>{intro}</div>}
          <div className="v2-post-awake">
            <span className="v2-post-dot" aria-hidden="true" />
            <span>起きてる</span>
          </div>
        </div>
        <div className="v2-post-list">
          {page.items.length === 0 ? (
            <div className="v2-post-empty">
              <span className="v2-post-empty-icon" aria-hidden="true">
                <LampIcon />
              </span>
              <h2>まだ、つぶやきはありません</h2>
              <div>
                話しているうちに、{short}がぽつぽつ
                <br />
                書きはじめます。
              </div>
              <Link
                to="/chat/$id"
                params={{ id: characterId }}
                className="v2-fill-btn"
                aria-label={`${characterName}と話す`}
              >
                <span>{short}と話す</span>
                <ArrowRightIcon />
              </Link>
            </div>
          ) : (
            <>
              {page.items.map((item) => (
                <PostCard
                  key={item.id}
                  item={item}
                  characterId={characterId}
                  characterName={characterName}
                />
              ))}
              {page.nextCursor ? (
                <PostMore label="もっと前のつぶやき" state={more} onMore={() => void loadMore()} />
              ) : (
                <div className="v2-post-end">ここが、{short}の最初のつぶやきです。</div>
              )}
            </>
          )}
        </div>
      </>
    );
  };

  return (
    <main className="v2-post-page">
      <header className="v2-post-header">
        <PostBackButton characterId={characterId} />
        <h1>つぶやき</h1>
      </header>
      {body()}
    </main>
  );
};
