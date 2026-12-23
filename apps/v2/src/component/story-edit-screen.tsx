// 板 StoryEdit の 20 状態。区画は story-edit-section、状態は story-edit-state。
import { useRef, useState } from "react";

import { Link, useBlocker, useNavigate, useRouter } from "@tanstack/react-router";

import { showToast } from "../lib/toast";

import { UnsavedConfirmSheet } from "./confirm-sheet";
import { ForeshadowEditor } from "./foreshadow-editor";
import { AlertIcon, ArrowIcon, EmptyState, ErrorCard, SubHeader } from "./make-screen";
import { StoryActionSheet } from "./story-action-sheet";
import { StoryDeleteSheet } from "./story-delete-sheet";
import { CastSection, ChapterSection, SaveBar, StoryFace, StoryFields } from "./story-edit-section";
import { useStoryChapters, useStoryForm } from "./story-edit-state";
import { MoreIcon, TrashIcon } from "./story-icon";

import "./story-screen.css";

import type { StoryDetail } from "../lib/stories";
import type { CharacterListItem } from "../server/characters";

const Frame = ({ action, children }: { action?: React.ReactNode; children: React.ReactNode }) => (
  <main className="v2-make">
    <SubHeader title="ストーリーの編集" back="/stories">
      {action}
    </SubHeader>
    <div className="v2-make-body">{children}</div>
  </main>
);

// 保存していない変更がある間だけ、移る前に確かめる。
const useUnsavedGuard = (dirty: boolean) => {
  const skipped = useRef(false);
  const unsaved = () => dirty && !skipped.current;
  const blocker = useBlocker({
    shouldBlockFn: unsaved,
    enableBeforeUnload: unsaved,
    withResolver: true,
  });
  const skip = () => {
    skipped.current = true;
  };
  return { blocker, skip };
};

export const StoryEditScreen = ({
  story: initial,
  character,
}: {
  story: StoryDetail;
  character: CharacterListItem | undefined;
}) => {
  const navigate = useNavigate();
  const id = initial.id;
  const [story, setStory] = useState(initial);
  const [sheet, setSheet] = useState<"menu" | "delete" | null>(null);
  const chapters = useStoryChapters(id, story, setStory);
  const form = useStoryForm(id, story, setStory);
  const { blocker, skip } = useUnsavedGuard(form.dirty);

  return (
    <Frame
      action={
        <button
          type="button"
          aria-label="ストーリーの操作（削除）"
          aria-haspopup="dialog"
          className="v2-make-icon-button v2-story-head-more"
          onClick={() => setSheet("menu")}
        >
          <MoreIcon />
        </button>
      }
    >
      <div className="v2-story-summary">
        <StoryFace story={story} character={character} />
        <span className="v2-make-row-text">
          <span className="v2-make-row-name">{story.title}</span>
          <span className="v2-make-row-note">
            {story.characterName ?? "削除された子"}・{story.chapters.length} 章
          </span>
        </span>
      </div>
      <div className="v2-make-gap-8" aria-hidden="true" />
      <ChapterSection story={story} chapters={chapters} saving={form.save === "busy"} />
      <div className="v2-make-gap-24" aria-hidden="true" />
      <h2 className="v2-story-heading">ストーリーのこと</h2>
      <div className="v2-story-fields">
        <StoryFields form={form} characterName={story.characterName} />
        <CastSection story={story} character={character} />
      </div>
      <div className="v2-make-gap-24" aria-hidden="true" />
      <div className="v2-story-editor v2-story-extra">
        <ForeshadowEditor key={id} storyId={id} />
      </div>
      <SaveBar
        story={story}
        save={form.save}
        disabled={form.tooLong}
        onSave={() => void form.submit()}
      />

      {sheet === "menu" && (
        <StoryActionSheet
          title={story.title}
          onClose={() => setSheet(null)}
          actions={[
            {
              label: "ストーリーを削除",
              icon: <TrashIcon />,
              danger: true,
              onSelect: () => setSheet("delete"),
            },
          ]}
        />
      )}
      {sheet === "delete" && (
        <StoryDeleteSheet
          storyId={id}
          chapterCount={story.chapters.length}
          onClose={() => setSheet(null)}
          onDone={() => {
            // 消した物の「保存せずに閉じますか」は聞かない
            skip();
            showToast({ text: "ストーリーを削除しました" });
            void navigate({ to: "/stories" });
          }}
        />
      )}
      {blocker.status === "blocked" && (
        <UnsavedConfirmSheet onKeep={blocker.reset} onDiscard={blocker.proceed} />
      )}
    </Frame>
  );
};

const Bar = ({ width, height = 12 }: { width: number | string; height?: number }) => (
  <span
    className={height >= 48 ? "v2-story-skel field" : "v2-story-skel"}
    style={{ width, height }}
  />
);

export const StoryEditLoading = () => (
  <Frame>
    <div role="status" aria-label="読み込んでいます">
      <div className="v2-story-summary">
        <span className="v2-make-skeleton-face" />
        <span className="v2-story-skel-lines">
          <Bar width={168} />
          <Bar width={88} />
        </span>
      </div>
      <div className="v2-story-skel-heading">
        <Bar width={32} height={16} />
      </div>
      <div className="v2-story-skel-card">
        {[128, 152, 72].map((width) => (
          <div key={width}>
            <Bar width={width} />
          </div>
        ))}
      </div>
      <div className="v2-story-skel-heading wide">
        <Bar width={120} height={16} />
      </div>
      <Bar width="100%" height={48} />
      <div className="v2-make-gap-16" />
      <Bar width="100%" height={136} />
    </div>
  </Frame>
);

export const StoryEditError = () => {
  const router = useRouter();
  return (
    <Frame>
      <div className="v2-make-gap-8" aria-hidden="true" />
      <ErrorCard
        message="ストーリーを読み込めませんでした。"
        retryLabel="もう一度 読み込む"
        onRetry={() => void router.invalidate({ forcePending: true })}
      />
    </Frame>
  );
};

export const StoryEditNotFound = () => (
  <Frame>
    <div className="v2-story-not-found">
      <EmptyState
        icon={<AlertIcon />}
        title="このストーリーが見つかりませんでした"
        text={
          <>
            削除したか、開けなくなった
            <br />
            ストーリーです。
          </>
        }
      >
        <div className="v2-make-gap-8" aria-hidden="true" />
        <Link to="/stories" className="v2-make-surface-button small v2-story-to-list">
          <span>一覧へ</span>
          <ArrowIcon size={18} />
        </Link>
      </EmptyState>
    </div>
  </Frame>
);
