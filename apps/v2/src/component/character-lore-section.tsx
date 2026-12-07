import { useEffect, useId, useRef, useState } from "react";

import { LORE_CONTENT_MAX, LORE_ENTRY_LIMIT, LORE_KEYWORD_MAX } from "@v2/db/lore-limits";

import {
  createLoreEntry,
  deleteLoreEntry,
  listLoreEntries,
  LoreRequestError,
  updateLoreEntry,
  type LoreEntry,
} from "../lib/lore";

import "./character-lore-section.css";

type LoadState = "idle" | "loading" | "ready" | "error";
type FormState =
  | { type: "add"; keyword: string; content: string; keywordDirty: boolean; contentDirty: boolean }
  | {
      type: "edit";
      entry: LoreEntry;
      keyword: string;
      content: string;
      keywordDirty: boolean;
      contentDirty: boolean;
    }
  | null;

const inputError = (keyword: string, content: string): string | null => {
  const trimmedKeyword = keyword.trim();
  const trimmedContent = content.trim();
  if (!trimmedKeyword || !trimmedContent) return "登録語と本文を入力してください。";
  if (trimmedKeyword.length > LORE_KEYWORD_MAX)
    return `登録語は${LORE_KEYWORD_MAX}文字以内で入力してください。`;
  if (trimmedContent.length > LORE_CONTENT_MAX)
    return `本文は${LORE_CONTENT_MAX}文字以内で入力してください。`;
  return null;
};

const loreCodeText = {
  duplicate_keyword: () => "同じ登録語の資料があります。別の語に変えてください。",
  invalid: () =>
    `登録語は1〜${LORE_KEYWORD_MAX}文字、本文は1〜${LORE_CONTENT_MAX}文字で入力してください。`,
  limit_reached: () =>
    `資料は${LORE_ENTRY_LIMIT}件までです。不要な資料を消してから足してください。`,
  not_found: () => "資料が見つかりませんでした。最新の内容を読み直してください。",
  conflict: () => "別の場所で内容が変わっています。最新の内容を読み直してください。",
} as const;

const requestErrorText = (error: unknown, action: "load" | "save" | "delete"): string => {
  if (error instanceof LoreRequestError) {
    if (error.offline || error.status === 0) {
      return "接続できませんでした。接続を確認して再試行してください。";
    }
    if (error.code) return loreCodeText[error.code]();
  }
  if (action === "load") return "資料を読めませんでした。接続を確認して再試行してください。";
  if (action === "delete") return "資料を消せませんでした。接続を確認して再試行してください。";
  return "資料を保存できませんでした。入力は残っています。接続を確認して再試行してください。";
};

const LoreForm = ({
  form,
  busy,
  error,
  canReload,
  onCancel,
  onSaved,
  onReload,
  onFieldChange,
}: {
  form: NonNullable<FormState>;
  busy: boolean;
  error: string | null;
  canReload: boolean;
  onCancel: () => void;
  onSaved: () => void;
  onReload: () => void;
  onFieldChange: (field: "keyword" | "content", value: string) => void;
}) => {
  const keywordId = useId();
  const contentId = useId();
  const [submitAttempted, setSubmitAttempted] = useState(false);
  const { keyword, content } = form;
  const localError = inputError(keyword, content);
  return (
    <form
      className="v2-lore-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (localError) {
          setSubmitAttempted(true);
          return;
        }
        onSaved();
      }}
    >
      <div className="v2-lore-field">
        <label htmlFor={keywordId}>登録語</label>
        <input
          id={keywordId}
          value={keyword}
          disabled={busy}
          onChange={(event) => onFieldChange("keyword", event.target.value)}
        />
      </div>
      <div className="v2-lore-field">
        <label htmlFor={contentId}>本文</label>
        <textarea
          id={contentId}
          rows={4}
          value={content}
          disabled={busy}
          onChange={(event) => onFieldChange("content", event.target.value)}
        />
      </div>
      {(error || (submitAttempted && localError)) && (
        <div>
          <p role="alert">{submitAttempted && localError ? localError : error}</p>
          {canReload && (
            <button type="button" disabled={busy} onClick={onReload}>
              読み直す
            </button>
          )}
        </div>
      )}
      <div className="v2-lore-actions">
        <button type="button" disabled={busy} onClick={onCancel}>
          キャンセル
        </button>
        <button type="submit" disabled={busy}>
          {form.type === "edit" ? "保存する" : "追加する"}
        </button>
      </div>
    </form>
  );
};

