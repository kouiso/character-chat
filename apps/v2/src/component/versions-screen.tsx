// 版の履歴（板 Versions「前の設定 見て戻す」）。キャラの編集の「前の設定」から入る画面。
// 版を選ぶとその時点の中身を読み、現行でなければ「この設定に戻す」で戻せる。
// 戻すのは新しい版を積むのではなく「いま」の指し先をその版へ戻す
// （restoreCharacterVersion が currentVersionId を差し替えるだけ。会話は始めた時の版のまま動く）。
import { useEffect, useRef, useState } from "react";
import { Link, useCanGoBack, useRouter } from "@tanstack/react-router";
import { z } from "zod";

import { storedCharacterContentSchema, type CharacterContent } from "@v2/db/character-version";
import { characterDraftKey } from "../lib/character-draft";
import {
  characterDetailSchema,
  characterPath,
  CharacterRequestError,
  requestCharacter,
} from "../lib/character-editor";
import { forgetOpenings } from "../lib/openings";

import { ConfirmSheet } from "./confirm-sheet";

import "./versions-screen.css";

export type VersionsCharacter = {
  id: string;
  name: string;
  revision: number;
  ownerUserId: string;
};

export type VersionsRow = { id: string; version: number; createdAt: number };

type VersionDetail = { id: string; version: number; createdAt: number; content: CharacterContent };

const versionDetailSchema = z.object({
  id: z.string(),
  version: z.number().int(),
  createdAt: z.number(),
  content: storedCharacterContentSchema,
});

const restoredSchema = z.object({ id: z.string(), revision: z.number(), versionId: z.string() });

// 「たくさんある時」は 5 行まで出して「もっと前を見る」で全展開（板の行数）。
const COLLAPSED_ROWS = 5;

// サーバ描画（UTC）と端末で日付がずれんように、編集の画面と同じ日本時間で出す。
const stampFormat = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  month: "long",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  hourCycle: "h23",
});
const dayFormat = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  month: "long",
  day: "numeric",
});

const formatStamp = (time: number): string => stampFormat.format(time);
// 板では一覧行だけ時分つきで、見出し・確かめ文・顔の代替は日付だけ。
const formatDay = (time: number): string => dayFormat.format(time);

const memoryKindsLabel = (kinds: CharacterContent["memoryKinds"]): string =>
  kinds.length === 0 ? "" : kinds.map((kind) => (kind === "fact" ? "事実" : "好み")).join("、");

const BackIcon = () => (
  <svg
    width="20"
    height="20"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M15 5l-7 7 7 7" />
  </svg>
);

const CheckIcon = () => (
  <svg
    width="20"
    height="20"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M5 12.5l4.5 4.5L19 7.5" />
  </svg>
);

const ChevronDownIcon = () => (
  <svg
    width="18"
    height="18"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.75"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M5 9l7 7 7-7" />
  </svg>
);

const AlertIcon = () => (
  <svg
    width="20"
    height="20"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.75"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <circle cx="12" cy="12" r="8.5" />
    <path d="M12 7.5v5.5" />
    <path d="M12 16v.5" />
  </svg>
);

// 編集を積み直すと編集とこの画面を行き来するので、来た道があれば履歴で戻る
const EditLink = ({
  characterId,
  ...props
}: {
  characterId: string;
  className: string;
  "aria-label"?: string;
  children: React.ReactNode;
}) => {
  const router = useRouter();
  const canGoBack = useCanGoBack();
  return (
    <Link
      to="/characters/$id/edit"
      params={{ id: characterId }}
      onClick={(event) => {
        if (!canGoBack) return;
        event.preventDefault();
        router.history.back();
      }}
      {...props}
    />
  );
};

const Header = ({ characterId }: { characterId: string }) => (
  <header className="v2-versions-header">
    <EditLink characterId={characterId} aria-label="戻る" className="v2-versions-icon-button">
      <BackIcon />
    </EditLink>
    <h1 className="v2-versions-title">前の設定</h1>
  </header>
);

