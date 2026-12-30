// 板 ChapterEdit の 32 状態。挿絵・4コマ・クリップは chapter-media-*。
import { useRef, useState } from "react";

import { Link, useNavigate, useRouter, useRouterState, useParams } from "@tanstack/react-router";

import { deleteChapter, saveChapter } from "../lib/stories";
import { CHAPTER_BODY_MAX, CHAPTER_NARRATION_MAX, CHAPTER_TITLE_MAX } from "../lib/story-limits";
import { showToast } from "../lib/toast";

import { ChapterMediaSection } from "./chapter-media-section";
import { useChapterMedia } from "./chapter-media-state";
import { CharCount } from "./char-count";
import { UnsavedConfirmSheet } from "./confirm-sheet";
import { DeleteConfirmSheet } from "./delete-confirm-sheet";
import { AlertIcon, ArrowIcon, BackIcon, EmptyState, ErrorCard } from "./make-screen";
import { StoryActionSheet } from "./story-action-sheet";
import { MoreIcon, TrashIcon } from "./story-icon";
import { useUnsavedGuard } from "./use-unsaved-guard";

import "./story-screen.css";
import "./chapter-screen.css";

import type { ChapterHead } from "../lib/chapter-head";
import type { StoryChapter, StoryDetail } from "../lib/stories";

const Frame = ({
  storyId,
  head,
  action,
  children,
}: {
  storyId: string;
  head: ChapterHead | undefined;
  action?: React.ReactNode;
  children: React.ReactNode;
}) => (
  <main className="v2-make v2-chapter">
    <header className="v2-make-head">
      <Link
        to="/stories/$id"
        params={{ id: storyId }}
        aria-label="戻る"
        className="v2-make-icon-button"
      >
        <BackIcon />
      </Link>
      <h1>{head ? `第${head.number}章` : "章の編集"}</h1>
      <span className="v2-chapter-head-story">{head?.storyTitle}</span>
      {action}
    </header>
    <div className="v2-make-body">{children}</div>
  </main>
);

type Fields = { title: string; body: string; narration: string };
type SaveState = "idle" | "busy" | "failed";

const useChapterForm = (storyId: string, chapter: StoryChapter) => {
  const initial = { title: chapter.title, body: chapter.body, narration: chapter.narration };
  const [fields, setFields] = useState<Fields>(initial);
  const [saved, setSaved] = useState<Fields>(initial);
  const [save, setSave] = useState<SaveState>("idle");
  const saving = useRef(false);
  const tooLong =
    fields.title.length > CHAPTER_TITLE_MAX ||
    fields.body.length > CHAPTER_BODY_MAX ||
    fields.narration.length > CHAPTER_NARRATION_MAX;

  const submit = async () => {
    if (saving.current || tooLong) return;
    saving.current = true;
    setSave("busy");
    try {
      await saveChapter(storyId, chapter.id, fields);
      // 送っている間に打ち足した分は欄に残り、「保存していない」に数える
      setSaved(fields);
      setSave("idle");
      showToast({ text: "章を保存しました" });
    } catch {
      setSave("failed");
    }
    saving.current = false;
  };

  return {
    fields,
    saved,
    save,
    tooLong,
    dirty:
      fields.title !== saved.title ||
      fields.body !== saved.body ||
      fields.narration !== saved.narration,
    change: (key: keyof Fields) => (event: { target: { value: string } }) => {
      const { value } = event.target;
      setFields((current) => ({ ...current, [key]: value }));
    },
    submit,
  };
};

const ChapterFields = ({ form }: { form: ReturnType<typeof useChapterForm> }) => {
  const { fields, change } = form;
  return (
    <div className="v2-chapter-fields">
      <div className="v2-make-field">
        <label htmlFor="chapter-title" className="v2-make-label">
          章タイトル
        </label>
        <input
          id="chapter-title"
          className="v2-make-input"
          value={fields.title}
          placeholder="無題"
          aria-invalid={fields.title.length > CHAPTER_TITLE_MAX}
          onChange={change("title")}
        />
        <CharCount label="章タイトル" count={fields.title.length} max={CHAPTER_TITLE_MAX} />
      </div>
      <div className="v2-make-field">
        <label htmlFor="chapter-body" className="v2-make-label">
          本文
        </label>
        <textarea
          id="chapter-body"
          className={
            form.saved.body
              ? "v2-story-textarea v2-chapter-body"
              : "v2-story-textarea v2-chapter-body blank"
          }
          value={fields.body}
          placeholder="この章の本文"
          aria-invalid={fields.body.length > CHAPTER_BODY_MAX}
          onChange={change("body")}
        />
        <CharCount label="本文" count={fields.body.length} max={CHAPTER_BODY_MAX} multiline />
      </div>
      <div className="v2-make-field">
        <label htmlFor="chapter-narration" className="v2-make-label">
          ナレーション
        </label>
        <textarea
          id="chapter-narration"
          className="v2-story-textarea v2-chapter-narration"
          value={fields.narration}
          placeholder="例: 雨は夜になっても止まない。"
          aria-invalid={fields.narration.length > CHAPTER_NARRATION_MAX}
          onChange={change("narration")}
        />
        <div className="v2-chapter-narration-foot">
          <span>章のはじめに置く、短い語りです。</span>
          <CharCount
            label="ナレーション"
            count={fields.narration.length}
            max={CHAPTER_NARRATION_MAX}
            multiline
          />
        </div>
      </div>
    </div>
  );
};

