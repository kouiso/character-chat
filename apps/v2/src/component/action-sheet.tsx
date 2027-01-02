// 一覧の行の「…」で下から出る操作。閉じ込めと Esc は native の modal dialog に任せる。
import { useEffect, useRef, type ReactNode } from "react";

import "./action-sheet.css";

export const ActionSheet = ({
  title,
  closeLabel,
  onClose,
  children,
}: {
  title: string;
  closeLabel: string;
  onClose: () => void;
  children: ReactNode;
}) => {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    const restore = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialog?.showModal();
    return () => {
      dialog?.close();
      restore?.focus();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className="v2-action-sheet"
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="v2-action-sheet-content">
        <div className="v2-make-sheet-grabber" aria-hidden="true" />
        <div className="v2-make-sheet-head">
          <h2>{title}</h2>
          <button
            type="button"
            aria-label={closeLabel}
            className="v2-make-icon-button"
            onClick={onClose}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M6 6l12 12" />
              <path d="M18 6L6 18" />
            </svg>
          </button>
        </div>
        {children}
      </div>
    </dialog>
  );
};

// シートの中の行き先の行に添える矢羽
export const ActionSheetRowArrow = () => (
  <span className="v2-action-sheet-arrow">
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M9 5l7 7-7 7" />
    </svg>
  </span>
);

export const ActionSheetDelete = ({ label, onClick }: { label: string; onClick: () => void }) => (
  <button type="button" className="v2-action-sheet-delete" onClick={onClick}>
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M5 7h14" />
      <path d="M9 7V5h6v2" />
      <path d="M7 7l1 12a1 1 0 0 0 1 1h6a1 1 0 0 0 1-1l1-12" />
    </svg>
    <span>{label}</span>
  </button>
);
