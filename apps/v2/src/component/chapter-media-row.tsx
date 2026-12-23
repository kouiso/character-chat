// 章の挿絵・4コマ・クリップの 1 行。題の下の文と右の操作を状態で出し分ける。
import { useState } from "react";

import { ClientOnly } from "@tanstack/react-router";

import { Glyph, imageSrc, Thumbnail } from "./chapter-media-thumbnail";
import { AlertIcon, PlusIcon, RetryIcon } from "./make-screen";

import type { MediaJob, MediaKind, useChapterMedia } from "./chapter-media-state";

const WORD = {
  illustration: { name: "挿絵", draw: "描く", drawing: "描いて", failed: "描け", redo: "描き直" },
  comic: { name: "4コマ", draw: "描く", drawing: "描いて", failed: "描け", redo: "描き直" },
  clip: {
    name: "クリップ",
    draw: "つくる",
    drawing: "つくって",
    failed: "つくれ",
    redo: "つくり直",
  },
};

const RetryButton = ({
  label,
  text,
  onClick,
}: {
  label: string;
  text: string;
  onClick: () => void;
}) => (
  <button
    type="button"
    aria-label={label}
    className="v2-make-surface-button small v2-chapter-retry"
    onClick={onClick}
  >
    <RetryIcon />
    <span>{text}</span>
  </button>
);

const Problem = ({ message }: { message: string }) => (
  <div role="alert" className="v2-chapter-problem">
    <AlertIcon />
    <span>{message}</span>
  </div>
);

const Note = ({ lines }: { lines: string[] }) => (
  <div className="v2-chapter-row-note">
    {lines.map((line) => (
      <div key={line}>{line}</div>
    ))}
  </div>
);

const runningNotes = ({ kind, phase, redo }: MediaJob): string[] => {
  if (phase === "long") return ["このまま待てます。"];
  if (kind === "clip") return ["数分かかります。", "そのあいだも書けます。"];
  return redo ? [`前の${WORD[kind].name}は残っています。`] : [];
};

const runningText = ({ kind, phase, redo }: MediaJob): string => {
  if (phase === "long") return `まだ${WORD[kind].drawing}います`;
  if (redo && kind !== "clip") return "描き直しています";
  return `${WORD[kind].drawing}います`;
};

const Running = ({ job }: { job: MediaJob }) => (
  <div role="status">
    <div className="v2-chapter-row-note">{runningText(job)}</div>
    <div className="v2-chapter-progress" aria-hidden="true">
      <span />
    </div>
    <Note lines={runningNotes(job)} />
  </div>
);

const Stopped = ({ job }: { job: MediaJob }) => (
  <>
    <div role="status" className="v2-chapter-row-note">
      止めました
    </div>
    {job.redo && <Note lines={[`前の${WORD[job.kind].name}は残っています。`]} />}
  </>
);

const Failed = ({ job, onRetry }: { job: MediaJob; onRetry: () => void }) => {
  const word = WORD[job.kind];
  const retry = job.redo ? `${word.redo}す` : word.draw;
  return (
    <>
      <Problem
        message={`${word.name}を${job.redo ? `${word.redo}せ` : word.failed}ませんでした。`}
      />
      {job.redo && <Note lines={[`前の${word.name}は残っています。`]} />}
      <RetryButton label={`もう一度 ${word.name}を${retry}`} text="もう一度" onClick={onRetry} />
    </>
  );
};

type Row = {
  kind: MediaKind;
  chapterId: string;
  state: ReturnType<typeof useChapterMedia>;
  // 保存した本文があり、子も居る
  drawable: boolean;
  gone: boolean;
  onOpen: (kind: MediaKind) => void;
};

type Shown = Row & { present: boolean };

type Action = {
  label: string;
  text: string;
  peach?: boolean;
  icon?: React.ReactNode;
  run: () => void;
};

// 進めている間は、その行の「止める」だけを出す
const stopAction = ({ kind, state }: Shown): Action | null => {
  const { job } = state;
  if (job?.kind !== kind) return null;
  const word = WORD[kind];
  const verb = kind !== "clip" && job.redo ? `${word.redo}す` : word.draw;
  return { label: `${word.name}を${verb}のを止める`, text: "止める", run: () => void state.stop() };
};

const drawAction = ({ kind, state, present }: Shown): Action | null => {
  // クリップは挿絵から作る
  if (kind === "clip" && !present && !state.media.illustration) return null;
  // コマが欠けている時は、欄の中の「描き直す」が受け持つ
  if (kind === "comic" && present && state.media.comic.includes(null)) return null;
  const word = WORD[kind];
  const text = present ? `${word.redo}す` : word.draw;
  return {
    label: `${word.name}を${text}`,
    text,
    icon: present ? <RetryIcon /> : <PlusIcon />,
    run: () => state.start(kind),
  };
};

