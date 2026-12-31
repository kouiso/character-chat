// 板 CharacterEdit の部品: 畳める節、数え付きの欄、赤い札。
import { useId, type ReactNode } from "react";

import { CharCount } from "./char-count";
import { AlertIcon } from "./screen-state";

export const EditorSection = ({
  title,
  summary,
  open,
  onToggle,
  children,
}: {
  title: string;
  summary: string;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) => (
  <section className="v2-edit-section" aria-label={title}>
    <button type="button" className="v2-edit-toggle" aria-expanded={open} onClick={onToggle}>
      <span className="v2-edit-toggle-text">
        <span className="v2-edit-toggle-title">{title}</span>
        {!open && <span className="v2-edit-toggle-summary">{summary}</span>}
      </span>
      <svg
        className="v2-edit-chevron"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M5 9l7 7 7-7" />
      </svg>
    </button>
    {open && <div className="v2-edit-body">{children}</div>}
  </section>
);

export const EditorField = ({
  label,
  value,
  max,
  onChange,
  required = false,
  multiline = false,
  note,
  placeholder,
  error,
}: {
  label: string;
  value: string;
  max: number;
  onChange: (value: string) => void;
  required?: boolean;
  multiline?: boolean;
  note?: ReactNode;
  placeholder?: string;
  error?: string;
}) => {
  const id = useId();
  const invalid = value.length > max || Boolean(error);
  const shared = {
    id,
    value,
    placeholder,
    "aria-label": label,
    "aria-required": required,
    "aria-invalid": invalid,
    onChange: (event: { target: { value: string } }) => onChange(event.target.value),
  };
  return (
    <div className="v2-edit-field">
      <label htmlFor={id}>
        <span>{label}</span>
        {required && <span className="v2-edit-required">必須</span>}
      </label>
      {multiline ? <textarea rows={4} {...shared} /> : <input type="text" {...shared} />}
      {note && <div className="v2-edit-note">{note}</div>}
      {error && (
        <div className="v2-edit-error">
          <span aria-hidden="true">! </span>
          <span>{error}</span>
        </div>
      )}
      <CharCount label={label} count={value.length} max={max} multiline={multiline} />
    </div>
  );
};

export const EditorCard = ({
  title,
  note,
  action,
}: {
  title: string;
  note?: string;
  action?: ReactNode;
}) => (
  <div className="v2-edit-card" role="alert">
    <span className="v2-edit-card-icon">
      <AlertIcon />
    </span>
    <span className="v2-edit-card-text">
      <span>{title}</span>
      {note && <span className="v2-edit-card-note">{note}</span>}
    </span>
    {action}
  </div>
);