const LoreEntryRow = ({
  entry,
  confirming,
  busy,
  onEdit,
  onRequestDelete,
  onCancelDelete,
  onDelete,
}: {
  entry: LoreEntry;
  confirming: boolean;
  busy: boolean;
  onEdit: (entry: LoreEntry) => void;
  onRequestDelete: (entry: LoreEntry) => void;
  onCancelDelete: () => void;
  onDelete: (entry: LoreEntry) => void;
}) => (
  <li className="v2-lore-item">
    <div className="v2-lore-item-text">
      <strong>{entry.keyword}</strong>
      <p>{entry.content}</p>
    </div>
    {confirming ? (
      <div className="v2-lore-actions" role="group" aria-label={`${entry.keyword}を消す確認`}>
        <span className="v2-lore-confirm-text">消しますか？</span>
        <button type="button" disabled={busy} onClick={onCancelDelete}>
          キャンセル
        </button>
        <button type="button" disabled={busy} onClick={() => onDelete(entry)}>
          削除する
        </button>
      </div>
    ) : (
      <div className="v2-lore-actions">
        <button
          type="button"
          aria-label={`${entry.keyword}を編集`}
          disabled={busy}
          onClick={() => onEdit(entry)}
        >
          編集
        </button>
        <button
          type="button"
          aria-label={`${entry.keyword}を削除`}
          disabled={busy}
          onClick={() => onRequestDelete(entry)}
        >
          削除
        </button>
      </div>
    )}
  </li>
);

const LoreEntryList = ({
  entries,
  confirmDelete,
  busy,
  onEdit,
  onRequestDelete,
  onCancelDelete,
  onDelete,
}: {
  entries: LoreEntry[];
  confirmDelete: LoreEntry | null;
  busy: boolean;
  onEdit: (entry: LoreEntry) => void;
  onRequestDelete: (entry: LoreEntry) => void;
  onCancelDelete: () => void;
  onDelete: (entry: LoreEntry) => void;
}) =>
  entries.length === 0 ? (
    <p className="v2-lore-empty">まだ資料はありません。</p>
  ) : (
    <ul className="v2-lore-list">
      {entries.map((entry) => (
        <LoreEntryRow
          key={entry.id}
          entry={entry}
          confirming={confirmDelete?.id === entry.id}
          busy={busy}
          onEdit={onEdit}
          onRequestDelete={onRequestDelete}
          onCancelDelete={onCancelDelete}
          onDelete={onDelete}
        />
      ))}
    </ul>
  );

