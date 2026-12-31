// 板 Stories の 13 状態。一覧・新規作成・削除と、読み込みの待ちと失敗。
import { useEffect, useRef, useState } from "react";

import { Link, useNavigate, useRouter } from "@tanstack/react-router";

import { dayLabel } from "../lib/day-label";
import { createStory } from "../lib/stories";
import { STORY_TITLE_MAX } from "../lib/story-limits";
import { showToast } from "../lib/toast";

import { CharCount } from "./char-count";
import {
  CheckIcon,
  EmptyState,
  ErrorCard,
  Face,
  PlusIcon,
  RetryIcon,
  Sheet,
  SkeletonRows,
  SubHeader,
} from "./make-screen";
import { useSlowFlag } from "./screen-state";
import { StoryActionSheet } from "./story-action-sheet";
import { StoryDeleteSheet } from "./story-delete-sheet";
import { GoneFace } from "./gone-face";
import { EditIcon, MoreIcon, TrashIcon } from "./story-icon";

import "./story-screen.css";

import type { StoryListRow } from "../server/api-stories";
import type { CharacterListItem } from "../server/characters";

const NewStorySheet = ({
  characters,
  onClose,
}: {
  characters: CharacterListItem[];
  onClose: () => void;
}) => {
  const navigate = useNavigate();
  const [title, setTitle] = useState("");
  const [characterId, setCharacterId] = useState(characters[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  // 同じ描画の間の二度押しは state では防げない
  const sending = useRef(false);
  const length = title.trim().length;
  const ready = Boolean(characterId && length > 0);

  const create = async () => {
    if (!ready || sending.current) return;
    sending.current = true;
    setBusy(true);
    setFailed(false);
    try {
      const { id } = await createStory({ characterId, title: title.trim() });
      void navigate({ to: "/stories/$id", params: { id } });
    } catch {
      setFailed(true);
      setBusy(false);
      sending.current = false;
    }
  };

  const submitLabel = () => {
    if (busy) return "つくっています";
    return failed ? "もう一度" : "つくる";
  };

  return (
    <Sheet title="新しいストーリー" closeLabel="新しいストーリーを閉じる" onClose={onClose}>
      <form
        className="v2-make-field"
        onSubmit={(event) => {
          event.preventDefault();
          void create();
        }}
      >
        <div className="v2-make-label">登場する子</div>
        <div
          role="radiogroup"
          aria-label="登場する子"
          className="v2-make-choice-card v2-make-choices-scroll"
        >
          {characters.map((character) => {
            const selected = character.id === characterId;
            return (
              <button
                key={character.id}
                type="button"
                role="radio"
                aria-checked={selected}
                className="v2-make-choice"
                onClick={() => setCharacterId(character.id)}
              >
                <Face id={character.id} name={character.name} avatar={character.avatar} />
                <span className="v2-make-choice-name">{character.name}</span>
                {selected && (
                  <span className="v2-make-choice-check">
                    <CheckIcon />
                  </span>
                )}
              </button>
            );
          })}
        </div>
        <div className="v2-make-gap-8" aria-hidden="true" />
        <label htmlFor="story-title" className="v2-make-label">
          タイトル
        </label>
        <input
          id="story-title"
          className="v2-make-input"
          placeholder="例: 日曜の夜の再放送"
          value={title}
          onChange={(event) => setTitle(event.target.value)}
        />
        <CharCount label="タイトル" count={length} max={STORY_TITLE_MAX} />
        {failed && (
          <ErrorCard message="ストーリーをつくれませんでした。" note="入れた内容は残っています。" />
        )}
        <div className="v2-make-gap-16" aria-hidden="true" />
        {!ready && <p className="v2-make-note">タイトルを入れると、つくれます。</p>}
        <button
          type="submit"
          className="v2-make-primary"
          disabled={!ready || busy || length > STORY_TITLE_MAX}
        >
          <span>{submitLabel()}</span>
        </button>
      </form>
    </Sheet>
  );
};

const CreateButton = ({ disabled, onClick }: { disabled?: boolean; onClick: () => void }) => (
  <button type="button" className="v2-make-primary" disabled={disabled} onClick={onClick}>
    <PlusIcon />
    <span>ストーリーをつくる</span>
  </button>
);

const StoryRow = ({
  story,
  avatar,
  onMenu,
}: {
  story: StoryListRow;
  avatar: string | null | undefined;
  onMenu: () => void;
}) => {
  const name = story.characterName ?? "削除された子";
  const face = (
    <>
      {story.characterName === null ? (
        <GoneFace className="v2-make-face" />
      ) : (
        <Face id={story.characterId} name={name} avatar={avatar} />
      )}
      <span className="v2-make-row-text">
        <span className="v2-make-row-name">{story.title}</span>
        <span className="v2-make-row-note">
          {name}・{story.chapterCount} 章
        </span>
      </span>
      <span className="v2-make-row-date">{dayLabel(story.updatedAt)}</span>
    </>
  );
  // 章が無いうちは読む物が無いので編集へ送る
  return (
    <li className="v2-make-row">
      {story.chapterCount > 0 ? (
        <Link
          to="/stories/$id/read"
          params={{ id: story.id }}
          aria-label={`「${story.title}」を読む`}
          className="v2-make-row-link"
        >
          {face}
        </Link>
      ) : (
        <Link
          to="/stories/$id"
          params={{ id: story.id }}
          aria-label={`「${story.title}」を編集（まだ章がありません）`}
          className="v2-make-row-link"
        >
          {face}
        </Link>
      )}
      <button
        type="button"
        aria-label={`「${story.title}」の操作（編集・削除）`}
        aria-haspopup="dialog"
        className="v2-make-icon-button v2-story-more"
        onClick={onMenu}
      >
        <MoreIcon />
      </button>
    </li>
  );
};

// 読み込み中に押した「つくる」は、一覧が出たらシートを開く
let openWhenLoaded = false;

const useCancelPendingCreateOnNavigate = () => {
  const router = useRouter();
  useEffect(
    () =>
      router.subscribe("onBeforeNavigate", () => {
        // 保留のまま別の画面へ移ると、次に一覧を開いた時に勝手に開く
        openWhenLoaded = false;
      }),
    [router],
  );
};

export const StoryListScreen = ({
  characters,
  stories,
}: {
  characters: CharacterListItem[];
  stories: StoryListRow[];
}) => {
  const router = useRouter();
  const navigate = useNavigate();
  const [sheetOpen, setSheetOpen] = useState(() => {
    const open = openWhenLoaded && characters.length > 0;
    openWhenLoaded = false;
    return open;
  });
  const [target, setTarget] = useState<{ story: StoryListRow; step: "menu" | "delete" } | null>(
    null,
  );
  const byId = new Map(characters.map((character) => [character.id, character]));
  const noCharacter = characters.length === 0;

  return (
    <main className="v2-make">
      <SubHeader title="ストーリー" back="/create" />
      <div className="v2-make-body">
        {stories.length === 0 ? (
          <div className="v2-story-none">
            <EmptyState
              title="まだ、ストーリーはありません"
              text={
                <>
                  登場する子をひとり選んで、
                  <br />
                  章ごとに書いていけます。
                </>
              }
            >
              <div className="v2-make-gap-8" aria-hidden="true" />
              <button
                type="button"
                className="v2-make-primary v2-make-wide"
                onClick={() => setSheetOpen(true)}
                disabled={noCharacter}
              >
                <PlusIcon />
                <span>ストーリーをつくる</span>
              </button>
            </EmptyState>
          </div>
        ) : (
          <>
            <div className="v2-make-gap-8" aria-hidden="true" />
            <CreateButton disabled={noCharacter} onClick={() => setSheetOpen(true)} />
            <div className="v2-make-gap-24" aria-hidden="true" />
            <ul className="v2-make-list v2-story-rows">
              {stories.map((story) => (
                <StoryRow
                  key={story.id}
                  story={story}
                  avatar={byId.get(story.characterId)?.avatar}
                  onMenu={() => setTarget({ story, step: "menu" })}
                />
              ))}
            </ul>
          </>
        )}
      </div>
      {sheetOpen && <NewStorySheet characters={characters} onClose={() => setSheetOpen(false)} />}
      {target?.step === "menu" && (
        <StoryActionSheet
          title={target.story.title}
          onClose={() => setTarget(null)}
          actions={[
            {
              label: "編集",
              icon: <EditIcon />,
              onSelect: () =>
                void navigate({ to: "/stories/$id", params: { id: target.story.id } }),
            },
            {
              label: "削除",
              icon: <TrashIcon />,
              danger: true,
              onSelect: () => setTarget({ story: target.story, step: "delete" }),
            },
          ]}
        />
      )}
      {target?.step === "delete" && (
        <StoryDeleteSheet
          storyId={target.story.id}
          chapterCount={target.story.chapterCount}
          onClose={() => setTarget(null)}
          onDone={() => {
            setTarget(null);
            showToast({ text: "ストーリーを削除しました" });
            void router.invalidate();
          }}
        />
      )}
    </main>
  );
};

export const StoryListLoading = () => {
  const router = useRouter();
  const slow = useSlowFlag();
  useCancelPendingCreateOnNavigate();
  return (
    <main className="v2-make">
      <SubHeader title="ストーリー" back="/create" />
      <div className="v2-make-body">
        <div className="v2-make-gap-8" aria-hidden="true" />
        <CreateButton
          onClick={() => {
            openWhenLoaded = true;
          }}
        />
        <div className="v2-make-gap-24" aria-hidden="true" />
        <div className="v2-story-rows">
          <SkeletonRows count={slow ? 2 : 4} />
        </div>
        {slow && (
          <>
            <div className="v2-make-gap-16" aria-hidden="true" />
            <div role="status" className="v2-make-error">
              <div>時間がかかっています。</div>
              <button
                type="button"
                className="v2-make-surface-button small"
                aria-label="もう一度 読み込む"
                onClick={() => void router.invalidate({ forcePending: true })}
              >
                <RetryIcon />
                <span>もう一度</span>
              </button>
            </div>
          </>
        )}
      </div>
    </main>
  );
};

export const StoryListError = () => {
  const router = useRouter();
  useCancelPendingCreateOnNavigate();
  // サーバで描く時の navigator は onLine を持たないので、false の時だけ圏外にする
  const offline = typeof navigator !== "undefined" && navigator.onLine === false;
  return (
    <main className="v2-make">
      <SubHeader title="ストーリー" back="/create" />
      <div className="v2-make-body">
        <div className="v2-make-gap-8" aria-hidden="true" />
        <ErrorCard
          message={offline ? "オフラインです。" : "ストーリーを読み込めませんでした。"}
          note={offline ? "つながったら、もう一度読み込めます。" : undefined}
          retryLabel="もう一度 読み込む"
          onRetry={() => void router.invalidate({ forcePending: true })}
        />
      </div>
    </main>
  );
};
