// 下から出る選択シート。開閉とフォーカス移動の振る舞いを画面ごとに複製しない。
import { useEffect, useRef, type KeyboardEvent } from "react";

import { CheckIcon, XIcon } from "./meet-icon";

export type OptionSheetItem<T extends string> = {
  value: T;
  label: string;
  count?: number;
};

const cycleSheetFocus = (event: KeyboardEvent<HTMLDivElement>, dialog: HTMLDivElement | null) => {
  if (!dialog) return;
  const focusable = [
    ...dialog.querySelectorAll<HTMLElement>(
      'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
    ),
  ].filter((element) => !element.hasAttribute("disabled"));
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (!first || !last) return;
  const backward = event.shiftKey && document.activeElement === first;
  const forward = !event.shiftKey && document.activeElement === last;
  if (!backward && !forward) return;
  event.preventDefault();
  (backward ? last : first).focus();
};

export const handleSheetKeyDown = (
  event: KeyboardEvent<HTMLDivElement>,
  dialog: HTMLDivElement | null,
  onClose: () => void,
) => {
  if (event.key === "Escape") {
    onClose();
    return;
  }
  if (event.key === "Tab") cycleSheetFocus(event, dialog);
};

export const OptionSheet = <T extends string>({
  title,
  closeLabel,
  options,
  value,
  onPick,
  onClose,
}: {
  title: string;
  closeLabel: string;
  options: OptionSheetItem<T>[];
  value: T;
  onPick: (value: T) => void;
  onClose: () => void;
}) => {
  const dialogRef = useRef<HTMLDivElement>(null);
  // 開いた時は今選ばれている項へフォーカスを移し、閉じた時は開いた所へ戻す。
  useEffect(() => {
    const restore = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const selected = dialogRef.current?.querySelector<HTMLElement>('[aria-pressed="true"]');
    (selected ?? dialogRef.current)?.focus();
    return () => restore?.focus();
  }, []);

  return (
    <div className="v2-make-scrim" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="v2-make-sheet"
        ref={dialogRef}
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => handleSheetKeyDown(event, dialogRef.current, onClose)}
      >
        <div className="v2-make-sheet-grabber" aria-hidden="true" />
        <div className="v2-make-sheet-head">
          <h2>{title}</h2>
          <button
            type="button"
            aria-label={closeLabel}
            className="v2-make-icon-button"
            onClick={onClose}
          >
            <XIcon />
          </button>
        </div>
        <div className="v2-meet-want-list">
          {options.map((option) => (
            <button
              key={option.value}
              type="button"
              aria-pressed={value === option.value}
              className="v2-meet-want-option"
              onClick={() => onPick(option.value)}
            >
              <span>{option.label}</span>
              {option.count !== undefined && option.count > 0 && (
                <span className="v2-meet-want-count">{option.count} 人</span>
              )}
              {value === option.value && (
                <span className="v2-meet-want-check">
                  <CheckIcon />
                </span>
              )}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};