// 行の右の操作。止める・もう一度描く・描く・描き直す
const rowAction = (row: Shown): Action | null => {
  const { kind, state, drawable } = row;
  if (state.running) return stopAction(row);
  if (!drawable || (state.noVisual && kind !== "clip")) return null;
  const phase = state.job?.kind === kind ? state.job.phase : null;
  // 失敗した時は欄の中の「もう一度」が受け持つ
  if (phase === "failed") return null;
  if (phase !== "stopped") return drawAction(row);
  const word = WORD[kind];
  return {
    label: `${word.name}をもう一度${word.draw}`,
    text: `もう一度${word.draw}`,
    peach: true,
    run: () => state.start(kind),
  };
};

const RowAction = ({ action }: { action: Action }) => (
  <button
    type="button"
    aria-label={action.label}
    className={action.peach ? "v2-chapter-action peach" : "v2-chapter-action"}
    onClick={action.run}
  >
    {action.icon && <span className="v2-chapter-action-icon">{action.icon}</span>}
    <span>{action.text}</span>
  </button>
);

const MissingPanels = ({ state, drawable }: Row) => {
  const missing = state.media.comic.flatMap((key, i) => (key ? [] : [i + 1]));
  if (missing.length === 0) return null;
  const retry = drawable && !state.running && !state.noVisual;
  return (
    <>
      <Problem message={`${missing.join("・")} コマめを描けませんでした。`} />
      {retry && (
        <>
          <Note lines={["描き直すと、4 コマとも替わります。"]} />
          <RetryButton
            label="4コマを描き直す"
            text="描き直す"
            onClick={() => state.start("comic")}
          />
        </>
      )}
    </>
  );
};

const Idle = (row: Shown) => {
  const { kind, state, drawable, present } = row;
  if (present) return kind === "comic" ? <MissingPanels {...row} /> : null;
  const needsImage = kind === "clip" && drawable && !state.media.illustration;
  return (
    <div className="v2-chapter-row-note">
      {needsImage ? "先に挿絵を描くと、つくれます。" : "まだありません"}
    </div>
  );
};

// 題の下の文
const RowStatus = (row: Shown) => {
  const { kind, state } = row;
  const job = state.job?.kind === kind ? state.job : null;
  if (!job) return <Idle {...row} />;
  if (job.phase === "stopped") return <Stopped job={job} />;
  if (job.phase === "failed") return <Failed job={job} onRetry={() => state.start(kind)} />;
  return <Running job={job} />;
};

// 読み込めなかった実体を覚える。描き直すと自然に外れる
const useReadFailure = (key: string) => {
  const [attempt, setAttempt] = useState(0);
  const [broken, setBroken] = useState<string | null>(null);
  return {
    attempt,
    unreadable: broken === key,
    fail: () => setBroken(key),
    retry: () => {
      setAttempt((count) => count + 1);
      setBroken(null);
    },
  };
};

const ThumbButton = ({
  kind,
  chapterId,
  state,
  onOpen,
  shown,
  attempt,
  onError,
}: Row & { shown: boolean; attempt: number; onError: () => void }) => {
  if (!shown)
    return (
      <span className="v2-chapter-thumb" aria-hidden="true">
        <Glyph kind={kind} />
      </span>
    );
  const { media } = state;
  return (
    <button
      type="button"
      aria-label={kind === "clip" ? "クリップを再生する" : `${WORD[kind].name}を大きく見る`}
      className={`v2-chapter-thumb ${kind}`}
      onClick={() => onOpen(kind)}
    >
      <ClientOnly>
        <Thumbnail
          kind={kind}
          chapterId={chapterId}
          media={media}
          attempt={attempt}
          poster={media.illustration ? imageSrc(chapterId, media.illustration, 0) : undefined}
          onError={onError}
        />
      </ClientOnly>
    </button>
  );
};

export const ChapterMediaRow = (row: Row) => {
  const { kind, chapterId, state, onOpen } = row;
  const word = WORD[kind];
  const { media } = state;
  const present = kind === "comic" ? media.comic.some(Boolean) : Boolean(media[kind]);
  const read = useReadFailure(JSON.stringify(media[kind]));
  const unreadable = present && read.unreadable;
  // 進めている・失敗した行は、そちらの文を先に出す
  const unreadableShown = unreadable && state.job?.kind !== kind;
  const action = unreadableShown ? null : rowAction({ ...row, present });
  return (
    <li className="v2-chapter-row">
      <ThumbButton
        {...row}
        shown={present && !unreadable}
        attempt={read.attempt}
        onError={read.fail}
      />
      <div className="v2-chapter-row-text">
        <div className="v2-chapter-row-name">{word.name}</div>
        {unreadableShown ? (
          <>
            <Problem message={`${word.name}を読み込めませんでした。`} />
            <RetryButton
              label={`もう一度 ${word.name}を読み込む`}
              text="もう一度"
              onClick={read.retry}
            />
          </>
        ) : (
          <RowStatus {...row} present={present} />
        )}
      </div>
      {action && <RowAction action={action} />}
    </li>
  );
};
