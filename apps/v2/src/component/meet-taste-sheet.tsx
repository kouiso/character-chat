import { useEffect, useRef, useState } from "react";

import { ATTITUDE_CHIPS, RELATION_CHIPS } from "../lib/meet-taste";
import { CheckIcon, XIcon } from "./meet-icon";
import { handleSheetKeyDown } from "./option-sheet";

const ChipGroup = ({
  label,
  row,
  selected,
  onToggle,
}: {
  label: string;
  row: readonly string[];
  selected: readonly string[];
  onToggle: (chip: string) => void;
}) => (
  <div role="group" aria-label={label} className="v2-meet-taste-chips">
    {row.map((chip) => (
      <button
        key={chip}
        type="button"
        aria-pressed={selected.includes(chip)}
        className="v2-meet-chip"
        onClick={() => onToggle(chip)}
      >
        {selected.includes(chip) && (
          <span className="v2-meet-chip-check">
            <CheckIcon />
          </span>
        )}
        <span>{chip}</span>
      </button>
    ))}
  </div>
);

export const MeetTasteSheet = ({
  initial,
  error,
  onDecide,
  onCancel,
}: {
  initial: readonly string[];
  error: string | null;
  onDecide: (tags: string[]) => void;
  onCancel: () => void;
}) => {
  const [selected, setSelected] = useState<string[]>([...initial]);
  const dialogRef = useRef<HTMLDivElement>(null);
  const toggle = (chip: string) =>
    setSelected((prev) => (prev.includes(chip) ? prev.filter((c) => c !== chip) : [...prev, chip]));

  useEffect(() => {
    const restore = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialogRef.current?.querySelector<HTMLElement>("button")?.focus();
    return () => restore?.focus();
  }, []);

  return (
    <div className="v2-make-scrim" onMouseDown={onCancel}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="好みを選ぶ"
        className="v2-make-sheet"
        ref={dialogRef}
        tabIndex={-1}
        onMouseDown={(event) => event.stopPropagation()}
        onKeyDown={(event) => handleSheetKeyDown(event, dialogRef.current, onCancel)}
      >
        <div className="v2-make-sheet-grabber" aria-hidden="true" />
        <div className="v2-make-sheet-head">
          <h2>どんな子と会いたい？</h2>
          <button
            type="button"
            aria-label="好みを選ばずに閉じる"
            className="v2-make-icon-button"
            onClick={onCancel}
          >
            <XIcon />
          </button>
        </div>
        <p className="v2-meet-taste-note">選んだ札の子を先に出します。あとから変えられます。</p>
        <ChipGroup label="状況・関係" row={RELATION_CHIPS} selected={selected} onToggle={toggle} />
        <ChipGroup label="相手の態度" row={ATTITUDE_CHIPS} selected={selected} onToggle={toggle} />
        {error !== null && (
          <p className="v2-meet-taste-note" role="alert">
            {error}
          </p>
        )}
        <div className="v2-meet-taste-actions">
          <button type="button" className="v2-meet-quiet-button" onClick={onCancel}>
            あとで選ぶ
          </button>
          <button
            type="button"
            className="v2-meet-quiet-button primary"
            disabled={selected.length === 0}
            onClick={() => onDecide(selected)}
          >
            この好みで会う
          </button>
        </div>
      </div>
    </div>
  );
};
