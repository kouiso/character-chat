// 板 Stories「行の「…」」と StoryEdit「右上の「…」」の下からのシート。
import { useEffect, useRef } from "react";

import { XIcon } from "./meet-icon";
import { handleSheetKeyDown } from "./option-sheet";

import "./story-screen.css";

export type StoryAction = {
  label: string;
  icon: React.ReactNode;
  danger?: boolean;
  onSelect: () => void;
};

export const StoryActionSheet = ({
  title,
  actions,
  onClose,
}: {
  title: string;
  actions: StoryAction[];
  onClose: () => void;
}) => {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const restore = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    ref.current?.focus();
    return () => restore?.focus();
  }, []);

  return (
    <div className="v2-make-scrim" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="v2-make-sheet v2-story-sheet"
        ref={ref}
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => handleSheetKeyDown(event, ref.current, onClose)}
      >
        <div className="v2-make-sheet-grabber" aria-hidden="true" />
        <div className="v2-make-sheet-head v2-story-sheet-head">
          <h2>{title}</h2>
          <button
            type="button"
            aria-label="操作を閉じる"
            className="v2-make-icon-button"
            onClick={onClose}
          >
            <XIcon />
          </button>
        </div>
        <div className="v2-make-choice-card">
          {actions.map((action) => (
            <button
              key={action.label}
              type="button"
              className={action.danger ? "v2-make-choice v2-story-danger" : "v2-make-choice"}
              onClick={action.onSelect}
            >
              <span className="v2-story-action-icon">{action.icon}</span>
              <span className="v2-make-choice-name">{action.label}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};