const LoreReadyPanel = ({
  entries,
  confirmDelete,
  busy,
  error,
  canReload,
  form,
  onEdit,
  onRequestDelete,
  onCancelDelete,
  onDelete,
  onCancelForm,
  onSave,
  onStartAdd,
  onReload,
  onFieldChange,
}: {
  entries: LoreEntry[];
  confirmDelete: LoreEntry | null;
  busy: boolean;
  error: string | null;
  canReload: boolean;
  form: FormState;
  onEdit: (entry: LoreEntry) => void;
  onRequestDelete: (entry: LoreEntry) => void;
  onCancelDelete: () => void;
  onDelete: (entry: LoreEntry) => void;
  onCancelForm: () => void;
  onSave: () => void;
  onStartAdd: () => void;
  onReload: () => void;
  onFieldChange: (field: "keyword" | "content", value: string) => void;
}) => (
  <>
    <LoreEntryList
      entries={entries}
      confirmDelete={confirmDelete}
      busy={busy}
      onEdit={onEdit}
      onRequestDelete={onRequestDelete}
      onCancelDelete={onCancelDelete}
      onDelete={onDelete}
    />
    {error && !form && (
      <div>
        <p role="alert">{error}</p>
        {canReload && (
          <button type="button" disabled={busy} onClick={onReload}>
            読み直す
          </button>
        )}
      </div>
    )}
    {form ? (
      <LoreForm
        key={form.type === "edit" ? form.entry.id : "add"}
        form={form}
        busy={busy}
        error={error}
        canReload={canReload}
        onCancel={onCancelForm}
        onSaved={onSave}
        onReload={onReload}
        onFieldChange={onFieldChange}
      />
    ) : (
      <button type="button" className="v2-lore-add" disabled={busy} onClick={onStartAdd}>
        資料を追加する
      </button>
    )}
  </>
);

