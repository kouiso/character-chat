import { useEffect, useState } from "react";

import { Link, useNavigate, useRouter, useRouterState } from "@tanstack/react-router";

import { characterDraftKey } from "../lib/character-draft";
import {
  characterDetailSchema,
  characterPath,
  characterVersionsSchema,
  CharacterRequestError,
  createIdHeaders,
  requestCharacter,
  savedCharacterSchema,
  type CharacterDetail,
} from "../lib/character-editor";
import { showToast } from "../lib/toast";

import { EditorCard } from "./character-field";
import { CharacterForm } from "./character-form";
import { CharacterLoreSection } from "./character-lore-section";
import { ConfirmSheet, UnsavedConfirmSheet } from "./confirm-sheet";
import { BackIcon } from "./screen-state";
import { forgetOpenings } from "./start-sheet";
import { useUnsavedGuard } from "./use-unsaved-guard";

import type { CharacterContent } from "@v2/db/character-version";

import "./character-editor.css";

type Loaded =
  | { kind: "loading" }
  | { kind: "failed" }
  | { kind: "missing" }
  | { kind: "ready"; detail: CharacterDetail | null };

const readDetail = (characterId: string, signal?: AbortSignal) =>
  requestCharacter(characterPath(characterId), characterDetailSchema, { signal });

// 編集対象の読み。作る側（characterId なし）は読まない。
const useCharacterDetail = (characterId: string | undefined) => {
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<Loaded>(
    characterId ? { kind: "loading" } : { kind: "ready", detail: null },
  );

  useEffect(() => {
    if (!characterId) return;
    const controller = new AbortController();
    setLoaded({ kind: "loading" });
    readDetail(characterId, controller.signal).then(
      (detail) => !controller.signal.aborted && setLoaded({ kind: "ready", detail }),
      (cause: unknown) => {
        if (controller.signal.aborted) return;
        const missing = cause instanceof CharacterRequestError && cause.status === 404;
        setLoaded({ kind: missing ? "missing" : "failed" });
      },
    );
    return () => controller.abort();
  }, [characterId, attempt]);

  return {
    loaded,
    retry: () => setAttempt((value) => value + 1),
    replace: (detail: CharacterDetail) => setLoaded({ kind: "ready", detail }),
  };
};

// 作る・直すの保存先だけを畳む。本文の形は POST（作成）と PUT（revision 付き）で違う。
const saveCharacter = (
  characterId: string | undefined,
  content: CharacterContent,
  expectedRevision: number,
  createId: string,
) =>
  requestCharacter(
    characterId ? characterPath(characterId) : "/api/characters",
    savedCharacterSchema,
    {
      method: characterId ? "PUT" : "POST",
      ...(characterId ? {} : { headers: createIdHeaders(createId) }),
      body: JSON.stringify(characterId ? { content, expectedRevision } : content),
    },
  );

const versionDay = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  month: "long",
  day: "numeric",
});

// 「前の設定」の行の日付。読めなくても行は使えるので、失敗は黙って日付を省く。
const LastVersionDay = ({ characterId }: { characterId: string }) => {
  const [createdAt, setCreatedAt] = useState<number | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    requestCharacter(`${characterPath(characterId)}/versions`, characterVersionsSchema, {
      signal: controller.signal,
    }).then(
      ({ versions }) => {
        if (controller.signal.aborted || versions.length === 0) return;
        setCreatedAt(Math.max(...versions.map((version) => version.createdAt)));
      },
      () => undefined,
    );
    return () => controller.abort();
  }, [characterId]);
  return createdAt === null ? null : <span>{versionDay.format(createdAt)}</span>;
};

const EditLinks = ({
  characterId,
  onReload,
  children,
}: {
  characterId: string;
  onReload: () => void;
  children?: React.ReactNode;
}) => (
  <div className="v2-edit-other">
    <Link to="/chat/$id/documents" params={{ id: characterId }} className="v2-edit-row">
      資料
    </Link>
    <Link to="/characters/$id/voice" params={{ id: characterId }} className="v2-edit-row">
      声
    </Link>
    <span className="v2-edit-row">
      <Link to="/characters/$id/versions" params={{ id: characterId }}>
        前の設定
      </Link>
      <LastVersionDay characterId={characterId} />
    </span>
    <button type="button" className="v2-edit-row" onClick={onReload}>
      変更を捨てて読み直す
    </button>
    <CharacterLoreSection characterId={characterId} />
    {children}
  </div>
);

