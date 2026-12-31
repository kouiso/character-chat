// クリップの一覧（板 Clips）。新しい順に 1 本ずつ大きく流し、つくりかけは上の札で追う。
// 再生したら /api/clips/:id/play で再生数を 1 足す（1 回だけ）。
import { useRef, useState } from "react";

import { Link } from "@tanstack/react-router";

import { useClipPoll } from "../hook/use-clip-poll";
import { ClipRequestError, postClipAction, deleteClipRequest } from "../lib/clip-request";
import { dayLabel } from "../lib/day-label";
import { showToast } from "../lib/toast";
import { ActionSheet, ActionSheetDelete, ActionSheetRowArrow } from "./action-sheet";
import { ClipPlayer } from "./clip-player";
import { ClipProgressCard, ClipStoppedCard, useElapsed } from "./clip-progress-card";
import { DeleteConfirmSheet } from "./delete-confirm-sheet";
import {
  ArrowIcon,
  BottomBar,
  EmptyState,
  ErrorCard,
  Face,
  PlusIcon,
  SubHeader,
} from "./make-screen";

import "./clip-screen.css";

import type { ClipListItem } from "../server/api-clips";
import type { CharacterListItem } from "../server/characters";

const MoreIcon = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <circle cx="6" cy="12" r="1.1" />
    <circle cx="12" cy="12" r="1.1" />
    <circle cx="18" cy="12" r="1.1" />
  </svg>
);

const NoFace = () => (
  <span className="v2-clip-noface" aria-hidden="true">
    <svg viewBox="0 0 24 24">
      <circle cx="12" cy="8.5" r="3.5" />
      <path d="M5 20a7 7 0 0 1 14 0" />
    </svg>
  </span>
);

const ClipCard = ({
  clip,
  character,
  onMore,
}: {
  clip: ClipListItem & { videoUrl: string };
  character: CharacterListItem | undefined;
  onMore: () => void;
}) => {
  const played = useRef(false);
  const registerPlay = () => {
    if (played.current) return;
    played.current = true;
    void fetch(`/api/clips/${encodeURIComponent(clip.id)}/play`, {
      method: "POST",
    }).catch(() => {});
  };
  const name = clip.characterName;
  return (
    <li className="v2-clip-subject">
      <ClipPlayer
        url={clip.videoUrl}
        poster={clip.posterUrl}
        label={`${name}のクリップ`}
        deleted={clip.characterDeleted}
        onFirstPlay={registerPlay}
      />
      <div className="v2-clip-subject-row">
        {clip.characterDeleted ? (
          <NoFace />
        ) : (
          <Face id={clip.characterId} name={name} avatar={character?.avatar} />
        )}
        <span className="v2-make-row-text">
          <span className={clip.characterDeleted ? "v2-make-row-name gone" : "v2-make-row-name"}>
            {name}
          </span>
          {clip.instruction && <span className="v2-make-row-note">{clip.instruction}</span>}
        </span>
        <span className="v2-make-row-date">{dayLabel(clip.createdAt)}</span>
        <button
          type="button"
          className="v2-clip-more-button"
          // 消した子は話す先が無く、できる操作は削除だけ
          aria-label={`${name}のクリップの操作（${clip.characterDeleted ? "削除" : "もっと"}）`}
          onClick={onMore}
        >
          <MoreIcon />
        </button>
      </div>
    </li>
  );
};

const isReady = (clip: ClipListItem): clip is ClipListItem & { videoUrl: string } =>
  clip.status === "ok" && clip.videoUrl !== undefined;

const isPending = (clip: ClipListItem) => clip.status === "processing" || clip.status === "queued";

type Sheet = { kind: "action" | "delete"; clip: ClipListItem } | null;

// つくりかけ・止めた・作れなかったの操作。二度押しと、前の操作の途中の押し直しは通さない
const useClipActions = (onReload: () => Promise<void>) => {
  const [stopped, setStopped] = useState<string[]>([]);
  const busy = useRef(false);
  const once = async (run: () => Promise<void>, failure: string) => {
    if (busy.current) return;
    busy.current = true;
    try {
      await run();
    } catch {
      showToast({ text: failure });
    }
    await onReload();
    busy.current = false;
  };
  return {
    stopped,
    stop: (ids: string[]) =>
      void once(async () => {
        for (const id of ids) {
          const { status } = await postClipAction(id, "cancel");
          if (status === "canceled") setStopped((current) => [...current, id]);
        }
      }, "つくるのを止められませんでした。"),
    retry: (ids: string[]) =>
      void once(async () => {
        const failures: unknown[] = [];
        for (const id of ids) {
          try {
            await postClipAction(id, "retry");
          } catch (error) {
            // 1 本の失敗で残りを置き去りにしない。
            // 502 は新しい失敗の札が引き継ぎ、409 は送り直しても通らないので、止めた分から外す
            failures.push(error);
            const settled =
              error instanceof ClipRequestError && (error.status === 502 || error.status === 409);
            if (!settled) continue;
          }
          setStopped((current) => current.filter((item) => item !== id));
        }
        if (failures.length > 0) throw failures[0];
      }, "クリップをつくれませんでした。"),
    dismiss: (id: string) =>
      void once(async () => {
        await postClipAction(id, "dismiss");
      }, "閉じられませんでした。"),
  };
};