export const CharacterLoreSection = ({ characterId }: { characterId: string }) => {
  const [open, setOpen] = useState(false);
  const [loadState, setLoadState] = useState<LoadState>("idle");
  const [entries, setEntries] = useState<LoreEntry[]>([]);
  const [form, setForm] = useState<FormState>(null);
  const [confirmDelete, setConfirmDelete] = useState<LoreEntry | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [canReload, setCanReload] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const lastLoadKey = useRef("");

  useEffect(() => {
    const loadKey = `${characterId}:${reloadKey}`;
    if (!open || lastLoadKey.current === loadKey) return;
    lastLoadKey.current = loadKey;
    const controller = new AbortController();
    setLoadState("loading");
    setError(null);
    setCanReload(false);
    listLoreEntries(characterId, controller.signal)
      .then((loaded) => {
        if (controller.signal.aborted) return;
        setEntries(loaded);
        // なぜ: 読み直しで確認時とは別の版へ並びが変わるため、古い内容へ
        //      出した確認のまま最新版を消させない。
        setConfirmDelete(null);
        setLoadState("ready");
      })
      .catch((cause) => {
        if (controller.signal.aborted) return;
        setError(requestErrorText(cause, "load"));
        setCanReload(false);
        setLoadState("error");
      });
    return () => controller.abort();
  }, [characterId, open, reloadKey]);

  useEffect(() => {
    // なぜ: 畳んでいる間に別画面で更新されうるので、開き直しでは最新を読む。
    //      読み込み中に畳んだ時も effect cleanup で fetch が止まるため次回へ回す。
    //      読み込み失敗では勝手に再送せず、利用者の再試行を残す。
    if (!open && (loadState === "loading" || loadState === "ready")) lastLoadKey.current = "";
  }, [loadState, open]);

  const save = async () => {
    if (!form) return;
    setBusy(true);
    setError(null);
    setCanReload(false);
    try {
      const input = { keyword: form.keyword.trim(), content: form.content.trim() };
      const saved =
        form.type === "edit"
          ? await updateLoreEntry(characterId, form.entry.id, {
              ...input,
              expectedUpdatedAt: form.entry.updatedAt,
            })
          : await createLoreEntry(characterId, input);
      setEntries((current) =>
        form.type === "edit"
          ? current.map((entry) => (entry.id === saved.id ? saved : entry))
          : [...current, saved],
      );
      setForm(null);
    } catch (cause) {
      setError(requestErrorText(cause, "save"));
      setCanReload(
        cause instanceof LoreRequestError &&
          (cause.code === "not_found" || cause.code === "conflict"),
      );
    } finally {
      setBusy(false);
    }
  };

  const reloadLatest = async () => {
    const editingId = form?.type === "edit" ? form.entry.id : null;
    setBusy(true);
    setError(null);
    setCanReload(false);
    try {
      const loaded = await listLoreEntries(characterId);
      setEntries(loaded);
      setConfirmDelete(null);
      if (editingId) {
        const latest = loaded.find((entry) => entry.id === editingId);
        if (latest) {
          setForm((current) => {
            if (current?.type !== "edit") return current;
            // なぜ: 読み直しで利用者の編集中の欄だけを残す。触っていない欄まで
            //      古い値のまま残すと、別場所で直った語を気づかず上書きする。
            return {
              ...current,
              entry: latest,
              keyword: current.keywordDirty ? current.keyword : latest.keyword,
              content: current.contentDirty ? current.content : latest.content,
            };
          });
        } else {
          setForm(null);
        }
      }
      setLoadState("ready");
    } catch (cause) {
      setError(requestErrorText(cause, "load"));
      setCanReload(true);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (entry: LoreEntry) => {
    setBusy(true);
    setError(null);
    setCanReload(false);
    try {
      await deleteLoreEntry(characterId, entry.id, entry.updatedAt);
      setEntries((current) => current.filter((item) => item.id !== entry.id));
      setConfirmDelete(null);
    } catch (cause) {
      setError(requestErrorText(cause, "delete"));
      setCanReload(
        cause instanceof LoreRequestError &&
          (cause.code === "not_found" || cause.code === "conflict"),
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="v2-lore-section" aria-label="資料（キーワード）">
      <button
        type="button"
        className="v2-lore-section-toggle"
        aria-expanded={open}
        onClick={() => setOpen((previous) => !previous)}
      >
        <span className="v2-lore-section-heading">
          <span className="v2-lore-section-title">資料（キーワード）</span>
          {!open && (
            <span className="v2-lore-section-summary">
              {loadState === "idle"
                ? "登録語で返答に使う資料"
                : loadState === "error"
                  ? "読み込めませんでした"
                  : `${entries.length}件`}
            </span>
          )}
        </span>
        <span className="v2-lore-section-chevron" aria-hidden="true">
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M5 9l7 7 7-7" />
          </svg>
        </span>
      </button>
      <div className="v2-lore-section-body" hidden={!open}>
        <p className="v2-lore-note">
          登録語が今の発言か直近の会話に出た時だけ、本文を返答へ渡します。
        </p>
        {loadState === "loading" && <p role="status">資料を読み込んでいます…</p>}
        {loadState === "error" && (
          <div>
            <p role="alert">{error}</p>
            <button
              type="button"
              onClick={() => {
                setLoadState("idle");
                setReloadKey((value) => value + 1);
              }}
            >
              再試行
            </button>
          </div>
        )}
        {loadState === "ready" && (
          <>
            <LoreReadyPanel
              entries={entries}
              confirmDelete={confirmDelete}
              busy={busy}
              error={error}
              canReload={canReload}
              form={form}
              onEdit={(entry) => {
                setError(null);
                setCanReload(false);
                setConfirmDelete(null);
                setForm({
                  type: "edit",
                  entry,
                  keyword: entry.keyword,
                  content: entry.content,
                  keywordDirty: false,
                  contentDirty: false,
                });
              }}
              onRequestDelete={(entry) => {
                setError(null);
                setCanReload(false);
                setForm(null);
                setConfirmDelete(entry);
              }}
              onCancelDelete={() => setConfirmDelete(null)}
              onDelete={(entry) => void remove(entry)}
              onCancelForm={() => {
                setError(null);
                setCanReload(false);
                setForm(null);
              }}
              onSave={() => void save()}
              onStartAdd={() => {
                setError(null);
                setCanReload(false);
                setConfirmDelete(null);
                setForm({
                  type: "add",
                  keyword: "",
                  content: "",
                  keywordDirty: false,
                  contentDirty: false,
                });
              }}
              onReload={() => void reloadLatest()}
              onFieldChange={(field, value) =>
                setForm((current) =>
                  current
                    ? {
                        ...current,
                        [field]: value,
                        ...(field === "keyword" ? { keywordDirty: true } : { contentDirty: true }),
                      }
                    : current,
                )
              }
            />
          </>
        )}
      </div>
    </section>
  );
};