const Note = () => (
  <p className="v2-versions-note">
    保存するたびに残ります。
    <br />
    始めた会話は、その時の設定のまま続きます。
  </p>
);

const AlertCard = ({
  title,
  sub,
  children,
}: {
  title: React.ReactNode;
  sub?: string;
  children?: React.ReactNode;
}) => (
  <div role="alert" className="v2-versions-alert">
    <div className="v2-versions-alert-row">
      <span className="v2-versions-alert-icon">
        <AlertIcon />
      </span>
      <span className="v2-versions-alert-text">
        <span>{title}</span>
        {sub && <span className="v2-versions-alert-sub">{sub}</span>}
      </span>
    </div>
    {children}
  </div>
);

// 画面まるごとの失敗形（板: ヘッダ＋alert カードの中のボタン）。
const FailurePage = ({
  characterId,
  title,
  children,
}: {
  characterId: string;
  title: string;
  children: React.ReactNode;
}) => (
  <div className="v2-versions-page">
    <Header characterId={characterId} />
    <div className="v2-versions-body">
      <AlertCard title={title}>{children}</AlertCard>
    </div>
  </div>
);

export const VersionsLoadingState = ({ characterId }: { characterId: string }) => (
  <div className="v2-versions-page">
    <Header characterId={characterId} />
    <div className="v2-versions-body" aria-busy="true">
      <Note />
      <div aria-hidden="true" className="v2-versions-gap-12" />
      <output aria-label="読み込んでいます" className="v2-versions-skeleton">
        <div className="v2-versions-list" aria-hidden="true">
          {[0, 1, 2].map((row) => (
            <div key={row} className="v2-versions-skeleton-row">
              <span className="v2-versions-skeleton-bar" />
            </div>
          ))}
        </div>
      </output>
      <div aria-hidden="true" className="v2-versions-gap-24" />
    </div>
  </div>
);

export const VersionsErrorState = ({
  characterId,
  onRetry,
}: {
  characterId: string;
  onRetry: () => void;
}) => (
  <FailurePage characterId={characterId} title="前の設定を読み込めませんでした。">
    <button type="button" className="v2-versions-alert-action" onClick={onRetry}>
      もう一度
    </button>
  </FailurePage>
);

export const VersionsNotFoundState = ({ characterId }: { characterId: string }) => (
  <FailurePage characterId={characterId} title="この設定が見つかりませんでした。">
    <EditLink characterId={characterId} className="v2-versions-alert-action">
      編集に戻る
    </EditLink>
  </FailurePage>
);

const Field = ({ label, lines }: { label: string; lines: readonly string[] }) => {
  const filled = lines.filter((line) => line !== "");
  return (
    <div className="v2-versions-field">
      <div className="v2-versions-field-label">{label}</div>
      {filled.length === 0 ? (
        <div className="v2-versions-field-empty">入っていません</div>
      ) : (
        filled.map((line, index) => (
          <div key={index} className="v2-versions-field-value">
            {line}
          </div>
        ))
      )}
    </div>
  );
};

// 絵の見た目は編集の画面と同じ呼び名で、入っている欄だけ出す。
const lookLines = (content: CharacterContent): string[] =>
  [
    ["髪", content.lookHair],
    ["目", content.lookEyes],
    ["体型", content.lookBody],
    ["いつもの服", content.lookOutfit],
  ].flatMap(([label, value]) => (value ? [`${label}: ${value}`] : []));

// 顔の失敗は React の状態で代替へ倒す。DOM を直接外すと、版を行き来した時に
// React が既に無い img を消しに行って画面ごと止まることがある。
const VersionAvatar = ({ characterId, detail }: { characterId: string; detail: VersionDetail }) => {
  const [failed, setFailed] = useState(false);
  if (!detail.content.avatarRef || failed) {
    return <span className="v2-versions-field-empty">入っていません</span>;
  }
  return (
    <img
      src={`/api/characters/${encodeURIComponent(characterId)}/versions/${encodeURIComponent(detail.id)}/avatar`}
      alt={`${formatDay(detail.createdAt)}の顔`}
      onError={() => setFailed(true)}
    />
  );
};