const saveLabels: Record<SaveState, string> = {
  idle: "章を保存",
  busy: "保存しています",
  failed: "もう一度",
};

const SaveBar = ({ form }: { form: ReturnType<typeof useChapterForm> }) => (
  <div className="v2-story-bar v2-chapter-bar">
    {form.save === "failed" && (
      <ErrorCard message="章を保存できませんでした。" note="入れた内容は残っています。" />
    )}
    {form.save === "idle" && form.dirty && !form.tooLong && (
      <div className="v2-chapter-unsaved">
        <div>保存していない変更があります。</div>
        <div>挿絵・4コマ・クリップは、保存した文から描きます。</div>
      </div>
    )}
    <button
      type="button"
      className="v2-make-primary"
      disabled={form.tooLong || form.save === "busy"}
      onClick={() => void form.submit()}
    >
      <span>{saveLabels[form.save]}</span>
    </button>
  </div>
);

export const ChapterEditScreen = ({
  story,
  chapter,
  number,
}: {
  story: StoryDetail;
  chapter: StoryChapter;
  number: number;
}) => {
  const navigate = useNavigate();
  const router = useRouter();
  const [sheet, setSheet] = useState<"menu" | "delete" | null>(null);
  const form = useChapterForm(story.id, chapter);
  const media = useChapterMedia({
    storyId: story.id,
    chapter,
    onStale: () => void router.invalidate(),
  });
  const { blocker, skip } = useUnsavedGuard(form.dirty, form.save === "busy");
  const name = form.saved.title || "無題";

  return (
    <Frame
      storyId={story.id}
      head={{ number, storyTitle: story.title }}
      action={
        <button
          type="button"
          aria-label="章の操作（削除）"
          aria-haspopup="dialog"
          className="v2-make-icon-button v2-story-head-more"
          onClick={() => setSheet("menu")}
        >
          <MoreIcon />
        </button>
      }
    >
      <div className="v2-make-gap-8" aria-hidden="true" />
      <ChapterFields form={form} />
      <div className="v2-make-gap-16" aria-hidden="true" />
      <ChapterMediaSection
        chapterId={chapter.id}
        characterId={story.characterId}
        state={media}
        written={form.saved.body.trim() !== ""}
        gone={story.characterName === null}
      />
      <SaveBar form={form} />

      {sheet === "menu" && (
        <StoryActionSheet
          title={`第${number}章 ${name}`}
          onClose={() => setSheet(null)}
          actions={[
            {
              label: "章を削除",
              icon: <TrashIcon />,
              danger: true,
              onSelect: () => setSheet("delete"),
            },
          ]}
        />
      )}
      {sheet === "delete" && (
        <DeleteConfirmSheet
          title="この章を削除しますか？"
          body={[
            `第${number}章「${name}」を削除します。`,
            "挿絵・4コマ・クリップも一緒に消えます。",
            "元に戻せません。",
          ]}
          failure={{ message: "章を削除できませんでした。", note: "章は残っています。" }}
          onConfirm={() => deleteChapter(story.id, chapter.id)}
          onClose={() => setSheet(null)}
          onDone={() => {
            // 消した章の「保存せずに閉じますか」は聞かない
            skip();
            void navigate({ to: "/stories/$id", params: { id: story.id } });
          }}
        />
      )}
      {blocker.status === "blocked" && (
        <UnsavedConfirmSheet onKeep={blocker.reset} onDiscard={blocker.proceed} />
      )}
    </Frame>
  );
};

// 読み込み中と失敗の時の頭。章の行から来た時だけ「第N章」と題が分かる
const useStateFrame = () => ({
  storyId: useParams({ strict: false, select: (params) => params.id ?? "" }),
  head: useRouterState({ select: (state) => state.location.state.chapterHead }),
});

const Bar = ({ shape }: { shape: string }) => <span className={`v2-story-skel ${shape}`} />;

export const ChapterLoading = () => (
  <Frame {...useStateFrame()}>
    <div role="status" aria-label="読み込んでいます" className="v2-chapter-skeleton">
      <Bar shape="title note" />
      <Bar shape="field" />
      <Bar shape="title label" />
      <div className="v2-chapter-skeleton-body">
        {[1, 2, 3, 4, 5, 6].map((line) => (
          <Bar key={line} shape="line" />
        ))}
      </div>
      <Bar shape="title section" />
      <Bar shape="field tall" />
    </div>
  </Frame>
);

export const ChapterError = () => {
  const router = useRouter();
  return (
    <Frame {...useStateFrame()}>
      <div className="v2-make-gap-8" aria-hidden="true" />
      <ErrorCard
        message="章を読み込めませんでした。"
        retryLabel="もう一度 読み込む"
        onRetry={() => void router.invalidate({ forcePending: true })}
      />
    </Frame>
  );
};

export const ChapterNotFound = () => {
  const frame = useStateFrame();
  return (
    <Frame {...frame}>
      <div className="v2-story-not-found">
        <EmptyState
          icon={<AlertIcon />}
          title="この章が見つかりませんでした"
          text="削除したか、開けなくなった章です。"
        >
          <div className="v2-make-gap-8" aria-hidden="true" />
          <Link
            to="/stories/$id"
            params={{ id: frame.storyId }}
            className="v2-make-surface-button small v2-story-to-list"
          >
            <span>ストーリーの編集へ</span>
            <ArrowIcon size={18} />
          </Link>
        </EmptyState>
      </div>
    </Frame>
  );
};