const PendingCard = ({ pending, onStop }: { pending: ClipListItem[]; onStop: () => void }) => {
  const elapsedMs = useElapsed(pending[0].createdAt);
  return (
    <ClipProgressCard
      title={`${pending.length} 本をつくっています`}
      elapsedMs={elapsedMs}
      onStop={onStop}
    />
  );
};

const Notices = ({
  pending,
  failed,
  actions,
}: {
  pending: ClipListItem[];
  failed: ClipListItem | undefined;
  actions: ReturnType<typeof useClipActions>;
}) => (
  <>
    {pending.length > 0 && (
      <PendingCard pending={pending} onStop={() => actions.stop(pending.map((clip) => clip.id))} />
    )}
    {actions.stopped.length > 0 && (
      <ClipStoppedCard onAgain={() => actions.retry(actions.stopped)} />
    )}
    {failed && (
      <ErrorCard
        message="クリップを 1 本つくれませんでした。"
        note={`${failed.characterName}・${dayLabel(failed.createdAt)}`}
        onRetry={() => actions.retry([failed.id])}
        secondary={
          <button
            type="button"
            className="v2-clip-close"
            onClick={() => actions.dismiss(failed.id)}
          >
            閉じる
          </button>
        }
      />
    )}
  </>
);

const EmptyClips = () => (
  <div className="v2-clip-body empty">
    <EmptyState
      title="まだ、クリップはありません"
      text={
        <>
          トークで届いた画像を、
          <br />
          短いクリップにできます。
        </>
      }
    >
      <div className="v2-make-gap-8" aria-hidden="true" />
      <Link to="/clips/new" className="v2-make-primary v2-clip-empty-go">
        <span>最初の 1 本をつくる</span>
        <ArrowIcon />
      </Link>
    </EmptyState>
  </div>
);

// 「…」のシートと、そこから進む削除の確かめ
const ClipSheets = ({
  sheet,
  onSheet,
  onReload,
}: {
  sheet: Sheet;
  onSheet: (next: Sheet) => void;
  onReload: () => Promise<void>;
}) => {
  if (!sheet) return null;
  const { clip } = sheet;
  if (sheet.kind === "action") {
    return (
      <ActionSheet
        title={`${clip.characterName}のクリップ`}
        closeLabel="クリップの操作を閉じる"
        onClose={() => onSheet(null)}
      >
        {!clip.characterDeleted && (
          <div className="v2-action-sheet-card">
            <Link to="/chat/$id" params={{ id: clip.characterId }} className="v2-action-sheet-row">
              <span>{clip.characterName}と話す</span>
              <ActionSheetRowArrow />
            </Link>
          </div>
        )}
        <ActionSheetDelete
          label="クリップを削除"
          onClick={() => onSheet({ kind: "delete", clip })}
        />
      </ActionSheet>
    );
  }
  return (
    <DeleteConfirmSheet
      title="このクリップを削除しますか？"
      body={["このクリップが消えます。元に戻せません。", "元の画像はアルバムに残ります。"]}
      failure={{ message: "クリップを削除できませんでした。", note: "クリップは残っています。" }}
      onConfirm={() => deleteClipRequest(clip.id)}
      onDone={() => {
        onSheet(null);
        showToast({ text: "クリップを削除しました" });
        void onReload();
      }}
      onClose={() => onSheet(null)}
    />
  );
};

export const ClipListScreen = ({
  clips,
  characters,
  onReload,
}: {
  clips: ClipListItem[];
  characters: CharacterListItem[];
  onReload: () => Promise<void>;
}) => {
  const byId = new Map(characters.map((character) => [character.id, character]));
  const actions = useClipActions(onReload);
  const [sheet, setSheet] = useState<Sheet>(null);
  const ready = clips.filter(isReady);
  const pending = clips.filter((clip) => isPending(clip) && !actions.stopped.includes(clip.id));
  // 失敗は新しい 1 本ずつ知らせる。閉じると次が出る
  const failed = clips.find((clip) => clip.status === "failed");

  useClipPoll(
    pending.map((clip) => clip.id),
    () => void onReload(),
  );

  const waitingFirst = ready.length === 0 && pending.length > 0;
  const empty = ready.length + pending.length + actions.stopped.length === 0 && !failed;

  return (
    <main className={empty ? "v2-make" : "v2-make has-bottom-bar"}>
      <SubHeader title="クリップ" back="/create" />
      {empty ? (
        <EmptyClips />
      ) : (
        <>
          <div className={waitingFirst ? "v2-clip-body list first" : "v2-clip-body list"}>
            <Notices pending={pending} failed={failed} actions={actions} />
            {waitingFirst && <p className="v2-clip-lead">できあがると、ここに並びます。</p>}
            <ul className="v2-clip-feed">
              {ready.map((clip) => (
                <ClipCard
                  key={clip.id}
                  clip={clip}
                  character={byId.get(clip.characterId)}
                  onMore={() => setSheet({ kind: "action", clip })}
                />
              ))}
            </ul>
          </div>
          <BottomBar>
            <Link to="/clips/new" className="v2-make-primary">
              <PlusIcon />
              <span>クリップをつくる</span>
            </Link>
          </BottomBar>
        </>
      )}
      <ClipSheets sheet={sheet} onSheet={setSheet} onReload={onReload} />
    </main>
  );
};