const DiscardDraft = ({ draftKey, onDone }: { draftKey: string; onDone: () => void }) => {
  const [asking, setAsking] = useState(false);
  const [failed, setFailed] = useState(false);
  const remove = () => {
    try {
      localStorage.removeItem(draftKey);
    } catch {
      setFailed(true);
      return;
    }
    setAsking(false);
    onDone();
  };
  return (
    <div className="v2-edit-other">
      <button type="button" className="v2-edit-row" onClick={() => setAsking(true)}>
        つくりかけを削除
      </button>
      {asking && (
        <ConfirmSheet
          title="つくりかけを削除しますか？"
          onDismiss={() => setAsking(false)}
          actions={
            <>
              <button type="button" className="v2-confirm-discard" onClick={() => setAsking(false)}>
                やめる
              </button>
              <button type="button" className="v2-confirm-keep" onClick={remove}>
                {failed ? "もう一度" : "削除する"}
              </button>
            </>
          }
        >
          <p className="v2-confirm-body">
            ここまでに入れた内容が消えます。
            <br />
            元に戻せません。
          </p>
          {failed && (
            <EditorCard
              title="つくりかけを削除できませんでした。"
              note="つくりかけは残っています。"
            />
          )}
        </ConfirmSheet>
      )}
    </div>
  );
};

type Reload = "closed" | "asking" | "reading" | "failed";

const ReloadSheet = ({
  state,
  onCancel,
  onConfirm,
}: {
  state: Exclude<Reload, "closed">;
  onCancel: () => void;
  onConfirm: () => void;
}) => (
  <ConfirmSheet
    title="変更を捨てて読み直しますか？"
    busy={state === "reading"}
    onDismiss={onCancel}
    actions={
      <>
        <button
          type="button"
          className="v2-confirm-discard"
          onClick={onConfirm}
          disabled={state === "reading"}
        >
          {state === "reading" && "読み直しています"}
          {state === "asking" && "捨てて読み直す"}
          {state === "failed" && "もう一度"}
        </button>
        {/* 読み直しは届いた時に入力を置き換えるので、待つ間は打ちに戻らせない */}
        <button
          type="button"
          className="v2-confirm-keep v2-edit-reload-back"
          onClick={onCancel}
          disabled={state === "reading"}
        >
          編集に戻る
        </button>
      </>
    }
  >
    <p className="v2-confirm-body">保存していない変更が消えます。</p>
    {state === "failed" && (
      <EditorCard title="設定を読み直せませんでした。" note="入れた内容は残っています。" />
    )}
  </ConfirmSheet>
);

const LeaveGuard = ({ dirty, draftKey }: { dirty: boolean; draftKey: string }) => {
  const { blocker } = useUnsavedGuard(dirty);
  if (blocker.status !== "blocked") return null;
  return (
    <UnsavedConfirmSheet
      onKeep={blocker.reset}
      onDiscard={() => {
        try {
          localStorage.removeItem(draftKey);
        } catch {
          // 端末保存が使えない時は、下書きも残っていない
        }
        blocker.proceed();
      }}
    />
  );
};

// プロフィールから来た時は履歴で戻る。置き換えると同じプロフィールが 2 つ並び、次の「戻る」が空振りする
const EditorBack = ({ characterId }: { characterId: string }) => {
  const router = useRouter();
  const fromProfile = useRouterState({
    select: (state) => state.location.state.fromProfile === true,
  });
  return (
    <Link
      to="/characters/$id"
      params={{ id: characterId }}
      replace
      aria-label="戻る"
      onClick={(event) => {
        if (!fromProfile) return;
        event.preventDefault();
        router.history.back();
      }}
    >
      <BackIcon />
    </Link>
  );
};

const EditorHeader = ({ characterId }: { characterId?: string }) => (
  <header className="v2-edit-header">
    {characterId ? (
      <EditorBack characterId={characterId} />
    ) : (
      <Link to="/characters/create" aria-label="戻る">
        <BackIcon />
      </Link>
    )}
    <h1>{characterId ? "キャラの編集" : "新しい子をつくる"}</h1>
  </header>
);

