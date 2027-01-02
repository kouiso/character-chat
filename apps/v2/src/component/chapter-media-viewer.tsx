// 行の小さい絵を大きく見る・クリップを再生する。板に絵は無いが、前の画面で
// できた事なので残す。
import { useEffect, useRef } from "react";

import { XIcon } from "./meet-icon";

export const MediaViewer = ({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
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
      className="v2-chapter-viewer"
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <button type="button" aria-label="閉じる" className="v2-make-icon-button" onClick={onClose}>
        <XIcon />
      </button>
      {children}
    </dialog>
  );
};
