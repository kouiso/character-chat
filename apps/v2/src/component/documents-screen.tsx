// 資料（板 Documents / Documents-2）。キャラに読ませる文書の一覧・入切・追加・削除。
// 追加はファイル選択 → 題の確認シート → API へ multipart で送る。読み取りが長引く時は
// シートを閉じても一覧の行で待てて、「止める」でクライアント側の送信を止められる。
import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";

import { dayLabel } from "../lib/day-label";
import {
  asAbortError,
  deleteDocument,
  DocumentRequestError,
  listDocuments,
  setDocumentStatus,
  uploadDocument,
  type CharacterDocument,
} from "../lib/documents";

import "./documents-screen.css";

const TOAST_MS = 10_000;
const LONG_UPLOAD_MS = 6_000;
const DOCUMENT_MAX_BYTES = 5 * 1024 * 1024;
const TITLE_MAX = 100;

type LoadStatus = "loading" | "ready" | "error" | "offline";
type UploadErrorKind = "too-big" | "type" | "unreadable" | "empty" | "general";

type UploadFailure = {
  kind: UploadErrorKind;
};

type AddSheetState = {
  type: "add";
  key: string | null;
  file: File;
  title: string;
  busy: boolean;
  error: UploadFailure | null;
};

type DetailSheetState = { type: "detail"; document: CharacterDocument };
type DeleteSheetState = {
  type: "delete";
  document: CharacterDocument;
  busy: boolean;
  failed: boolean;
};
type SheetState = AddSheetState | DetailSheetState | DeleteSheetState | null;

type PendingUpload = {
  key: string;
  file: File;
  title: string;
  controller: AbortController;
  status: "pending" | "failed";
  long: boolean;
};

type StoppedUpload = {
  key: string;
  file: File;
  title: string;
};

type ToggleFailure = {
  documentId: string;
  nextStatus: "active" | "disabled";
  offline: boolean;
};

const loadErrorStatus = (error: unknown): "error" | "offline" => {
  if (error instanceof DocumentRequestError) return error.offline ? "offline" : "error";
  if (typeof navigator !== "undefined" && !navigator.onLine) return "offline";
  return "error";
};

type DocumentsScreenProps = {
  characterId: string;
  characterName: string;
  conversationId?: string | null;
};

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

const CloseIcon = () => (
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
    <path d="M6 6l12 12" />
    <path d="M18 6L6 18" />
  </svg>
);

const PlusIcon = () => (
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
    <path d="M12 5v14" />
    <path d="M5 12h14" />
  </svg>
);

const TrashIcon = () => (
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
    <path d="M5 7h14" />
    <path d="M9 7V5h6v2" />
    <path d="M7 7l1 12a1 1 0 0 0 1 1h6a1 1 0 0 0 1-1l1-12" />
  </svg>
);