const LoadState = ({
  kind,
  onRetry,
}: {
  kind: "loading" | "failed" | "missing";
  onRetry: () => void;
}) => {
  if (kind === "loading") {
    return <div className="v2-edit-skeleton" role="status" aria-label="読み込んでいます" />;
  }
  if (kind === "missing") {
    return (
      <>
        <EditorCard title="この子は、もういません。" />
        <Link to="/create" className="v2-edit-save">
          つくるへ戻る
        </Link>
      </>
    );
  }
  return (
    <>
      <EditorCard title="キャラを読み込めませんでした。" />
      <button type="button" className="v2-edit-save" onClick={onRetry}>
        もう一度
      </button>
    </>
  );
};

// 保存の後の扱いは、作る時と直す時で違う。
const useSaveCharacter =
  (characterId: string | undefined, onSaved: (id: string) => Promise<void>) =>
  async (content: CharacterContent, expectedRevision: number, createId: string) => {
    const saved = await saveCharacter(characterId, content, expectedRevision, createId);
    if (!characterId) {
      await onSaved(saved.id);
      return saved.revision;
    }
    forgetOpenings(characterId);
    showToast({
      text: "保存しました",
      action: { label: "新しい会話を始める", run: () => void onSaved(saved.id) },
    });
    return saved.revision;
  };

const OtherRows = ({
  characterId,
  draftKey,
  onReload,
  children,
}: {
  characterId?: string;
  draftKey: string;
  onReload: () => void;
  children?: React.ReactNode;
}) => {
  const navigate = useNavigate();
  return characterId ? (
    <EditLinks characterId={characterId} onReload={onReload}>
      {children}
    </EditLinks>
  ) : (
    <DiscardDraft draftKey={draftKey} onDone={() => void navigate({ to: "/characters/create" })} />
  );
};

export const CharacterEditor = ({
  characterId,
  initialName,
  ownerUserId,
  copied = false,
  otherRows,
  onSaved,
}: {
  characterId?: string;
  initialName?: string;
  ownerUserId: string;
  // 公開の子を自分用にコピーして着いた直後
  copied?: boolean;
  // 「その他」の節の末尾に足す行。公開の切り替えは編集の道だけが持つ
  otherRows?: React.ReactNode;
  // 作った時はすぐ、直した時は「新しい会話を始める」を押した時に呼ぶ
  onSaved: (id: string) => Promise<void>;
}) => {
  const [formKey, setFormKey] = useState(0);
  const [reload, setReload] = useState<Reload>("closed");
  const [dirty, setDirty] = useState(false);
  const draftKey = characterDraftKey(ownerUserId, characterId);
  const { loaded, retry, replace } = useCharacterDetail(characterId);
  const ready = loaded.kind === "ready";

  useEffect(() => {
    if (copied && ready) showToast({ text: "自分用にコピーしました" });
  }, [copied, ready]);

  const save = useSaveCharacter(characterId, onSaved);

  const confirmReload = async () => {
    if (!characterId) return;
    setReload("reading");
    try {
      const detail = await readDetail(characterId);
      localStorage.removeItem(draftKey);
      replace(detail);
      setDirty(false);
      setFormKey((value) => value + 1);
      setReload("closed");
    } catch {
      setReload("failed");
    }
  };

  const detail = loaded.kind === "ready" ? loaded.detail : null;

  return (
    <div className="v2-edit">
      <EditorHeader characterId={characterId} />
      {loaded.kind !== "ready" ? (
        <LoadState kind={loaded.kind} onRetry={retry} />
      ) : (
        <CharacterForm
          key={`${characterId ?? "new"}:${formKey}`}
          initial={detail?.content}
          initialName={initialName}
          revision={detail?.revision ?? 0}
          draftKey={draftKey}
          characterId={characterId}
          onSubmit={save}
          onReload={() => setReload("asking")}
          onDirtyChange={setDirty}
          other={
            <OtherRows
              characterId={characterId}
              draftKey={draftKey}
              onReload={() => setReload("asking")}
            >
              {otherRows}
            </OtherRows>
          }
        />
      )}
      {/* 新しい子の入力は「つくりかけ」として残るので、移る時に聞くのは直す時だけ */}
      {characterId && <LeaveGuard dirty={dirty} draftKey={draftKey} />}
      {reload !== "closed" && (
        <ReloadSheet
          state={reload}
          onCancel={() => setReload("closed")}
          onConfirm={() => void confirmReload()}
        />
      )}
    </div>
  );
};
