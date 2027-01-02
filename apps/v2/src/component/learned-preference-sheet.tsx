// おぼえた好みを 1 つ書き換えるシート（板 LearnedPrefs「行を押した時」ほか）。
import { useEffect, useId, useRef, useState } from "react";

import {
  learnedMaxChars,
  patchPreference,
  PreferenceRejectedError,
  type LearnedEntry,
  type LearnedKey,
} from "../lib/learned-preference";

import { CharCount } from "./char-count";
import { UnsavedConfirmSheet } from "./confirm-sheet";
import { useUnsavedGuard } from "./use-unsaved-guard";

export const PREFERENCE_NAMES: Record<LearnedKey, string> = {
  callName: "呼ばれ方",
  persona: "あなたの人物像",
  likedTags: "よく選ぶ札",
  avoidedTags: "あまり選ばない札",
  scenes: "おすすめの場面",
  voice: "声の好み",
};

const FIELDS: Record<LearnedKey, { kind: "line" | "multiline" | "chips"; notes: string[] }> = {
  callName: {
    kind: "line",
    notes: ["次の返事から、こう呼ばれます。", "空にして保存すると消えます。"],
  },
  persona: {
    kind: "multiline",
    notes: ["どの子にも同じ内容が伝わります。", "空にして保存すると消えます。"],
  },
  likedTags: { kind: "chips", notes: ["出会うで、この札の子が先に出ます。"] },
  avoidedTags: { kind: "chips", notes: [] },
  scenes: { kind: "multiline", notes: ["空にして保存すると消えます。"] },
  voice: { kind: "line", notes: ["空にして保存すると消えます。"] },
};

const TAG_CHOICES = ["再会", "甘々", "初対面", "職場", "年上", "強気", "そっけない"];

const splitTags = (value: string) => value.split("・").filter(Boolean);

