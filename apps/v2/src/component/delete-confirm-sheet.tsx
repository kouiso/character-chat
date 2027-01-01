// #309 板 DeleteConfirm。削除の確かめは全部これを通す。
// 失敗の文は対象ごとの固定文を受け取り、サーバの message は画面に出さない。
import { useRef, useState, type ReactNode } from "react";

import { ConfirmSheet } from "./confirm-sheet";

export type DeleteFailure = {
  message: string;
  note: string;
  // まとめて消して一部が残った時は、本文も残った件数に差し替える
  body?: string[];
};

export type DeleteConfirmSheetProps = {
  title: ReactNode;
  // 1 要素が 1 行
  body: string[];
  // 消す対象の表示（DeleteTargetCard に入れる）
  target?: ReactNode;
  confirmLabel?: "削除する" | "すべて削除する";
  failure: DeleteFailure;
  // 投げたら failure を出す。DeleteFailure を返したら、それを出す
  onConfirm: () => Promise<DeleteFailure | void>;
  onDone: () => void;
  onClose: () => void;
};

export const DeleteTargetCard = ({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) => (
  <div className={className ? `v2-confirm-card ${className}` : "v2-confirm-card"}>{children}</div>
);

const Lines = ({ lines }: { lines: string[] }) => (
  <p className="v2-confirm-body">
    {lines.map((line) => (
      <span key={line}>{line}</span>
    ))}
  </p>
);

export const TrashIcon = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <path d="M5 7h14" />
    <path d="M9 7V5h6v2" />
    <path d="M7 7l1 12a1 1 0 0 0 1 1h6a1 1 0 0 0 1-1l1-12" />
  </svg>
);

const FailureNotice = ({ failure }: { failure: DeleteFailure }) => (
  <div className="v2-confirm-failure" role="alert">
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5v5.5" />
      <path d="M12 16v.5" />
    </svg>
    <span>
      <span>{failure.message}</span>
      <span>{failure.note}</span>
    </span>
  </div>
);

export const DeleteConfirmSheet = ({
  title,
  body,
  target,
  confirmLabel = "削除する",
  failure,
  onConfirm,
  onDone,
  onClose,
}: DeleteConfirmSheetProps) => {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<DeleteFailure | null>(null);
  // 同じ描画の間の二度押しは state では防げない
  const running = useRef(false);

  const run = async () => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    try {
      const rest = await onConfirm();
      if (!rest) {
        onDone();
        return;
      }
      setFailed(rest);
    } catch {
      // 一度出した「残った件数」の本文は、やり直しが丸ごと失敗しても戻さない
      setFailed((before) => ({ ...failure, body: before?.body }));
    }
    running.current = false;
    setBusy(false);
  };

  return (
    <ConfirmSheet
      title={title}
      busy={busy}
      onDismiss={onClose}
      actions={
        <>
          <button type="button" className="v2-confirm-cancel" disabled={busy} onClick={onClose}>
            やめる
          </button>
          <button
            type="button"
            className="v2-confirm-delete"
            disabled={busy}
            onClick={() => void run()}
          >
            {busy ? (
              "削除しています"
            ) : (
              <>
                <TrashIcon />
                <span>{failed ? "もう一度" : confirmLabel}</span>
              </>
            )}
          </button>
        </>
      }
    >
      {target && <div className="v2-confirm-target">{target}</div>}
      <Lines lines={failed?.body ?? body} />
      {failed && !busy && <FailureNotice failure={failed} />}
    </ConfirmSheet>
  );
};