const VersionDetailView = ({
  characterId,
  detail,
}: {
  characterId: string;
  detail: VersionDetail;
}) => {
  const { content } = detail;
  return (
    <section className="v2-versions-detail" aria-label="選んだ設定の中身">
      <h2 className="v2-versions-detail-title">{formatDay(detail.createdAt)}の設定</h2>
      <div className="v2-versions-fields">
        <div className="v2-versions-field">
          <div className="v2-versions-field-label">顔</div>
          <div className="v2-versions-face">
            <VersionAvatar key={detail.id} characterId={characterId} detail={detail} />
          </div>
        </div>
        <Field label="名前" lines={[content.name]} />
        <Field label="ひとこと" lines={[content.tagline]} />
        <Field label="紹介" lines={[content.bio]} />
        <Field label="性格" lines={[content.personality]} />
        <Field label="話し方" lines={[content.speechStyle]} />
        <Field label="はじまりのひとこと" lines={[content.greeting]} />
        <Field label="始まり方" lines={content.openingScenes} />
        <Field label="プロローグ" lines={[content.prologue]} />
        <Field label="外見" lines={[content.appearance]} />
        <Field label="絵の見た目" lines={lookLines(content)} />
        <Field label="背景" lines={[content.background]} />
        <Field label="世界設定" lines={[content.worldSetting]} />
        <Field label="秘めた面" lines={[content.privateNotes]} />
        <Field label="あなたの呼び方" lines={[content.userCallName]} />
        <Field label="あなたとの関係性" lines={[content.userRelationship]} />
        <Field label="何を覚えるか" lines={[content.memoryInstruction]} />
        <Field label="覚える種類" lines={[memoryKindsLabel(content.memoryKinds)]} />
        <div className="v2-versions-field">
          <div className="v2-versions-field-label">タグ</div>
          {content.tags.length > 0 ? (
            <div className="v2-versions-tags">
              {content.tags.map((tag) => (
                <span key={tag}>
                  <b>#</b> {tag}
                </span>
              ))}
            </div>
          ) : (
            <div className="v2-versions-field-empty">入っていません</div>
          )}
        </div>
        {content.legacyReconstructed && (
          <p className="v2-versions-legacy-note">
            旧設定から再構成した版です。当時の履歴を完全に復元したものではありません。
          </p>
        )}
      </div>
    </section>
  );
};