const TagChips = ({
  label,
  initial,
  value,
  disabled,
  onChange,
}: {
  label: string;
  initial: string;
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) => {
  // 覚えた札が選択肢の外にあっても外せるようにする
  const choices = [...new Set([...TAG_CHOICES, ...splitTags(initial)])];
  const selected = splitTags(value);
  return (
    <div role="group" aria-label={label} className="v2-pref-chips">
      {choices.map((chip) => {
        const on = selected.includes(chip);
        return (
          <button
            key={chip}
            type="button"
            aria-pressed={on}
            disabled={disabled}
            className="v2-pref-chip"
            onClick={() =>
              onChange(
                (on ? selected.filter((tag) => tag !== chip) : [...selected, chip]).join("・"),
              )
            }
          >
            {on && (
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M5 12.5l4.5 4.5L19 7.5" />
              </svg>
            )}
            <span>{chip}</span>
          </button>
        );
      })}
    </div>
  );
};

const FieldInput = ({
  field,
  initial,
  value,
  readOnly,
  onChange,
}: {
  field: LearnedKey;
  initial: string;
  value: string;
  readOnly: boolean;
  onChange: (value: string) => void;
}) => {
  const name = PREFERENCE_NAMES[field];
  const { kind } = FIELDS[field];
  if (kind === "chips") {
    return (
      <TagChips
        label={name}
        initial={initial}
        value={value}
        disabled={readOnly}
        onChange={onChange}
      />
    );
  }
  const count = [...value.trim()].length;
  const max = learnedMaxChars(field);
  const props = {
    "aria-label": name,
    className: count > max ? "v2-pref-input over" : "v2-pref-input",
    value,
    readOnly,
    onChange: (event: { target: { value: string } }) => onChange(event.target.value),
  };
  return (
    <>
      {kind === "line" ? <input type="text" {...props} /> : <textarea rows={4} {...props} />}
      <CharCount label={name} count={count} max={max} multiline={kind === "multiline"} />
    </>
  );
};

type Failure = { rejected: string | null } | null;

// 失敗の時は案内の代わりに、何が残っているかを出す
const SheetMessage = ({ field, failure }: { field: LearnedKey; failure: Failure }) => {
  if (failure) {
    return (
      <div className="v2-pref-failure" role="alert">
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="12" cy="12" r="8.5" />
          <path d="M12 7.5v5.5M12 16v.5" />
        </svg>
        {failure.rejected === null ? (
          <span>
            <span>{PREFERENCE_NAMES[field]}を保存できませんでした。</span>
            <span>入れた内容は残っています。</span>
          </span>
        ) : (
          <span>
            <span>{failure.rejected}</span>
          </span>
        )}
      </div>
    );
  }
  const { notes } = FIELDS[field];
  if (notes.length === 0) return null;
  return (
    <p className="v2-pref-note">
      {notes.map((note) => (
        <span key={note}>{note}</span>
      ))}
    </p>
  );
};

const saveLabel = (saving: boolean, failure: Failure) => {
  if (saving) return "保存しています";
  return failure && failure.rejected === null ? "もう一度" : "保存";
};

// 二重に送らず、失敗しても打った内容を残す保存
const useSave = (
  field: LearnedKey,
  onDone: (entry: LearnedEntry | null, undoId: string | null) => void,
) => {
  // 送り直しも同じ書き換えとして数え、「元に戻す」で書き換える前へ戻せるようにする
  const [editId] = useState(() => crypto.randomUUID());
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<Failure>(null);
  const running = useRef(false);
  const save = async (value: string) => {
    if (running.current) return;
    running.current = true;
    setSaving(true);
    setFailure(null);
    try {
      const preference = await patchPreference(field, value, editId);
      onDone(preference[field], preference.undoable ? editId : null);
    } catch (error) {
      setFailure({ rejected: error instanceof PreferenceRejectedError ? error.message : null });
    } finally {
      running.current = false;
      setSaving(false);
    }
  };
  return { saving, failure, save, clearFailure: () => setFailure(null) };
};

const useModalDialog = () => {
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
  return ref;
};

export const LearnedPreferenceSheet = ({
  field,
  initial,
  onClose,
  onSaved,
}: {
  field: LearnedKey;
  initial: string;
  onClose: () => void;
  onSaved: (entry: LearnedEntry | null, undoId: string | null) => void;
}) => {
  const [value, setValue] = useState(initial);
  const [confirming, setConfirming] = useState(false);
  const ref = useModalDialog();
  const titleId = useId();
  const { blocker, skip } = useUnsavedGuard(value !== initial);
  const { saving, failure, save, clearFailure } = useSave(field, (entry, undoId) => {
    skip();
    onSaved(entry, undoId);
  });
  const tooLong = [...value.trim()].length > learnedMaxChars(field);
  // 送った保存は止められないので、保存中の移動は確かめを出さずに取りやめる
  useEffect(() => {
    if (saving && blocker.status === "blocked") blocker.reset();
  }, [saving, blocker]);

  const requestClose = () => {
    if (saving) return;
    if (value !== initial) setConfirming(true);
    else onClose();
  };

  return (
    <dialog
      ref={ref}
      className="v2-pref-sheet"
      aria-labelledby={titleId}
      // Esc の 2 回押しは cancel を止めても閉じる事がある（confirm-sheet.tsx と同じ扱い）
      onClose={(event) => {
        const dialog = ref.current;
        // 上に重ねた確かめの close は聞き流す。開き直した後に届く分も同じ
        if (event.target !== dialog || !dialog.isConnected || dialog.open) return;
        if (saving || value !== initial) dialog.showModal();
        requestClose();
      }}
      onCancel={(event) => {
        event.preventDefault();
        requestClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) requestClose();
      }}
    >
      <div className="v2-pref-sheet-content">
        <div className="v2-pref-grabber" aria-hidden="true" />
        <div className="v2-pref-sheet-head">
          <h2 id={titleId}>{PREFERENCE_NAMES[field]}を書き換える</h2>
          <button
            type="button"
            aria-label="書き換えるのをやめる"
            className="v2-pref-icon-button subtle"
            onClick={requestClose}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </div>
        <FieldInput
          field={field}
          initial={initial}
          value={value}
          readOnly={saving}
          onChange={(next) => {
            setValue(next);
            clearFailure();
          }}
        />
        <SheetMessage field={field} failure={failure} />
        <button
          type="button"
          className="v2-pref-save"
          disabled={saving || tooLong}
          onClick={() => void save(value.trim())}
        >
          {saveLabel(saving, failure)}
        </button>
      </div>
      {confirming && (
        <UnsavedConfirmSheet
          onKeep={() => setConfirming(false)}
          onDiscard={() => {
            skip();
            onClose();
          }}
        />
      )}
      {blocker.status === "blocked" && !saving && (
        <UnsavedConfirmSheet onKeep={blocker.reset} onDiscard={blocker.proceed} />
      )}
    </dialog>
  );
};
