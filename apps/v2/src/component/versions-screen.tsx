// 版の履歴（板 Versions「前の設定 見て戻す」）。キャラの編集の「前の設定」から入る画面。
// 版を選ぶとその時点の中身を読み、現行でなければ「この設定に戻す」で戻せる。
// 戻すのは新しい版を積むのではなく「いま」の指し先をその版へ戻す
// （restoreCharacterVersion が currentVersionId を差し替えるだけ。会話は始めた時の版のまま動く）。
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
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

const formatStamp = (time: number): string => {
  const d = new Date(time);
  return `${d.getMonth() + 1}月${d.getDate()}日 ${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
};

// 板では一覧行だけ時分つきで、見出し・確かめ文・顔の代替は日付だけ。
const formatDay = (time: number): string => {
  const d = new Date(time);
  return `${d.getMonth() + 1}月${d.getDate()}日`;
};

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

// 失敗の全面形（板: alert カード＋下の帯のボタン）。
const FailurePage = ({
  characterId,
  title,
  sub,
  action,
}: {
  characterId: string;
  title: string;
  sub?: string;
  // onClick が無ければ編集へ戻るリンクにする
  action: { label: string; onClick?: () => void };
}) => (
  <div className="v2-versions-page">
    <Header characterId={characterId} />
    <div className="v2-versions-body">
      <div role="alert" className="v2-versions-alert">
        <span className="v2-versions-alert-icon">
          <AlertIcon />
        </span>
        <span className="v2-versions-alert-text">
          <span>{title}</span>
          {sub && <span className="v2-versions-alert-sub">{sub}</span>}
        </span>
      </div>
    </div>
    <div className="v2-versions-bar">
      {action.onClick ? (
        <button type="button" className="v2-versions-primary" onClick={action.onClick}>
          <span>{action.label}</span>
        </button>
      ) : (
        <EditLink characterId={characterId} className="v2-versions-primary">
          <span>{action.label}</span>
        </EditLink>
      )}
    </div>
  </div>
);

export const VersionsLoadingState = ({ characterId }: { characterId: string }) => (
  <div className="v2-versions-page">
    <Header characterId={characterId} />
    <div className="v2-versions-body" aria-busy="true">
      <Note />
      <output aria-label="読み込んでいます">
        <div className="v2-versions-skeleton-card" aria-hidden="true" />
        <div className="v2-versions-skeleton-detail" aria-hidden="true">
          {[0, 1, 2, 3].map((line) => (
            <span key={line} className="v2-versions-skeleton-line" />
          ))}
        </div>
      </output>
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
  <FailurePage
    characterId={characterId}
    title="前の設定を読み込めませんでした。"
    action={{ label: "もう一度", onClick: onRetry }}
  />
);

export const VersionsNotFoundState = ({ characterId }: { characterId: string }) => (
  <FailurePage
    characterId={characterId}
    title="この設定が見つかりませんでした。"
    action={{ label: "編集に戻る" }}
  />
);

const Field = ({ label, children }: { label: string; children?: string | null }) => (
  <div className="v2-versions-field">
    <div className="v2-versions-field-label">{label}</div>
    <div className={children ? "v2-versions-field-value" : "v2-versions-field-empty"}>
      {children ? children : "入っていません"}
    </div>
  </div>
);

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
    <section className="v2-versions-detail" aria-label={`${formatDay(detail.createdAt)}の設定`}>
      <h2 className="v2-versions-detail-title">{formatDay(detail.createdAt)}の設定</h2>
      <div className="v2-versions-fields">
        <div className="v2-versions-field">
          <div className="v2-versions-field-label">顔</div>
          <div className="v2-versions-face">
            <VersionAvatar key={detail.id} characterId={characterId} detail={detail} />
          </div>
        </div>
        <Field label="名前">{content.name}</Field>
        <Field label="ひとこと">{content.bio}</Field>
        {/* 紹介・始まり方・絵の見た目は板にだけある欄で、いまの設定スキーマには無い。
            欄だけ板どおりに残し「入っていません」と出す。 */}
        <Field label="紹介">{null}</Field>
        <Field label="性格">{content.personality}</Field>
        <Field label="話し方">{content.speechStyle}</Field>
        <Field label="はじまりのひとこと">{content.greeting}</Field>
        <Field label="始まり方">{null}</Field>
        <Field label="プロローグ">{content.prologue}</Field>
        <Field label="外見">{content.appearance}</Field>
        <Field label="絵の見た目">{null}</Field>
        <Field label="背景">{content.background}</Field>
        <Field label="世界設定">{content.worldSetting}</Field>
        <Field label="秘めた面">{content.privateNotes}</Field>
        <Field label="あなたの呼び方">{content.userCallName}</Field>
        <Field label="あなたとの関係性">{content.userRelationship}</Field>
        <Field label="何を覚えるか">{content.memoryInstruction}</Field>
        <Field label="覚える種類">{memoryKindsLabel(content.memoryKinds)}</Field>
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
          もっと前を見る
        </button>
      )}
    </>
  );
};

const FooterBar = ({
  hasOld,
  isCurrentPicked,
  ready,
  onRestore,
}: {
  hasOld: boolean;
  isCurrentPicked: boolean;
  ready: boolean;
  onRestore: () => void;
}) => (
  <div className="v2-versions-bar">
    {!hasOld ? (
      <div className="v2-versions-bar-note">前の設定は、まだありません。</div>
    ) : isCurrentPicked ? (
      <div className="v2-versions-bar-note">いまの設定です。戻す必要はありません。</div>
    ) : (
      <button type="button" className="v2-versions-primary" disabled={!ready} onClick={onRestore}>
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

// シート内は二つのボタンだけ。端で折り返すことで、背景へ focus が抜けない。
const trapRestoreSheetFocus = (event: KeyboardEvent<HTMLDialogElement>) => {
  if (event.key !== "Tab") return;
  const buttons = Array.from(
    event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"),
  );
  const first = buttons[0];
  const last = buttons.at(-1);
  if (!first || !last) return;
  const active = document.activeElement;
  if (event.shiftKey && (active === first || !event.currentTarget.contains(active))) {
    event.preventDefault();
    last.focus();
    return;
  }
  if (!event.shiftKey && (active === last || !event.currentTarget.contains(active))) {
    event.preventDefault();
    first.focus();
  }
};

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
}) => {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (typeof dialog.showModal === "function") {
      if (!dialog.open) dialog.showModal();
    } else {
      // jsdom は dialog の開閉を持たない。実ブラウザでは showModal が modal・inert・focus 復帰を担う。
      dialog.open = true;
    }
    cancelRef.current?.focus();
    return () => {
      if (typeof dialog.close === "function" && dialog.open) dialog.close();
      const previous = previousFocusRef.current;
      if (previous?.isConnected) previous.focus();
    };
  }, []);

  return (
    <dialog
      ref={dialogRef}
      role="alertdialog"
      aria-labelledby="v2-versions-confirm-title"
      className="v2-versions-sheet"
      onCancel={(event) => {
        event.preventDefault();
        if (!restoring) onCancel();
      }}
      onKeyDown={trapRestoreSheetFocus}
    >
      <div aria-hidden="true" className="v2-versions-sheet-grabber" />
      <h2 id="v2-versions-confirm-title" className="v2-versions-sheet-title">
        {formatDay(detail.createdAt)}の設定に戻しますか？
      </h2>
      <div className="v2-versions-sheet-text">
        保存していない変更は消えます。
        <br />
        これまでの会話はそのままです。
      </div>
      {conflicted && (
        <output className="v2-versions-sheet-warning">
          別の画面で変更がありました。最新の内容を読み直しました。戻すかどうか、もう一度確かめてください。
        </output>
      )}
      <div className="v2-versions-sheet-actions">
        <button
          ref={cancelRef}
          type="button"
          className="v2-versions-sheet-cancel"
          disabled={restoring}
          onClick={onCancel}
        >
          やめる
        </button>
        <button
          type="button"
          className="v2-versions-primary"
          disabled={restoring}
          onClick={onConfirm}
        >
          <span>{restoring ? "戻しています" : "戻す"}</span>
        </button>
      </div>
    </dialog>
  );
};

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

// 「この設定に戻す」の実行。409 は接続失敗ではなく revision の衝突なので、
// 最新の revision / 現行版を読み直してから同じ確かめシートでやり直させる。
const useRestore = ({
  character,
  detail,
  serverPointer,
  setServerPointer,
  onRestored,
}: {
  character: VersionsCharacter;
  detail: VersionDetail | undefined;
  serverPointer: ServerPointer | null;
  setServerPointer: (pointer: ServerPointer) => void;
  onRestored: (versionId: string) => void;
}) => {
  const router = useRouter();
  const [restoring, setRestoring] = useState(false);
  const [restoreFailed, setRestoreFailed] = useState(false);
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
    // 手で設定した始まり方は画面が覚えているので、捨てないと前の版の場面が残る
    forgetOpenings(character.id);
    setServerPointer({ revision: saved.revision, currentVersionId: saved.versionId });
    clearDraft();
    // 失敗 → もう一度 → 成功、で失敗形が残らんよう成功側でも戻す。
    setRestoreFailed(false);
    setRestored(true);
    // 板「戻したあと」は選びが新しい現行（いま）に移る。
    onRestored(saved.versionId);
    await refreshVersionsCache();
  };

  const restore = async () => {
    if (!detail || restoring) return;
    setRestoring(true);
    setConflicted(false);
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
      if (!(cause instanceof CharacterRequestError) || cause.status !== 409) {
        setRestoreFailed(true);
      } else {
        setConflicted(true);
        try {
          await refreshAfterConflict();
          // 失敗形からのやり直しが 409 へ変わった時は、最新値の確認へ戻せるようにする。
          setRestoreFailed(false);
        } catch {
          setConflicted(false);
          setRestoreFailed(true);
        }
      }
    } finally {
      setRestoring(false);
    }
  };

  return {
    restore,
    restoring,
    restoreFailed,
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
    restoreFailed,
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
  });
  const hasOld = firstOld !== null;

  if (restoreFailed) {
    return (
      <FailurePage
        characterId={character.id}
        title="前の設定に戻せませんでした。"
        sub="いまの設定は残っています。"
        action={{ label: "もう一度", onClick: () => void restore() }}
      />
    );
  }
  if (detailFailure === "notfound") {
    return <VersionsNotFoundState characterId={character.id} />;
  }
  if (detailFailure === "error") {
    return (
      <FailurePage
        characterId={character.id}
        title="この設定の中身を読み込めませんでした。"
        action={{ label: "もう一度", onClick: retryDetail }}
      />
    );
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
      restoring={restoring}
      restored={restored}
      conflicted={conflicted}
      draftRemovalFailed={draftRemovalFailed}
      confirmOpen={confirmOpen}
      onSelect={setSelectedId}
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
        {showDetail && (
          <>
            <div aria-hidden="true" className="v2-versions-gap-24" />
            {detail ? (
              <VersionDetailView characterId={character.id} detail={detail} />
            ) : (
              <DetailSkeleton />
            )}
          </>
        )}
        <div aria-hidden="true" className="v2-versions-gap-24" />
      </div>

      <FooterBar
        hasOld={hasOld}
        isCurrentPicked={!selectedId || selectedId === currentVersionId}
        ready={Boolean(detail)}
        onRestore={onConfirmOpen}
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