const AlertIcon = ({ large = false }: { large?: boolean }) => (
  <svg
    width={large ? 20 : 16}
    height={large ? 20 : 16}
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

const RetryIcon = () => (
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
    <path d="M20 11a8 8 0 1 0-2.3 6.3" />
    <path d="M20 5v6h-6" />
  </svg>
);

const EmptyIcon = () => (
  <svg
    width="24"
    height="24"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.75"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M9 17h6" />
    <path d="M10 20h4" />
    <path d="M8.5 14a6 6 0 1 1 7 0c-.6.5-1 1.2-1 2v1h-5v-1c0-.8-.4-1.5-1-2z" />
  </svg>
);

const byteSizeLabel = (byteSize: number) => {
  if (byteSize < 1024) return `${byteSize} B`;
  if (byteSize < 1024 * 1024) return `${(byteSize / 1024).toFixed(1).replace(/\.0$/, "")} KB`;
  return `${(byteSize / (1024 * 1024)).toFixed(1).replace(/\.0$/, "")} MB`;
};

const fileTitle = (file: File): string => file.name.replace(/\.[^.]+$/, "") || file.name;

const validateFile = (file: File): UploadFailure | null => {
  if (file.size > DOCUMENT_MAX_BYTES) return { kind: "too-big" };
  if (file.size === 0) return { kind: "empty" };
  const mime = file.type.toLowerCase();
  if (
    mime === "text/plain" ||
    mime === "text/markdown" ||
    mime === "text/x-markdown" ||
    mime === "application/pdf" ||
    /\.(txt|md|pdf)$/i.test(file.name)
  ) {
    return null;
  }
  return { kind: "type" };
};

const failureKindFromError = (error: unknown): UploadErrorKind => {
  if (!(error instanceof DocumentRequestError)) return "general";
  if (error.status === 413) return "too-big";
  if (error.status === 415) return "type";
  if (error.status === 422) {
    const message = error.serverMessage ?? "";
    if (message.includes("PDF") || message.includes("鍵") || message.includes("画像だけ")) {
      return "unreadable";
    }
    if (message.includes("空")) return "empty";
  }
  return "general";
};

const uploadErrorText = (kind: UploadErrorKind): { title: string; sub?: string } => {
  if (kind === "too-big") return { title: "資料が大きすぎて、\n足せませんでした。" };
  if (kind === "type") {
    return { title: "この形は読めませんでした。", sub: "ほかの文書を選んでください。" };
  }
  if (kind === "unreadable") {
    return {
      title: "読めない文書でした。",
      sub: "鍵つきの文書や、\n画像だけの文書は読めません。",
    };
  }
  if (kind === "empty") {
    return { title: "中身が空の文書でした。", sub: "ほかの文書を選んでください。" };
  }
  return { title: "資料を足せませんでした。", sub: "入れた内容は残っています。" };
};

const BreakText = ({ text }: { text: string }) => (
  <>
    {text.split("\n").map((part, index) => (
      <span key={`${part}-${index}`}>
        {index > 0 && <br />}
        {part}
      </span>
    ))}
  </>
);

const DocumentsHeader = ({
  characterId,
  conversationId,
}: {
  characterId: string;
  conversationId?: string | null;
}) => (
  <header className="v2-documents-header">
    <Link
      to="/chat/$id"
      params={{ id: characterId }}
      search={conversationId ? { conversationId } : {}}
      aria-label="戻る"
      className="v2-documents-icon-button"
    >
      <BackIcon />
    </Link>
    <h1 className="v2-documents-title">資料</h1>
  </header>
);

const ErrorCard = ({
  title,
  sub,
  actionLabel,
  onAction,
  retryIcon = true,
}: {
  title: string;
  sub?: string;
  actionLabel: string;
  onAction: () => void;
  retryIcon?: boolean;
}) => (
  <div role="alert" className="v2-documents-error-card">
    <div className="v2-documents-error-line">
      <span className="v2-documents-error-icon">
        <AlertIcon large />
      </span>
      <span className="v2-documents-error-copy">
        <span className="v2-documents-error-title">
          <BreakText text={title} />
        </span>
        {sub && (
          <span className="v2-documents-error-sub">
            <BreakText text={sub} />
          </span>
        )}
      </span>
    </div>
    <button type="button" className="v2-documents-secondary" onClick={onAction}>
      {retryIcon && <RetryIcon />}
      <span>{actionLabel}</span>
    </button>
  </div>
);

const SwitchVisual = ({ on }: { on: boolean }) => (
  <span className={`v2-documents-switch-track${on ? " is-on" : ""}`} aria-hidden="true">
    <span className="v2-documents-switch-knob" />
  </span>
);

const DocumentsSkeleton = () => (
  <div role="status" aria-label="読み込んでいます" className="v2-documents-skeleton">
    {[136, 168, 184].map((width, index) => (
      <div key={width} className="v2-documents-skeleton-row">
        <span className="v2-documents-skeleton-copy" aria-hidden="true">
          <span className="v2-documents-skeleton-title" style={{ width }} />
          <span className="v2-documents-skeleton-sub" style={{ width: index === 2 ? 48 : 56 }} />
        </span>
        <span className="v2-documents-skeleton-switch" aria-hidden="true" />
      </div>
    ))}
  </div>
);

export const DocumentsScreen = ({
  characterId,
  characterName,
  conversationId = null,
}: DocumentsScreenProps) => {
  const [status, setStatus] = useState<LoadStatus>("loading");
  const [documents, setDocuments] = useState<CharacterDocument[]>([]);
  const [missingDocument, setMissingDocument] = useState(false);
  const [sheet, setSheet] = useState<SheetState>(null);
  const sheetRef = useRef<SheetState>(null);
  const [pendingUploads, setPendingUploads] = useState<PendingUpload[]>([]);
  const [stoppedUploads, setStoppedUploads] = useState<StoppedUpload[]>([]);
  const [backgroundUploadError, setBackgroundUploadError] = useState<UploadFailure | null>(null);
  const [toggleFailure, setToggleFailure] = useState<ToggleFailure | null>(null);
  const [toast, setToast] = useState<{ key: number; text: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const longTimers = useRef(new Map<string, number>());
  const toggleSeq = useRef(new Map<string, number>());
  const loadSeq = useRef(0);
  const documentsMutationSeq = useRef(0);
  const documentsLoadInvalidated = useRef(false);
  const toggleInFlight = useRef(0);
  const loadRef = useRef<(silent?: boolean) => void>(() => {});
  const confirmedToggleStatus = useRef(new Map<string, "active" | "disabled">());
  const toggleChains = useRef(new Map<string, Promise<void>>());
  const toastTimer = useRef<number | null>(null);

  const showToast = useCallback((text: string) => {
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    setToast({ key: Date.now(), text });
    toastTimer.current = window.setTimeout(() => setToast(null), TOAST_MS);
  }, []);

  useEffect(() => {
    sheetRef.current = sheet;
  }, [sheet]);

  useEffect(
    () => () => {
      if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
      for (const timer of longTimers.current.values()) window.clearTimeout(timer);
    },
    [],
  );

  const load = useCallback(
    async (silent = false): Promise<void> => {
      if (!silent) setStatus("loading");
      const seq = loadSeq.current + 1;
      loadSeq.current = seq;
      const mutationSeq = documentsMutationSeq.current;
      try {
        const rows = await listDocuments(characterId);
        // 追加や削除が間に入ると返ってきた一覧は既に古い。切替の完了前に再送を繰り返すと
        // GET が暴走するので、実行中の間は成功側の再取得へ委ねる。
        if (loadSeq.current !== seq) return;
        if (documentsMutationSeq.current !== mutationSeq) {
          if (toggleInFlight.current === 0) {
            loadRef.current(true);
          } else {
            documentsLoadInvalidated.current = true;
          }
          return;
        }
        setDocuments(rows);
        setMissingDocument(false);
        setStatus("ready");
      } catch (error) {
        if (loadSeq.current !== seq) return;
        if (silent) return;
        setStatus(loadErrorStatus(error));
      }
    },
    [characterId],
  );

  useEffect(() => {
    loadRef.current = (silent = false) => void load(silent);
    void load();
  }, [load]);

  useEffect(() => {
    const onOnline = () => {
      if (status === "offline") void load();
    };
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, [load, status]);

  const chooseFile = () => {
    setBackgroundUploadError(null);
    fileInputRef.current?.click();
  };

  const clearLongTimer = (key: string) => {
    const timer = longTimers.current.get(key);
    if (timer !== undefined) window.clearTimeout(timer);
    longTimers.current.delete(key);
  };

  const finishPending = (key: string) => {
    clearLongTimer(key);
    setPendingUploads((previous) => previous.filter((entry) => entry.key !== key));
  };

  const startUpload = useCallback(
    (file: File, title: string, key: string) => {
      const controller = new AbortController();
      const displayTitle = title.trim() || fileTitle(file);
      const pending: PendingUpload = {
        key,
        file,
        title: displayTitle,
        controller,
        status: "pending",
        long: false,
      };
      setStoppedUploads((previous) => previous.filter((entry) => entry.key !== key));
      setPendingUploads((previous) => [...previous.filter((entry) => entry.key !== key), pending]);
      longTimers.current.set(
        key,
        window.setTimeout(() => {
          setPendingUploads((previous) =>
            previous.map((entry) => (entry.key === key ? { ...entry, long: true } : entry)),
          );
        }, LONG_UPLOAD_MS),
      );

      void uploadDocument(characterId, {
        file,
        title: displayTitle,
        signal: controller.signal,
      })
        .then(() => {
          finishPending(key);
          setSheet((current) => (current?.type === "add" && current.key === key ? null : current));
          documentsMutationSeq.current += 1;
          documentsLoadInvalidated.current = false;
          void load(true);
        })
        .catch((error) => {
          clearLongTimer(key);
          if (asAbortError(error)) {
            setPendingUploads((previous) => previous.filter((entry) => entry.key !== key));
            setStoppedUploads((previous) => [...previous, { key, file, title: displayTitle }]);
            return;
          }
          const kind = failureKindFromError(error);
          if (kind !== "general") {
            setSheet(null);
            setBackgroundUploadError({ kind });
            setPendingUploads((previous) => previous.filter((entry) => entry.key !== key));
            return;
          }
          const openSheet = sheetRef.current;
          if (openSheet?.type === "add" && openSheet.key === key) {
            setPendingUploads((previous) => previous.filter((entry) => entry.key !== key));
            setSheet({ ...openSheet, busy: false, error: { kind } });
            return;
          }
          setPendingUploads((previous) =>
            previous.map((entry) =>
              entry.key === key ? { ...entry, status: "failed", long: false } : entry,
            ),
          );
        });
    },
    [characterId, load],
  );

  const onFileChosen = (file: File | undefined) => {
    if (!file) return;
    const error = validateFile(file);
    if (error) {
      setSheet(null);
      setBackgroundUploadError(error);
      return;
    }
    setSheet({
      type: "add",
      key: null,
      file,
      title: "",
      busy: false,
      error: null,
    });
  };

  const submitAdd = () => {
    if (sheet?.type !== "add" || sheet.busy) return;
    if (sheet.error && sheet.error.kind !== "general") return;
    const key = crypto.randomUUID();
    const { file, title } = sheet;
    setSheet({ ...sheet, key, busy: true, error: null });
    startUpload(file, title, key);
  };

  const retryStopped = (entry: StoppedUpload) => {
    const key = crypto.randomUUID();
    setStoppedUploads((previous) => previous.filter((item) => item.key !== entry.key));
    startUpload(entry.file, entry.title, key);
  };

  const reloadInvalidatedDocuments = () => {
    if (!documentsLoadInvalidated.current || toggleInFlight.current !== 0) return;
    documentsLoadInvalidated.current = false;
    void load(true);
  };

  const stopUpload = (entry: PendingUpload) => {
    entry.controller.abort();
  };

  const toggleDocument = (document: CharacterDocument, nextStatus: "active" | "disabled") => {
    const seq = (toggleSeq.current.get(document.id) ?? 0) + 1;
    toggleSeq.current.set(document.id, seq);
    documentsMutationSeq.current += 1;
    toggleInFlight.current += 1;
    setToggleFailure(null);
    setDocuments((previous) =>
      previous.map((entry) =>
        entry.id === document.id ? { ...entry, status: nextStatus } : entry,
      ),
    );
    if (!confirmedToggleStatus.current.has(document.id)) {
      confirmedToggleStatus.current.set(document.id, document.status);
    }
    // 連打時に応答が逆順で返ると確定状態がずれるので、同じ資料の PATCH は直列にする。
    const previousChain = toggleChains.current.get(document.id) ?? Promise.resolve();
    const request = previousChain.then(() =>
      setDocumentStatus(characterId, document.id, nextStatus),
    );
    toggleChains.current.set(
      document.id,
      request.then(
        () => undefined,
        () => undefined,
      ),
    );
    void request
      .then(() => {
        // 失敗時の戻り先は画面に出ている楽観値ではなく、最後に保存できた状態にする。
        confirmedToggleStatus.current.set(document.id, nextStatus);
        toggleInFlight.current -= 1;
        reloadInvalidatedDocuments();
      })
      .catch((error) => {
        toggleInFlight.current -= 1;
        reloadInvalidatedDocuments();
        if (toggleSeq.current.get(document.id) !== seq) return;
        if (error instanceof DocumentRequestError && error.status === 404) {
          setMissingDocument(true);
          return;
        }
        const confirmedStatus = confirmedToggleStatus.current.get(document.id) ?? document.status;
        setDocuments((previous) =>
          previous.map((entry) =>
            entry.id === document.id ? { ...entry, status: confirmedStatus } : entry,
          ),
        );
        setToggleFailure({
          documentId: document.id,
          nextStatus,
          offline: error instanceof DocumentRequestError && error.offline,
        });
      });
  };

  const confirmDelete = (document: CharacterDocument) => {
    setSheet({ type: "delete", document, busy: true, failed: false });
    void deleteDocument(characterId, document.id)
      .then(() => {
        documentsMutationSeq.current += 1;
        setDocuments((previous) => previous.filter((entry) => entry.id !== document.id));
        reloadInvalidatedDocuments();
        setSheet(null);
        showToast(`「${document.title}」を削除しました`);
      })
      .catch((error) => {
        if (error instanceof DocumentRequestError && error.status === 404) {
          setSheet(null);
          setMissingDocument(true);
          return;
        }
        setSheet((current) =>
          current?.type === "delete" && current.document.id === document.id
            ? { ...current, busy: false, failed: true }
            : current,
        );
      });
  };

  const renderRows = () => (
    <div role="group" aria-label="資料" className="v2-documents-group">
      <div className="v2-documents-card">
        {documents.map((document) => (
          <div key={document.id} className="v2-documents-row">
            <button
              type="button"
              aria-label={`「${document.title}」をひらく`}
              className="v2-documents-row-main"
              onClick={() => setSheet({ type: "detail", document })}
            >
              <span className="v2-documents-row-title">{document.title}</span>
              <span className="v2-documents-row-sub">{dayLabel(document.createdAt)}</span>
            </button>
            <button
              type="button"
              role="switch"
              aria-checked={document.status === "active"}
              aria-label={`「${document.title}」を返事で使う`}
              className="v2-documents-switch-button"
              onClick={() =>
                toggleDocument(document, document.status === "active" ? "disabled" : "active")
              }
            >
              <SwitchVisual on={document.status === "active"} />
            </button>
          </div>
        ))}
        {pendingUploads.map((entry) =>
          entry.status === "pending" ? (
            <div key={entry.key} role="status" className="v2-documents-row is-uploading">
              <div className="v2-documents-upload-main">
                <span className="v2-documents-row-title">{entry.title}</span>
                <span className="v2-documents-row-sub">
                  {entry.long ? "まだ読み込んでいます" : "読み込んでいます"}
                </span>
              </div>
              {entry.long && (
                <button
                  type="button"
                  aria-label={`「${entry.title}」を読み込むのを止める`}
                  className="v2-documents-text-button"
                  onClick={() => stopUpload(entry)}
                >
                  止める
                </button>
              )}
            </div>
          ) : (
            <div key={entry.key} role="alert" className="v2-documents-row is-upload-failed">
              <div className="v2-documents-upload-main">
                <span className="v2-documents-row-title">{entry.title}</span>
                <span className="v2-documents-upload-failed-sub">
                  <AlertIcon />
                  <span>読み込めませんでした</span>
                </span>
              </div>
              <button
                type="button"
                className="v2-documents-row-reselect"
                onClick={() => {
                  setPendingUploads((previous) =>
                    previous.filter((item) => item.key !== entry.key),
                  );
                  chooseFile();
                }}
              >
                <RetryIcon />
                <span>選び直す</span>
              </button>
            </div>
          ),
        )}
        {stoppedUploads.map((entry) => (
          <div key={entry.key} role="status" className="v2-documents-stopped-row">
            <span className="v2-documents-stopped-text">「{entry.title}」は止めました</span>
            <button
              type="button"
              className="v2-documents-text-action"
              onClick={() => retryStopped(entry)}
            >
              もう一度
            </button>
          </div>
        ))}
      </div>
    </div>
  );

  const renderReady = () => {
    if (documents.length === 0 && pendingUploads.length === 0 && stoppedUploads.length === 0) {
      return (
        <div className="v2-documents-body">
          <div className="v2-documents-empty">
            <span className="v2-documents-empty-icon" aria-hidden="true">
              <EmptyIcon />
            </span>
            <h2 className="v2-documents-empty-title">まだ、資料はありません</h2>
            <p className="v2-documents-empty-copy">
              {characterName}に読ませたい資料を足すと、
              <br />
              返事の時に読んで答えます。
            </p>
          </div>
          <button type="button" className="v2-documents-primary" onClick={chooseFile}>
            <PlusIcon />
            <span>資料を足す</span>
          </button>
          <p className="v2-documents-empty-note">文書を置けます。</p>
        </div>
      );
    }

    const longUpload = pendingUploads.some((entry) => entry.status === "pending" && entry.long);
    return (
      <div className="v2-documents-body">
        <p className="v2-documents-lead">
          {characterName}に読ませておく資料です。
          <br />
          返事の時、関係のある所を読んで答えます。
        </p>
        <div className="v2-documents-list-label">
          <span>資料</span>
          <span>返事で使う</span>
        </div>
        {renderRows()}
        {longUpload && <p className="v2-documents-long-note">このまま待てます。</p>}
        {toggleFailure && (
          <div className="v2-documents-toggle-failure">
            <div className="v2-documents-toggle-failure-line" role="alert">
              <AlertIcon />
              <span>
                {toggleFailure.offline
                  ? "オフラインです。前の設定のままです。"
                  : "保存できませんでした。前の設定のままです。"}
              </span>
            </div>
            <button
              type="button"
              className="v2-documents-secondary"
              onClick={() => {
                const document = documents.find((entry) => entry.id === toggleFailure.documentId);
                if (document) toggleDocument(document, toggleFailure.nextStatus);
              }}
            >
              <RetryIcon />
              <span>もう一度</span>
            </button>
          </div>
        )}
        <div className="v2-documents-gap-24" aria-hidden="true" />
        <button type="button" className="v2-documents-primary" onClick={chooseFile}>
          <PlusIcon />
          <span>資料を足す</span>
        </button>
        <p className="v2-documents-footnote">
          文書を置けます。
          <br />
          切り替えは、次の返事から効きます。
          <br />
          記憶と食い違う時は、資料のほうを使います。
        </p>
      </div>
    );
  };

  const renderBody = () => {
    if (backgroundUploadError) {
      return (
        <div className="v2-documents-body is-top">
          <ErrorCard
            {...uploadErrorText(backgroundUploadError.kind)}
            actionLabel="選び直す"
            onAction={chooseFile}
          />
        </div>
      );
    }
    if (missingDocument) {
      return (
        <div className="v2-documents-body is-top">
          <ErrorCard
            title="この資料が見つかりませんでした。"
            actionLabel="資料へ戻る"
            retryIcon={false}
            onAction={() => void load()}
          />
        </div>
      );
    }
    if (status === "loading") {
      return (
        <div className="v2-documents-body">
          <p className="v2-documents-lead">
            {characterName}に読ませておく資料です。
            <br />
            返事の時、関係のある所を読んで答えます。
          </p>
          <div className="v2-documents-list-label">
            <span>資料</span>
            <span>返事で使う</span>
          </div>
          <DocumentsSkeleton />
        </div>
      );
    }
    if (status === "offline") {
      return (
        <div className="v2-documents-body is-top">
          <ErrorCard
            title="オフラインです。"
            sub="つながったら、もう一度読み込めます。"
            actionLabel="もう一度"
            onAction={() => void load()}
          />
        </div>
      );
    }
    if (status === "error") {
      return (
        <div className="v2-documents-body is-top">
          <ErrorCard
            title="資料を読み込めませんでした。"
            actionLabel="もう一度"
            onAction={() => void load()}
          />
        </div>
      );
    }
    return renderReady();
  };

  return (
    <div className="v2-documents-page">
      <DocumentsHeader characterId={characterId} conversationId={conversationId} />
      {renderBody()}
      <input
        ref={fileInputRef}
        type="file"
        accept=".txt,.md,.pdf,text/plain,text/markdown,application/pdf"
        className="v2-documents-file-input"
        aria-hidden="true"
        tabIndex={-1}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          onFileChosen(file);
        }}
      />
      <DocumentSheets
        sheet={sheet}
        onClose={() => setSheet(null)}
        onChooseFile={chooseFile}
        onSubmitAdd={submitAdd}
        onTitleChange={(title) =>
          setSheet((current) => (current?.type === "add" ? { ...current, title } : current))
        }
        onDeleteRequest={(document) =>
          setSheet({ type: "delete", document, busy: false, failed: false })
        }
        onDeleteCancel={(document) => setSheet({ type: "detail", document })}
        onDeleteConfirm={confirmDelete}
      />
      {toast && (
        <div key={toast.key} className="v2-documents-toast" role="status">
          {toast.text}
        </div>
      )}
    </div>
  );
};

const SheetFrame = ({
  label,
  labelledBy,
  alert = false,
  onClose,
  children,
}: {
  label?: string;
  labelledBy?: string;
  alert?: boolean;
  onClose?: () => void;
  children: React.ReactNode;
}) => (
  <div className="v2-documents-sheet-overlay" onClick={onClose}>
    <div
      className="v2-documents-sheet"
      role={alert ? "alertdialog" : "dialog"}
      aria-label={label}
      aria-labelledby={labelledBy}
      onClick={(event) => event.stopPropagation()}
    >
      <span className="v2-documents-sheet-grabber" aria-hidden="true" />
      {children}
    </div>
  </div>
);

const DetailSheet = ({
  sheet,
  onClose,
  onDeleteRequest,
}: {
  sheet: DetailSheetState;
  onClose: () => void;
  onDeleteRequest: (document: CharacterDocument) => void;
}) => {
  const { document } = sheet;
  return (
    <SheetFrame label={document.title} onClose={onClose}>
      <div className="v2-documents-sheet-header">
        <h2 className="v2-documents-sheet-title">{document.title}</h2>
        <button
          type="button"
          aria-label={`${document.title}を閉じる`}
          className="v2-documents-icon-button is-subtle"
          onClick={onClose}
        >
          <CloseIcon />
        </button>
      </div>
      <p className="v2-documents-detail-date">{dayLabel(document.createdAt)}に足しました。</p>
      <p className="v2-documents-detail-size">{byteSizeLabel(document.byteSize)}</p>
      <button
        type="button"
        className="v2-documents-delete-link"
        onClick={() => onDeleteRequest(document)}
      >
        <TrashIcon />
        <span>資料を削除</span>
      </button>
    </SheetFrame>
  );
};

const DeleteSheet = ({
  sheet,
  onDeleteCancel,
  onDeleteConfirm,
}: {
  sheet: DeleteSheetState;
  onDeleteCancel: (document: CharacterDocument) => void;
  onDeleteConfirm: (document: CharacterDocument) => void;
}) => {
  const { document, busy, failed } = sheet;
  return (
    <SheetFrame alert labelledBy="v2-documents-delete-title">
      <h2 id="v2-documents-delete-title" className="v2-documents-confirm-title">
        「{document.title}」を削除しますか？
      </h2>
      <p className="v2-documents-confirm-copy">
        読み取った内容も消えます。
        <br />
        これまでの会話は残ります。元に戻せません。
      </p>
      {failed && (
        <div role="alert" className="v2-documents-sheet-error">
          <span className="v2-documents-error-icon">
            <AlertIcon large />
          </span>
          <span className="v2-documents-error-copy">
            <span className="v2-documents-error-title">資料を削除できませんでした。</span>
            <span className="v2-documents-error-sub">資料は残っています。</span>
          </span>
        </div>
      )}
      <div className="v2-documents-confirm-actions">
        <button
          type="button"
          className="v2-documents-cancel"
          disabled={busy}
          aria-disabled={busy}
          onClick={() => onDeleteCancel(document)}
        >
          やめる
        </button>
        <button
          type="button"
          className="v2-documents-delete-button"
          disabled={busy}
          aria-busy={busy || undefined}
          onClick={() => onDeleteConfirm(document)}
        >
          {!busy && (
            <span className="v2-documents-delete-button-icon">
              <TrashIcon />
            </span>
          )}
          <span>{busy ? "削除しています" : failed ? "もう一度" : "削除する"}</span>
        </button>
      </div>
    </SheetFrame>
  );
};

const AddSheetFields = ({
  sheet,
  onChooseFile,
  onTitleChange,
}: {
  sheet: AddSheetState;
  onChooseFile: () => void;
  onTitleChange: (title: string) => void;
}) => (
  <div className="v2-documents-add-form">
    <div className="v2-documents-selected-file">選んだ文書：{fileTitle(sheet.file)}</div>
    {sheet.error && sheet.error.kind !== "general" ? (
      <div className="v2-documents-sheet-validation">
        <ErrorCard
          {...uploadErrorText(sheet.error.kind)}
          actionLabel="選び直す"
          onAction={onChooseFile}
        />
      </div>
    ) : (
      <>
        <label htmlFor="v2-document-title" className="v2-documents-input-label">
          題（なくてもかまいません）
        </label>
        <input
          id="v2-document-title"
          type="text"
          maxLength={TITLE_MAX}
          value={sheet.title}
          placeholder={fileTitle(sheet.file)}
          className="v2-documents-input"
          disabled={sheet.busy}
          onChange={(event) => onTitleChange(event.currentTarget.value)}
        />
        {!sheet.error && (
          <div className="v2-documents-input-note">題を入れない時は、文書の名前になります。</div>
        )}
      </>
    )}
  </div>
);

const AddSheetGeneralError = ({ sheet }: { sheet: AddSheetState }) => {
  if (sheet.error?.kind !== "general") return null;
  const errorText = uploadErrorText(sheet.error.kind);
  return (
    <>
      <div className="v2-documents-gap-16" aria-hidden="true" />
      <div className="v2-documents-sheet-general-error">
        <div role="alert" className="v2-documents-sheet-error">
          <span className="v2-documents-error-icon">
            <AlertIcon large />
          </span>
          <span className="v2-documents-error-copy">
            <span className="v2-documents-error-title">{errorText.title}</span>
            <span className="v2-documents-error-sub">{errorText.sub}</span>
          </span>
        </div>
      </div>
    </>
  );
};

const AddSheetSubmit = ({
  sheet,
  onSubmitAdd,
}: {
  sheet: AddSheetState;
  onSubmitAdd: () => void;
}) => {
  if (sheet.error && sheet.error.kind !== "general") return null;
  const label = sheet.busy ? "足しています" : sheet.error?.kind === "general" ? "もう一度" : "足す";
  return (
    <>
      <div className="v2-documents-gap-24" aria-hidden="true" />
      <button
        type="button"
        className="v2-documents-primary"
        disabled={sheet.busy}
        aria-busy={sheet.busy || undefined}
        onClick={onSubmitAdd}
      >
        <span>{label}</span>
      </button>
    </>
  );
};

const AddSheet = ({
  sheet,
  onClose,
  onChooseFile,
  onSubmitAdd,
  onTitleChange,
}: {
  sheet: AddSheetState;
  onClose: () => void;
  onChooseFile: () => void;
  onSubmitAdd: () => void;
  onTitleChange: (title: string) => void;
}) => (
  <SheetFrame label="資料を足す" onClose={sheet.busy ? undefined : onClose}>
    <div className="v2-documents-sheet-header">
      <h2 className="v2-documents-sheet-title">資料を足す</h2>
      <button
        type="button"
        aria-label="資料を足すのをやめる"
        className="v2-documents-icon-button is-subtle"
        onClick={onClose}
      >
        <CloseIcon />
      </button>
    </div>
    <AddSheetFields sheet={sheet} onChooseFile={onChooseFile} onTitleChange={onTitleChange} />
    <AddSheetGeneralError sheet={sheet} />
    <AddSheetSubmit sheet={sheet} onSubmitAdd={onSubmitAdd} />
  </SheetFrame>
);

const DocumentSheets = ({
  sheet,
  onClose,
  onChooseFile,
  onSubmitAdd,
  onTitleChange,
  onDeleteRequest,
  onDeleteCancel,
  onDeleteConfirm,
}: {
  sheet: SheetState;
  onClose: () => void;
  onChooseFile: () => void;
  onSubmitAdd: () => void;
  onTitleChange: (title: string) => void;
  onDeleteRequest: (document: CharacterDocument) => void;
  onDeleteCancel: (document: CharacterDocument) => void;
  onDeleteConfirm: (document: CharacterDocument) => void;
}) => {
  if (!sheet) return null;
  if (sheet.type === "detail") {
    return <DetailSheet sheet={sheet} onClose={onClose} onDeleteRequest={onDeleteRequest} />;
  }
  if (sheet.type === "delete") {
    return (
      <DeleteSheet
        sheet={sheet}
        onDeleteCancel={onDeleteCancel}
        onDeleteConfirm={onDeleteConfirm}
      />
    );
  }
  return (
    <AddSheet
      sheet={sheet}
      onClose={onClose}
      onChooseFile={onChooseFile}
      onSubmitAdd={onSubmitAdd}
      onTitleChange={onTitleChange}
    />
  );
};

// ルートの pending で使う軽い形。本体の読み込み状態は characterName が入った上の骨組み。
export const DocumentsRouteLoadingState = ({ characterId }: { characterId: string }) => (
  <div className="v2-documents-page">
    <DocumentsHeader characterId={characterId} />
    <div className="v2-documents-body">
      <DocumentsSkeleton />
    </div>
  </div>
);
