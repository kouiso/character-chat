// ストーリー詳細・章エディタ（RIT-214）。世界観/タイトル編集＋章の追加・編集・並び替え。
import { useEffect, useState } from "react";

import { createFileRoute, getRouteApi, Link, useNavigate } from "@tanstack/react-router";

import {
  addChapter,
  deleteChapter,
  deleteStory,
  generateComic,
  generateIllustration,
  loadForeshadows,
  loadStory,
  parseComicKeys,
  pollVideo,
  reorderChapters,
  saveChapter,
  saveForeshadow,
  addForeshadow,
  deleteForeshadow,
  saveStory,
  startVideo,
  type StoryChapter,
  type StoryDetail,
  type StoryForeshadow,
} from "../../lib/stories";
import { getStory } from "../../server/stories";

const routeApi = getRouteApi("/stories/$id");

// ローダ値の初期フォーム値。分岐はここに寄せてページ本体を平たく保つ。
const formFields = (story: StoryDetail | null) => ({
  title: story?.title ?? "",
  worldview: story?.worldview ?? "",
  chapterId: story?.chapters[0]?.id ?? null,
});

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

const ChapterList = ({
  chapters,
  selectedId,
  busy,
  onSelect,
  onMove,
}: {
  chapters: StoryChapter[];
  selectedId: string | null;
  busy: boolean;
  onSelect: (id: string) => void;
  onMove: (from: number, to: number) => void;
}) => (
  <ol>
    {chapters.map((c, i) => (
      <li key={c.id}>
        <button
          type="button"
          className={c.id === selectedId ? "v2-chapter-current" : ""}
          onClick={() => onSelect(c.id)}
        >
          {i + 1}. {c.title || "無題"}
        </button>
        <button type="button" disabled={busy || i === 0} onClick={() => onMove(i, i - 1)}>
          ↑
        </button>
        <button
          type="button"
          disabled={busy || i === chapters.length - 1}
          onClick={() => onMove(i, i + 1)}
        >
          ↓
        </button>
      </li>
    ))}
  </ol>
);