const VersionRowList = ({
  versions,
  currentVersionId,
  selectedId,
  expanded,
  onSelect,
  onExpand,
}: {
  versions: VersionsRow[];
  currentVersionId: string | null;
  selectedId: string | null;
  expanded: boolean;
  onSelect: (id: string) => void;
  onExpand: () => void;
}) => {
  const shown = expanded ? versions : versions.slice(0, COLLAPSED_ROWS);
  return (
    <>
      <div role="group" aria-label="前の設定">
        <div className="v2-versions-list">
          {shown.map((row) => {
            const stamp = formatStamp(row.createdAt);
            return (
              <button
                key={row.id}
                type="button"
                aria-pressed={row.id === selectedId}
                aria-label={`${stamp}の設定を見る`}
                className={`v2-versions-row${row.id === selectedId ? " is-selected" : ""}`}
                onClick={() => onSelect(row.id)}
              >
                <span className="v2-versions-row-stamp">{stamp}</span>
                {row.id === currentVersionId && <span className="v2-versions-row-now">いま</span>}
                <span className="v2-versions-row-flex" />
                {row.id === selectedId && (
                  <span className="v2-versions-row-check">
                    <CheckIcon />
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>
      {versions.length > COLLAPSED_ROWS && !expanded && (
        <button type="button" className="v2-versions-more" onClick={onExpand}>
          <span>もっと前を見る</span>
          <ChevronDownIcon />
        </button>
      )}
    </>
  );
};

const FooterBar = ({
  hasOld,
  isCurrentPicked,
  ready,
  failure,
  restoring,
  onRestore,
  onRetry,
}: {
  hasOld: boolean;
  isCurrentPicked: boolean;
  ready: boolean;
  failure: RestoreFailure | null;
  restoring: boolean;
  onRestore: () => void;
  onRetry: () => void;
}) => (
  <div className="v2-versions-bar">
    {!hasOld ? (
      <div className="v2-versions-bar-note">前の設定は、まだありません。</div>
    ) : failure && !failure.reason ? (
      <button type="button" className="v2-versions-primary" disabled={restoring} onClick={onRetry}>
        <span>{restoring ? "戻しています" : "もう一度"}</span>
      </button>
    ) : isCurrentPicked ? (
      <div className="v2-versions-bar-note">いまの設定です。戻す必要はありません。</div>
    ) : (
      <button
        type="button"
        className="v2-versions-primary"
        // 断られた版は何度送っても同じなので、別の版を選ぶまで押せない
        disabled={!ready || failure !== null}
        onClick={onRestore}
      >
        <span>この設定に戻す</span>
      </button>
    )}
  </div>
);

const DetailSkeleton = () => (
  <div className="v2-versions-detail">
    <output aria-label="読み込んでいます">
      <div aria-hidden="true" className="v2-versions-skeleton-detail">
        {[0, 1, 2, 3].map((line) => (
          <span key={line} className="v2-versions-skeleton-line" />
        ))}
      </div>
    </output>
  </div>
);

// 選んだ版の中身の場所。読めなかった版は、一覧を残したままここで知らせる。
const SelectedDetail = ({
  characterId,
  detail,
  row,
  failed,
  onRetry,
}: {
  characterId: string;
  detail: VersionDetail | undefined;
  row: VersionsRow | undefined;
  failed: boolean;
  onRetry: () => void;
}) => {
  if (failed && row) {
    return (
      <div className="v2-versions-detail">
        <h2 className="v2-versions-detail-title">{formatDay(row.createdAt)}の設定</h2>
        <AlertCard
          title={
            <>
              この設定の中身を
              <br />
              読み込めませんでした。
            </>
          }
        >
          <button type="button" className="v2-versions-alert-action" onClick={onRetry}>
            もう一度
          </button>
        </AlertCard>
      </div>
    );
  }
  return detail ? (
    <VersionDetailView characterId={characterId} detail={detail} />
  ) : (
    <DetailSkeleton />
  );
};

const RestoredToast = ({
  characterId,
  draftRemovalFailed,
  onRetryDraftRemoval,
}: {
  characterId: string;
  draftRemovalFailed: boolean;
  onRetryDraftRemoval: () => void;
}) => (
  <output className={`v2-versions-toast${draftRemovalFailed ? " v2-versions-toast-warning" : ""}`}>
    <span className="v2-versions-toast-text">
      {draftRemovalFailed
        ? "前の設定に戻しました。端末の下書きは残っています。"
        : "前の設定に戻しました"}
    </span>
    {draftRemovalFailed ? (
      <button type="button" className="v2-versions-toast-action" onClick={onRetryDraftRemoval}>
        もう一度
      </button>
    ) : (
      <Link
        to="/chat/$id"
        params={{ id: characterId }}
        search={{ newChat: crypto.randomUUID() }}
        className="v2-versions-toast-action"
      >
        新しい会話を始める
      </Link>
    )}
  </output>
);

const RestoreSheet = ({
  detail,
  restoring,
  conflicted,
  onCancel,
  onConfirm,
}: {
  detail: VersionDetail;
  restoring: boolean;
  conflicted: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) => (
  <ConfirmSheet
    title={`${formatDay(detail.createdAt)}の設定に戻しますか？`}
    busy={restoring}
    onDismiss={onCancel}
    actions={
      <>
        <button type="button" className="v2-confirm-cancel" disabled={restoring} onClick={onCancel}>
          やめる
        </button>
        <button
          type="button"
          className="v2-confirm-keep v2-versions-sheet-confirm"
          disabled={restoring}
          onClick={onConfirm}
        >
          {restoring ? "戻しています" : "戻す"}
        </button>
      </>
    }
  >
    <p className="v2-confirm-body">
      保存していない変更は消えます。
      <br />
      これまでの会話はそのままです。
    </p>
    {conflicted && (
      <output className="v2-versions-sheet-warning">
        別の画面で変更がありました。最新の内容を読み直しました。戻すかどうか、もう一度確かめてください。
      </output>
    )}
  </ConfirmSheet>
);

// 選んだ版の中身を版ごとの口から読む。現行・未選択・読み済み・失敗済みは読まない。
const useVersionDetail = (
  characterId: string,
  selectedId: string | null,
  currentVersionId: string | null,
) => {
  const [details, setDetails] = useState<Record<string, VersionDetail>>({});
  const [detailErrors, setDetailErrors] = useState<Record<string, "error" | "notfound">>({});
  const requestRef = useRef(0);

  useEffect(() => {
    if (
      !selectedId ||
      selectedId === currentVersionId ||
      details[selectedId] ||
      detailErrors[selectedId]
    ) {
      return;
    }
    const requestId = ++requestRef.current;
    void requestCharacter(
      `${characterPath(characterId)}/versions/${encodeURIComponent(selectedId)}`,
      versionDetailSchema,
    )
      .then((result) => {
        if (requestRef.current !== requestId) return;
        setDetails((prev) => ({ ...prev, [selectedId]: result }));
      })
      .catch((cause) => {
        if (requestRef.current !== requestId) return;
        setDetailErrors((prev) => ({
          ...prev,
          [selectedId]:
            cause instanceof CharacterRequestError && cause.status === 404 ? "notfound" : "error",
        }));
      });
  }, [selectedId, currentVersionId, characterId, details, detailErrors]);

  const retry = () => {
    if (!selectedId) return;
    // 失敗印を外すと読みの効果がもう一度走る。
    setDetailErrors((prev) => {
      const next = { ...prev };
      delete next[selectedId];
      return next;
    });
  };

  return {
    detail: selectedId ? details[selectedId] : undefined,
    detailFailure: selectedId ? detailErrors[selectedId] : undefined,
    retry,
  };
};

type ServerPointer = { revision: number; currentVersionId: string | null };

// reason があるのは、送り直しても通らない断られ方。
type RestoreFailure = { reason?: string };

// 顔の画像が無い時も 409 で返るので、版の食い違いとは code で見分ける。
const rejectionReason = (cause: unknown): string | undefined =>
  cause instanceof CharacterRequestError &&
  (cause.status === 422 || cause.code === "avatar_missing")
    ? cause.message
    : undefined;

// 「この設定に戻す」の実行。409 は接続失敗ではなく revision の衝突なので、
// 最新の revision / 現行版を読み直してから同じ確かめシートでやり直させる。
const useRestore = ({
  character,
  detail,
  serverPointer,
  setServerPointer,
  onRestored,
  onFailed,
  onConflict,
}: {
  character: VersionsCharacter;
  detail: VersionDetail | undefined;
  serverPointer: ServerPointer | null;
  setServerPointer: (pointer: ServerPointer) => void;
  onRestored: (versionId: string) => void;
  onFailed: () => void;
  onConflict: () => void;
}) => {
  const router = useRouter();
  const [restoring, setRestoring] = useState(false);
  const [failure, setFailure] = useState<RestoreFailure | null>(null);
  const [restored, setRestored] = useState(false);
  const [conflicted, setConflicted] = useState(false);
  const [draftRemovalFailed, setDraftRemovalFailed] = useState(false);

  const expectedRevision =
    serverPointer && serverPointer.revision > character.revision
      ? serverPointer.revision
      : character.revision;

  const invalidateVersions = () =>
    router.invalidate({
      filter: (match) => match.routeId === "/characters/$id_/versions",
    });

  const clearDraft = () => {
    try {
      localStorage.removeItem(characterDraftKey(character.ownerUserId, character.id));
      setDraftRemovalFailed(false);
    } catch {
      // 復元自体は成立している。失敗を成功と混ぜず、削除だけやり直せる状態として出す。
      setDraftRemovalFailed(true);
    }
  };

  const refreshVersionsCache = async () => {
    try {
      await invalidateVersions();
    } catch {
      // 画面の正は直前の server 応答へ置いた。cache の再読込だけでは操作結果を反転させない。
    }
  };

  const refreshAfterConflict = async () => {
    const latest = await requestCharacter(characterPath(character.id), characterDetailSchema);
    setServerPointer({
      revision: latest.revision,
      currentVersionId: latest.currentVersionId,
    });
    await refreshVersionsCache();
  };

  const finishRestore = async (saved: z.infer<typeof restoredSchema>) => {
    setServerPointer({ revision: saved.revision, currentVersionId: saved.versionId });
    clearDraft();
    // 手で設定した始まり方は画面が覚えているので、捨てないと前の版の場面が残る
    forgetOpenings(character.id);
    // 失敗 → もう一度 → 成功、で失敗形が残らんよう成功側でも戻す。
    setFailure(null);
    setRestored(true);
    // 板「戻したあと」は選びが新しい現行（いま）に移る。
    onRestored(saved.versionId);
    await refreshVersionsCache();
  };

  const restore = async () => {
    if (!detail || restoring) return;
    setRestoring(true);
    setConflicted(false);
    // 前に成功した知らせを残すと、今回の失敗の知らせと並んでしまう
    setRestored(false);
    try {
      const saved = await requestCharacter(
        `${characterPath(character.id)}/restore`,
        restoredSchema,
        {
          method: "POST",
          body: JSON.stringify({ versionId: detail.id, expectedRevision }),
        },
      );
      await finishRestore(saved);
    } catch (cause) {
      // 応答が届かなくても、409 でも、サーバの版は変わっているかもしれない
      forgetOpenings(character.id);
      const reason = rejectionReason(cause);
      if (reason || !(cause instanceof CharacterRequestError) || cause.status !== 409) {
        setFailure({ reason });
        onFailed();
      } else {
        setConflicted(true);
        try {
          await refreshAfterConflict();
          // 失敗形からのやり直しが 409 へ変わった時は、最新値の確認へ戻せるようにする。
          setFailure(null);
          onConflict();
        } catch {
          setConflicted(false);
          setFailure({});
          onFailed();
        }
      }
    } finally {
      setRestoring(false);
    }
  };

  return {
    restore,
    restoring,
    failure,
    clearFailure: () => setFailure(null),
    restored,
    conflicted,
    clearConflict: () => setConflicted(false),
    draftRemovalFailed,
    retryDraftRemoval: clearDraft,
    serverPointer,
  };
};

export const VersionsScreen = ({
  character,
  currentVersionId,
  versions,
}: {
  character: VersionsCharacter;
  currentVersionId: string | null;
  versions: VersionsRow[];
}) => {
  const [serverPointer, setServerPointer] = useState<ServerPointer | null>(null);
  const effectiveCurrentVersionId =
    serverPointer && serverPointer.revision >= character.revision
      ? serverPointer.currentVersionId
      : currentVersionId;
  // いま（現行）を選んだ時は中身を出さん（板「いまの設定を選んでいる時」）。
  const firstOld = versions.find((row) => row.id !== effectiveCurrentVersionId) ?? null;
  const [selectedId, setSelectedId] = useState<string | null>(firstOld?.id ?? null);
  const [expanded, setExpanded] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const {
    detail,
    detailFailure,
    retry: retryDetail,
  } = useVersionDetail(character.id, selectedId, effectiveCurrentVersionId);
  const {
    restore,
    restoring,
    failure,
    clearFailure,
    restored,
    conflicted,
    clearConflict,
    draftRemovalFailed,
    retryDraftRemoval,
  } = useRestore({
    character,
    detail,
    serverPointer,
    setServerPointer,
    onRestored: (versionId) => {
      setConfirmOpen(false);
      setSelectedId(versionId);
    },
    onFailed: () => setConfirmOpen(false),
    onConflict: () => setConfirmOpen(true),
  });
  const hasOld = firstOld !== null;

  if (detailFailure === "notfound") {
    return <VersionsNotFoundState characterId={character.id} />;
  }
  return (
    <VersionsBody
      character={character}
      currentVersionId={effectiveCurrentVersionId}
      versions={versions}
      selectedId={selectedId}
      expanded={expanded}
      hasOld={hasOld}
      detail={detail}
      detailFailed={detailFailure === "error"}
      onRetryDetail={retryDetail}
      failure={failure}
      restoring={restoring}
      restored={restored}
      conflicted={conflicted}
      draftRemovalFailed={draftRemovalFailed}
      confirmOpen={confirmOpen}
      onSelect={(id) => {
        // 送り直しの間に選び替えると、後から出る「もう一度」が確かめ無しで別の版を戻してしまう
        if (restoring) return;
        // 失敗の表示を残したまま別の版を選ぶと、「もう一度」が違う版を戻してしまう
        clearFailure();
        setSelectedId(id);
      }}
      onExpand={() => setExpanded(true)}
      onConfirmOpen={() => setConfirmOpen(true)}
      onConfirmClose={() => {
        setConfirmOpen(false);
        clearConflict();
      }}
      onConfirm={() => void restore()}
      onRetryDraftRemoval={retryDraftRemoval}
    />
  );
};

const VersionsBody = ({
  character,
  currentVersionId,
  versions,
  selectedId,
  expanded,
  hasOld,
  detail,
  detailFailed,
  onRetryDetail,
  failure,
  restoring,
  restored,
  conflicted,
  draftRemovalFailed,
  confirmOpen,
  onSelect,
  onExpand,
  onConfirmOpen,
  onConfirmClose,
  onConfirm,
  onRetryDraftRemoval,
}: {
  character: VersionsCharacter;
  currentVersionId: string | null;
  versions: VersionsRow[];
  selectedId: string | null;
  expanded: boolean;
  hasOld: boolean;
  detail: VersionDetail | undefined;
  detailFailed: boolean;
  onRetryDetail: () => void;
  failure: RestoreFailure | null;
  restoring: boolean;
  restored: boolean;
  conflicted: boolean;
  draftRemovalFailed: boolean;
  confirmOpen: boolean;
  onSelect: (id: string) => void;
  onExpand: () => void;
  onConfirmOpen: () => void;
  onConfirmClose: () => void;
  onConfirm: () => void;
  onRetryDraftRemoval: () => void;
}) => {
  const showDetail = hasOld && selectedId !== null && selectedId !== currentVersionId;
  return (
    <div className="v2-versions-page">
      <Header characterId={character.id} />
      <div className="v2-versions-body">
        <Note />
        <div aria-hidden="true" className="v2-versions-gap-12" />
        <VersionRowList
          versions={versions}
          currentVersionId={currentVersionId}
          selectedId={selectedId}
          expanded={expanded}
          onSelect={onSelect}
          onExpand={onExpand}
        />
        {failure && (
          <AlertCard
            title="前の設定に戻せませんでした。"
            sub={failure.reason ?? "いまの設定は残っています。"}
          />
        )}
        {showDetail && (
          <>
            <div aria-hidden="true" className="v2-versions-gap-24" />
            <SelectedDetail
              characterId={character.id}
              detail={detail}
              row={versions.find((item) => item.id === selectedId)}
              failed={detailFailed}
              onRetry={onRetryDetail}
            />
          </>
        )}
        <div aria-hidden="true" className="v2-versions-gap-24" />
      </div>

      <FooterBar
        hasOld={hasOld}
        isCurrentPicked={!selectedId || selectedId === currentVersionId}
        ready={Boolean(detail)}
        failure={failure}
        restoring={restoring}
        onRestore={onConfirmOpen}
        onRetry={onConfirm}
      />

      {restored && (
        <RestoredToast
          characterId={character.id}
          draftRemovalFailed={draftRemovalFailed}
          onRetryDraftRemoval={onRetryDraftRemoval}
        />
      )}

      {confirmOpen && detail && (
        <RestoreSheet
          detail={detail}
          restoring={restoring}
          conflicted={conflicted}
          onCancel={onConfirmClose}
          onConfirm={onConfirm}
        />
      )}
    </div>
  );
};
