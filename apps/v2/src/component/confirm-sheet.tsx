// 確かめのシートの土台（KIT 6.28 / 6.29）。native の modal dialog に乗せて、
// 背後の操作止めとフォーカスの閉じ込めを任せる。TalkSheet の上にも重ねられる。
import { useEffect, useId, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";

import "./confirm-sheet.css";

export const ConfirmSheet = ({
  title,
  children,
  actions,
  busy = false,
  onDismiss,
}: {
  title: ReactNode;
  children: ReactNode;
  actions: ReactNode;
  // 実行中は Esc でも暗幕でも閉じない
  busy?: boolean;
  onDismiss: () => void;
}) => {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = ref.current;
    const restore = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialog?.showModal();
    // 消す側ではなく、先頭の「やめる」へ置く
    dialog?.querySelector<HTMLElement>(".v2-confirm-actions button")?.focus();
    return () => {
      dialog?.close();
      restore?.focus();
    };
  }, []);

  useEffect(() => {
    // 両方のボタンが押せない間も、フォーカスをシートの中に留める
    if (busy) ref.current?.focus();
  }, [busy]);

  return createPortal(
    <dialog
      ref={ref}
      className="v2-confirm"
      role="alertdialog"
      aria-labelledby={titleId}
      tabIndex={-1}
      // React の合成イベントは portal を越えて親のシートへ届くので、ここで止める
      onCancel={(event) => {
        event.stopPropagation();
        event.preventDefault();
        if (!busy) onDismiss();
      }}
      onClose={(event) => {
        event.stopPropagation();
        const dialog = ref.current;
        // 開いたままの時に届く close は、開発時の effect の付け直し（閉じてすぐ開き直す）の分。
        if (!dialog?.isConnected || dialog.open) return;
        // Esc の連打は cancel を止めても閉じる事がある
        if (busy) dialog.showModal();
        else onDismiss();
      }}
      onClick={(event) => {
        event.stopPropagation();
        if (!busy && event.target === event.currentTarget) onDismiss();
      }}
    >
      <div className="v2-confirm-content">
        <div className="v2-confirm-grabber" aria-hidden="true" />
        <h2 id={titleId}>{title}</h2>
        {children}
        <div className="v2-confirm-actions">{actions}</div>
      </div>
    </dialog>,
    document.body,
  );
};

export const UnsavedConfirmSheet = ({
  onKeep,
  onDiscard,
}: {
  onKeep: () => void;
  onDiscard: () => void;
}) => (
  <ConfirmSheet
    title="保存せずに閉じますか？"
    onDismiss={onKeep}
    actions={
      <>
        <button type="button" className="v2-confirm-discard" onClick={onDiscard}>
          保存せずに閉じる
        </button>
        <button type="button" className="v2-confirm-keep" onClick={onKeep}>
          編集に戻る
        </button>
      </>
    }
  >
    <p className="v2-confirm-body">保存していない変更が消えます。</p>
  </ConfirmSheet>
);