// 章の生成メディア（挿絵・4コマ・動画）。生成物は全て章へ紐付く。
const ChapterMedia = ({
  storyId,
  chapter,
  onDone,
}: {
  storyId: string;
  chapter: StoryChapter;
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
  const comicPanels = parseComicKeys(chapter.comicKeys);
  return (
    <div className="v2-chapter-media">
      {chapter.imageKey && (
        <img
          className="v2-chapter-illustration"
          src={`/api/chapter-media/${encodeURIComponent(chapter.id)}`}
          alt="章の挿絵"
        />
      )}
      <div className="v2-media-buttons">
        <button
          type="button"
          disabled={busy}
          onClick={() => run(() => generateIllustration(storyId, chapter.id))}
        >
          {chapter.imageKey ? "挿絵を再生成" : "挿絵を生成"}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => run(() => generateComic(storyId, chapter.id))}
        >
          4コマ生成
        </button>
        <button
          type="button"
          disabled={busy || !chapter.imageKey}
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
      {comicPanels.length > 0 && (
        <div className="v2-comic-grid">
          {comicPanels.map((key, i) =>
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
      )}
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

const ChapterEditor = ({
  storyId,
  chapter,
  onSaved,
  onDeleted,
}: {
  storyId: string;
  chapter: StoryChapter;
  onSaved: () => Promise<void>;
  onDeleted: () => void;
}) => {
  const [title, setTitle] = useState(chapter.title);
  const [body, setBody] = useState(chapter.body);
  const [narration, setNarration] = useState(chapter.narration);
  const [busy, setBusy] = useState(false);
  const save = () => {
    setBusy(true);
    void saveChapter(storyId, chapter.id, { title, body, narration })
      .then(onSaved)
      .finally(() => setBusy(false));
  };
  return (
    <section className="v2-chapter-editor">
      <h3>第{chapter.ord + 1}章</h3>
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
      <ChapterMedia storyId={storyId} chapter={chapter} onDone={onSaved} />
      <button type="button" disabled={busy} onClick={save}>
        章を保存
      </button>
      <ConfirmButton
        label="章を削除"
        confirmLabel="本当に削除"
        onConfirm={() => void deleteChapter(storyId, chapter.id).then(onDeleted)}
      />
    </section>
  );
};

const emptyForeshadow = { hint: "", condition: "", reveal: "" };

const ForeshadowFields = ({
  values,
  onChange,
}: {
  values: typeof emptyForeshadow;
  onChange: (next: typeof emptyForeshadow) => void;
}) => (
  <>
    <label>
      伏線
      <textarea
        value={values.hint}
        onChange={(e) => onChange({ ...values, hint: e.target.value })}
        rows={2}
        maxLength={200}
      />
    </label>
    <label>
      解放条件
      <textarea
        value={values.condition}
        onChange={(e) => onChange({ ...values, condition: e.target.value })}
        rows={2}
        maxLength={200}
      />
    </label>
    <label>
      解放後の真相
      <textarea
        value={values.reveal}
        onChange={(e) => onChange({ ...values, reveal: e.target.value })}
        rows={3}
        maxLength={500}
      />
    </label>
  </>
);

const ForeshadowItem = ({
  storyId,
  item,
  onChanged,
}: {
  storyId: string;
  item: StoryForeshadow;
  onChanged: () => void;
}) => {
  const [values, setValues] = useState({
    hint: item.hint,
    condition: item.condition,
    reveal: item.reveal,
  });
  const [busy, setBusy] = useState(false);
  const run = (fn: () => Promise<unknown>) => {
    setBusy(true);
    void fn()
      .then(onChanged)
      .finally(() => setBusy(false));
  };
  return (
    <article className="v2-foreshadow-item">
      <h3>伏線 {item.ord + 1}</h3>
      <ForeshadowFields values={values} onChange={setValues} />
      <button
        type="button"
        disabled={busy}
        onClick={() => run(() => saveForeshadow(storyId, item.id, values))}
      >
        伏線を保存
      </button>
      <ConfirmButton
        label="伏線を削除"
        confirmLabel="本当に削除"
        onConfirm={() => run(() => deleteForeshadow(storyId, item.id))}
      />
    </article>
  );
};

const ForeshadowAddForm = ({ storyId, onAdded }: { storyId: string; onAdded: () => void }) => {
  const [values, setValues] = useState(emptyForeshadow);
  const [busy, setBusy] = useState(false);
  const canAdd = values.hint.trim() && values.condition.trim() && values.reveal.trim();
  return (
    <form
      className="v2-foreshadow-add"
      onSubmit={(e) => {
        e.preventDefault();
        if (!canAdd) return;
        setBusy(true);
        void addForeshadow(storyId, values)
          .then(() => {
            setValues(emptyForeshadow);
            onAdded();
          })
          .finally(() => setBusy(false));
      }}
    >
      <h3>伏線を追加</h3>
      <ForeshadowFields values={values} onChange={setValues} />
      <button type="submit" disabled={busy || !canAdd}>
        追加
      </button>
    </form>
  );
};

const ForeshadowPanel = ({ storyId }: { storyId: string }) => {
  const [items, setItems] = useState<StoryForeshadow[] | null>(null);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let live = true;
    void loadForeshadows(storyId).then((rows) => {
      if (live) setItems(rows);
    });
    return () => {
      live = false;
    };
  }, [storyId, version]);
  const reload = () => setVersion((v) => v + 1);
  return (
    <section className="v2-foreshadows">
      <h2>伏線</h2>
      {items === null && <p>読み込み中…</p>}
      {items?.length === 0 && <p>まだ伏線はありません。</p>}
      {items?.map((item) => (
        <ForeshadowItem key={item.id} storyId={storyId} item={item} onChanged={reload} />
      ))}
      <ForeshadowAddForm storyId={storyId} onAdded={reload} />
    </section>
  );
};

const StoryEditorPage = () => {
  const { id } = routeApi.useParams();
  const navigate = useNavigate();
  const initial = routeApi.useLoaderData();
  const [story, setStory] = useState<StoryDetail | null>(initial);
  const [title, setTitle] = useState(formFields(initial).title);
  const [worldview, setWorldview] = useState(formFields(initial).worldview);
  const [selectedId, setSelectedId] = useState<string | null>(formFields(initial).chapterId);
  const [busy, setBusy] = useState(false);

  const reload = async () => setStory(await loadStory(id));
  const chapters = story?.chapters ?? [];
  const selected: StoryChapter | undefined = chapters.find((c) => c.id === selectedId);

  const withBusy = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } finally {
      setBusy(false);
    }
  };

  const add = () =>
    withBusy(async () => {
      const { id: cid } = await addChapter(id);
      await reload();
      setSelectedId(cid);
    });

  const move = (from: number, to: number) => {
    if (to < 0 || to >= chapters.length) return;
    const ids = chapters.map((c) => c.id);
    const [x] = ids.splice(from, 1);
    ids.splice(to, 0, x);
    void withBusy(async () => {
      await reorderChapters(id, ids);
      await reload();
    });
  };

  if (!story) return <p>ストーリーが見つかりません。</p>;
  return (
    <div className="v2-list v2-story-editor">
      <h1>ストーリー編集</h1>
      <Link to="/stories">一覧へ戻る</Link>
      <Link to="/stories/$id/read" params={{ id }}>
        読む
      </Link>
      {story && (
        <button
          type="button"
          onClick={() =>
            void navigate({
              to: "/chat/$id",
              params: { id: story.characterId },
              search: { newChat: crypto.randomUUID(), storyId: id },
            })
          }
        >
          このストーリーで話す
        </button>
      )}
      <label>
        タイトル
        <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} />
      </label>
      <label>
        世界観
        <textarea value={worldview} onChange={(e) => setWorldview(e.target.value)} rows={3} />
      </label>
      <button
        type="button"
        disabled={busy}
        onClick={() => void withBusy(async () => saveStory(id, { title, worldview }).then(reload))}
      >
        保存
      </button>
      <ConfirmButton
        label="削除"
        confirmLabel="本当に削除"
        onConfirm={() => void deleteStory(id).then(() => navigate({ to: "/stories" }))}
      />
      <ForeshadowPanel storyId={id} />
      <section className="v2-chapters">
        <h2>章</h2>
        <button type="button" disabled={busy} onClick={() => void add()}>
          章を追加
        </button>
        <ChapterList
          chapters={chapters}
          selectedId={selectedId}
          busy={busy}
          onSelect={setSelectedId}
          onMove={move}
        />
      </section>
      {selected && (
        <ChapterEditor
          key={selected.id}
          storyId={id}
          chapter={selected}
          onSaved={reload}
          onDeleted={() => {
            setSelectedId(null);
            void reload();
          }}
        />
      )}
    </div>
  );
};

export const Route = createFileRoute("/stories/$id")({
  loader: async ({ params }) => getStory({ data: params.id }),
  component: StoryEditorPage,
});
