// 章の本文と挿絵・4コマ・クリップ。編集画面の中にあった物を章の画面へ移した（板 ChapterEdit は #326）。
import { useState } from "react";

import {
  deleteChapter,
  generateComic,
  generateIllustration,
  parseComicKeys,
  pollVideo,
  saveChapter,
  startVideo,
  type StoryChapter,
} from "../lib/stories";

// confirm() 禁止のため2段階ボタンで代替する。
const ConfirmButton = ({
  label,
  confirmLabel,
  onConfirm,
}: {
  label: string;
  confirmLabel: string;
  onConfirm: () => void;
}) => {
  const [armed, setArmed] = useState(false);
  return (
    <button
      type="button"
      className="v2-danger"
      onClick={() => (armed ? onConfirm() : setArmed(true))}
    >
      {armed ? confirmLabel : label}
    </button>
  );
};

const ComicGrid = ({ chapter }: { chapter: StoryChapter }) => {
  const panels = parseComicKeys(chapter.comicKeys);
  if (panels.length === 0) return null;
  return (
    <div className="v2-comic-grid">
      {panels.map((key, i) =>
        key ? (
          <img
            key={i}
            src={`/api/chapter-media/${encodeURIComponent(chapter.id)}?panel=${i}`}
            alt={`コマ${i + 1}`}
          />
        ) : (
          <span key={i}>生成失敗</span>
        ),
      )}
    </div>
  );
};

// 章の生成メディア（挿絵・4コマ・動画）。生成物は全て章へ紐付く。
const ChapterMedia = ({
  storyId,
  chapter,
  locked,
  onDone,
}: {
  storyId: string;
  chapter: StoryChapter;
  // 登場する子が削除された時は、残った物は見せて新しくはつくらせない
  locked: boolean;
  onDone: () => Promise<void>;
}) => {
  const [busy, setBusy] = useState(false);
  const [videoStatus, setVideoStatus] = useState<string | null>(null);
  const run = (fn: () => Promise<unknown>) => {
    setBusy(true);
    void fn()
      .then(onDone)
      .finally(() => setBusy(false));
  };
  return (
    <div className="v2-chapter-media">
      {chapter.imageKey && (
        <img
          className="v2-chapter-illustration"
          src={`/api/chapter-media/${encodeURIComponent(chapter.id)}`}
          alt="章の挿絵"
        />
      )}
      {locked && <p>挿絵・4コマ・クリップは、新しくつくれません。</p>}
      <div className="v2-media-buttons">
        <button
          type="button"
          disabled={busy || locked}
          onClick={() => run(() => generateIllustration(storyId, chapter.id))}
        >
          {chapter.imageKey ? "挿絵を再生成" : "挿絵を生成"}
        </button>
        <button
          type="button"
          disabled={busy || locked}
          onClick={() => run(() => generateComic(storyId, chapter.id))}
        >
          4コマ生成
        </button>
        <button
          type="button"
          disabled={busy || locked || !chapter.imageKey}
          onClick={() =>
            run(async () => {
              await startVideo(storyId, chapter.id);
              // 起動→完了まで数秒掛かるのでポーリングで追い、完了時に章へ video_key が入る。
              for (let i = 0; i < 30; i += 1) {
                await new Promise((resolve) => setTimeout(resolve, 2000));
                const result = await pollVideo(storyId, chapter.id);
                setVideoStatus(result.status);
                if (result.status !== "processing") return;
              }
            })
          }
        >
          動画生成
        </button>
        {videoStatus === "processing" && <span>動画生成中…</span>}
      </div>
      <ComicGrid chapter={chapter} />
      {chapter.videoKey && (
        <video
          className="v2-chapter-video"
          src={`/api/chapter-video/${encodeURIComponent(chapter.id)}`}
          controls
        />
      )}
    </div>
  );
};

export const StoryChapterEditor = ({
  storyId,
  chapter,
  number,
  locked,
  onSaved,
  onDeleted,
}: {
  storyId: string;
  chapter: StoryChapter;
  number: number;
  locked: boolean;
  onSaved: () => Promise<void>;
  onDeleted: () => void;
}) => {
  const [title, setTitle] = useState(chapter.title);
  const [body, setBody] = useState(chapter.body);
  const [narration, setNarration] = useState(chapter.narration);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const save = () => {
    setBusy(true);
    setFailure(null);
    void saveChapter(storyId, chapter.id, { title, body, narration })
      .then(onSaved)
      .catch(() => setFailure("章を保存できませんでした。入れた内容は残っています。"))
      .finally(() => setBusy(false));
  };
  return (
    <section className="v2-chapter-editor">
      <h3>第{number}章</h3>
      <label>
        章タイトル
        <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} />
      </label>
      <label>
        本文
        <textarea value={body} onChange={(e) => setBody(e.target.value)} rows={10} />
      </label>
      <label>
        ナレーション
        <textarea value={narration} onChange={(e) => setNarration(e.target.value)} rows={3} />
      </label>
      <ChapterMedia storyId={storyId} chapter={chapter} locked={locked} onDone={onSaved} />
      {failure && <p role="alert">{failure}</p>}
      <button type="button" disabled={busy} onClick={save}>
        章を保存
      </button>
      <ConfirmButton
        label="章を削除"
        confirmLabel="本当に削除"
        onConfirm={() => {
          setFailure(null);
          void deleteChapter(storyId, chapter.id)
            .then(onDeleted)
            .catch(() => setFailure("章を削除できませんでした。章は残っています。"));
        }}
      />
    </section>
  );
};
