// その子の日記（板 Diary の 7 状態）。
import { Link } from "@tanstack/react-router";

import { usePostPage } from "../hook/use-post-page";
import { shortCharacterName } from "../lib/character-name";
import { clockLabel, diaryDayLabel } from "../lib/post-label";
import {
  HeartIcon,
  NewMark,
  PostBackButton,
  PostFailure,
  PostMore,
  PostSkeleton,
} from "./post-part";
import { ArrowRightIcon, LampIcon } from "./screen-state";

import type { DiaryItem } from "../lib/post";

const DiaryEntry = ({ item, characterId }: { item: DiaryItem; characterId: string }) => {
  const day = diaryDayLabel(item.day);
  return (
    <article className="v2-post-card v2-post-card--diary">
      {item.fresh && (
        <NewMark
          time={item.writtenAt === undefined ? undefined : `きょう ${clockLabel(item.writtenAt)}`}
        />
      )}
      <h2>{day}</h2>
      <div className="v2-post-body">{item.body}</div>
      {item.inner && (
        <div className="v2-post-inner">
          <div className="v2-post-inner-label">
            <HeartIcon />
            <span>心の声</span>
          </div>
          <div>{item.inner}</div>
        </div>
      )}
      {item.conversationId ? (
        <Link
          to="/chat/$id"
          params={{ id: characterId }}
          search={{ conversationId: item.conversationId }}
          className="v2-post-chip"
          aria-label={`${day}の会話へ`}
        >
          <span>この日の会話へ</span>
          <ArrowRightIcon />
        </Link>
      ) : (
        <>
          <div className="v2-post-note">
            この日の会話は、もう残っていません。
            <br />
            日記は、このまま読めます。
          </div>
          <Link to="/chat/$id" params={{ id: characterId }} className="v2-post-chip">
            <span>この日の話をする</span>
            <ArrowRightIcon />
          </Link>
        </>
      )}
    </article>
  );
};

export type DiaryScreenProps = {
  characterId: string;
  characterName: string;
  characterAvatar?: string | null;
};

export const DiaryScreen = ({ characterId, characterName, characterAvatar }: DiaryScreenProps) => {
  const { page, failed, retry, more, loadMore } = usePostPage<DiaryItem>(
    `/api/characters/${encodeURIComponent(characterId)}/diary`,
  );
  const short = shortCharacterName(characterName);

  const body = () => {
    if (failed) return <PostFailure text="日記を読み込めませんでした。" onRetry={retry} />;
    if (!page) return <PostSkeleton />;
    if (page.items.length === 0) {
      return (
        <div className="v2-post-empty">
          <span className="v2-post-empty-icon" aria-hidden="true">
            <LampIcon />
          </span>
          <h2>まだ、日記はありません</h2>
          <div>話した日の夜に、{short}が書きます。</div>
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
      );
    }
    return (
      <>
        {page.items.map((item) => (
          <DiaryEntry key={item.day} item={item} characterId={characterId} />
        ))}
        {page.nextCursor && (
          <PostMore label="もっと前の日記" state={more} onMore={() => void loadMore()} />
        )}
      </>
    );
  };

  return (
    <main className="v2-post-page">
      {characterAvatar ? (
        <div className="v2-post-hero">
          <img src={characterAvatar} alt={characterName} />
          <div className="v2-post-hero-edge" aria-hidden="true" />
          <div className="v2-post-plate">
            <PostBackButton characterId={characterId} />
            <h1>{short}の日記</h1>
          </div>
        </div>
      ) : (
        <header className="v2-post-header">
          <PostBackButton characterId={characterId} />
          <h1>{short}の日記</h1>
        </header>
      )}
      <div className="v2-post-list">{body()}</div>
    </main>
  );
};
