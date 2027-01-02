// 編集画面の区画（板 StoryEdit の「章」「ストーリーのこと」「登場する子」と下の帯）。
import { Link, useNavigate } from "@tanstack/react-router";

import { shortCharacterName } from "../lib/character-name";
import { STORY_TITLE_MAX, STORY_WORLDVIEW_MAX } from "../lib/story-limits";

import { CharCount } from "./char-count";
import { AlertIcon, ChevronIcon, ErrorCard, Face, PlusIcon } from "./make-screen";
import { StoryChapterList } from "./story-chapter-list";
import { GoneFace } from "./gone-face";

import type { SaveState, useStoryChapters, useStoryForm } from "./story-edit-state";
import type { StoryDetail } from "../lib/stories";
import type { CharacterListItem } from "../server/characters";

export const StoryFace = ({
  story,
  character,
}: {
  story: StoryDetail;
  character: CharacterListItem | undefined;
}) =>
  story.characterName === null ? (
    <GoneFace className="v2-make-face" />
  ) : (
    <Face id={story.characterId} name={story.characterName} avatar={character?.avatar} />
  );

// 止まっている理由で板の見た目が違う。足している間は字だけ、保存の間は地も平らにする
const stoppedLook = (adding: boolean, saving: boolean) => {
  if (adding) return " v2-story-add-running";
  return saving ? " v2-story-add-held" : "";
};

export const ChapterSection = ({
  story,
  chapters,
  saving,
}: {
  story: StoryDetail;
  chapters: ReturnType<typeof useStoryChapters>;
  saving: boolean;
}) => {
  const adding = chapters.adding === "busy";
  const busy = saving || chapters.reordering || adding;
  const retryOrder = chapters.reorderFailed;
  return (
    <>
      <h2 className="v2-story-heading">章</h2>
      {story.chapters.length === 0 ? (
        <p className="v2-story-empty">
          まだ、章はありません。
          <br />
          最初の章を足して、書きはじめましょう。
        </p>
      ) : (
        <StoryChapterList
          storyId={story.id}
          storyTitle={story.title}
          chapters={story.chapters}
          disabled={busy}
          onReorder={(ids) => void chapters.reorder(ids)}
        />
      )}
      <div className="v2-make-gap-12" aria-hidden="true" />
      <button
        type="button"
        className={`v2-make-surface-button small${stoppedLook(adding, saving)}`}
        disabled={busy}
        onClick={() => void chapters.add()}
      >
        {adding || saving ? null : <PlusIcon />}
        <span>{adding ? "章を足しています" : "章を足す"}</span>
      </button>
      {chapters.adding === "failed" && (
        <div className="v2-story-failure">
          <ErrorCard
            message="章を足せませんでした。"
            retryLabel="もう一度 章を足す"
            onRetry={() => void chapters.add()}
          />
        </div>
      )}
      {retryOrder && (
        <div className="v2-story-failure">
          <ErrorCard
            message="章の順番を変えられませんでした。"
            note="前の順番のままです。"
            retryLabel="もう一度 並べ替える"
            onRetry={() => void chapters.reorder(retryOrder)}
          />
        </div>
      )}
    </>
  );
};

export const StoryFields = ({
  form,
  characterName,
}: {
  form: ReturnType<typeof useStoryForm>;
  characterName: string | null;
}) => (
  <>
    <div className="v2-make-field">
      <label htmlFor="story-edit-title" className="v2-make-label">
        タイトル
      </label>
      <input
        id="story-edit-title"
        className="v2-make-input"
        value={form.title}
        aria-invalid={form.titleMissing || form.titleTooLong}
        aria-describedby={form.titleMissing ? "story-edit-title-error" : undefined}
        onChange={(event) => form.changeTitle(event.target.value)}
      />
      {form.titleMissing && (
        <div id="story-edit-title-error" role="alert" className="v2-story-field-error">
          <AlertIcon />
          <span>タイトルを入れてください。</span>
        </div>
      )}
      <CharCount label="タイトル" count={form.title.trim().length} max={STORY_TITLE_MAX} />
    </div>
    <div className="v2-make-field">
      <label htmlFor="story-edit-synopsis" className="v2-make-label">
        あらすじ
      </label>
      <textarea
        id="story-edit-synopsis"
        className="v2-story-textarea"
        value={form.synopsis}
        placeholder={
          characterName === null
            ? undefined
            : `例: 日曜の夜だけ、${shortCharacterName(characterName)}の部屋で古い映画を観る。`
        }
        aria-invalid={form.synopsis.length > STORY_WORLDVIEW_MAX}
        onChange={(event) => form.setSynopsis(event.target.value)}
      />
      <CharCount
        label="あらすじ"
        count={form.synopsis.length}
        max={STORY_WORLDVIEW_MAX}
        multiline
      />
    </div>
  </>
);

export const CastSection = ({
  story,
  character,
}: {
  story: StoryDetail;
  character: CharacterListItem | undefined;
}) => {
  const navigate = useNavigate();
  const gone = story.characterName === null;
  return (
    <div>
      <div className="v2-make-label">登場する子</div>
      <div className="v2-story-cast">
        <StoryFace story={story} character={character} />
        <span className="v2-make-row-text">
          <span className="v2-make-row-name">{story.characterName ?? "削除された子"}</span>
          {!gone && character?.tags[0] && (
            <span className="v2-make-row-note">{character.tags[0]}</span>
          )}
        </span>
      </div>
      {gone ? (
        <p className="v2-make-note">
          この子は削除されています。
          <br />
          書いた章は、そのまま読めて直せます。
          <br />
          挿絵・4コマ・クリップは、新しくつくれません。
        </p>
      ) : (
        <>
          <p className="v2-make-note">登場する子は、あとから変えられません。</p>
          <div className="v2-make-gap-12" aria-hidden="true" />
          <button
            type="button"
            className="v2-make-surface-button small"
            onClick={() =>
              void navigate({
                to: "/chat/$id",
                params: { id: story.characterId },
                search: { newChat: crypto.randomUUID(), storyId: story.id },
              })
            }
          >
            <span>このストーリーで話す</span>
          </button>
        </>
      )}
    </div>
  );
};

const saveLabels: Record<SaveState, string> = {
  idle: "保存",
  busy: "保存しています",
  failed: "もう一度",
};

export const SaveBar = ({
  story,
  save,
  disabled,
  onSave,
}: {
  story: StoryDetail;
  save: SaveState;
  disabled: boolean;
  onSave: () => void;
}) => (
  <div className="v2-story-bar">
    {save === "failed" && (
      <ErrorCard message="ストーリーを保存できませんでした。" note="入れた内容は残っています。" />
    )}
    <div className="v2-story-bar-row">
      {story.chapters.length > 0 ? (
        // 板は保存の間だけ「読む」を止めた見た目にする
        <Link
          to="/stories/$id/read"
          params={{ id: story.id }}
          className="v2-story-read"
          disabled={save === "busy"}
        >
          <span>読む</span>
          <ChevronIcon />
        </Link>
      ) : (
        <span className="v2-story-bar-note">章を足すと読めます</span>
      )}
      <button
        type="button"
        className="v2-make-primary v2-story-save"
        disabled={disabled || save === "busy"}
        data-busy={save === "busy" || undefined}
        onClick={onSave}
      >
        <span>{saveLabels[save]}</span>
      </button>
    </div>
  </div>
);
