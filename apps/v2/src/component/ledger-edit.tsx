// いまの場面を直す（板 SceneEdit）。服と持ち物は 1 行 2 欄、できごとは 1 件ずつ。
import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from "react";

import {
  EVENT_MAX_LENGTH,
  isBlankRow,
  lacksWhat,
  type LedgerDraft,
  type PairRow,
} from "./ledger-draft";
import { LedgerAlert } from "./ledger-card";
import { AlertIcon } from "./screen-state";
import { TalkIcon } from "./talk-icon";

export type SaveFailure = "failed" | "offline";

// これより長いできごとには、字数の数えを出す
const ONE_LINE_LENGTH = 24;
const EMPTY_HINT = "空のままの欄は、保存の時に消えます。";

const TextField = ({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) => {
  const id = useId();
  return (
    <div className="v2-scene-field">
      <label htmlFor={id}>{label}</label>
      <input id={id} value={value} onChange={(event) => onChange(event.target.value)} />
    </div>
  );
};

const AddButton = ({ label, onClick }: { label: string; onClick: () => void }) => (
  <button type="button" className="v2-scene-add" onClick={onClick}>
    <TalkIcon name="plus" />
    <span>{label}</span>
  </button>
);

type PairGroupProps = {
  label: string;
  detailLabel: string;
  addLabel: string;
  rows: PairRow[];
  // 保存を押した後だけ、足りない行を指す
  checked: boolean;
  errorText?: string;
  onChange: (rows: PairRow[]) => void;
};

const PairGroup = ({
  label,
  detailLabel,
  addLabel,
  rows,
  checked,
  errorText,
  onChange,
}: PairGroupProps) => {
  const headingId = useId();
  const errorId = useId();
  const invalidAt = checked ? rows.findIndex(lacksWhat) : -1;
  // 板は、足りない行より後ろを「（つづき）」として数え直す
  const rowName = (index: number) =>
    errorText && invalidAt >= 0 && index > invalidAt
      ? `${label}（つづき） ${index - invalidAt}つめ`
      : `${label} ${index + 1}つめ`;
  const set = (index: number, patch: Partial<PairRow>) =>
    onChange(rows.map((row, at) => (at === index ? { ...row, ...patch } : row)));

  return (
    <div role="group" aria-labelledby={headingId} className="v2-scene-group">
      <div id={headingId} className="v2-scene-group-title">
        {label}
      </div>
      {rows.map((row, index) => {
        const invalid = checked && lacksWhat(row);
        return (
          <div key={index} className="v2-scene-group-row">
            <div className="v2-scene-columns">
              <input
                aria-label={`${rowName(index)} なにを`}
                placeholder="なにを"
                value={row.what}
                aria-invalid={invalid || undefined}
                aria-describedby={invalid && errorText ? errorId : undefined}
                onChange={(event) => set(index, { what: event.target.value })}
              />
              <input
                aria-label={`${rowName(index)} ${detailLabel}`}
                placeholder={detailLabel}
                value={row.detail}
                onChange={(event) => set(index, { detail: event.target.value })}
              />
            </div>
            {index === invalidAt && errorText && (
              <p id={errorId} className="v2-scene-error">
                <AlertIcon />
                <span>{errorText}</span>
              </p>
            )}
          </div>
        );
      })}
      {rows.length > 1 && rows.some(isBlankRow) && <p className="v2-scene-hint">{EMPTY_HINT}</p>}
      <AddButton label={addLabel} onClick={() => onChange([...rows, { what: "", detail: "" }])} />
    </div>
  );
};

const EventField = ({
  name,
  value,
  onChange,
}: {
  name: string;
  value: string;
  onChange: (value: string) => void;
}) => {
  const over = value.length > EVENT_MAX_LENGTH;
  const count = value.length.toLocaleString("ja-JP");
  const max = EVENT_MAX_LENGTH.toLocaleString("ja-JP");
  const ref = useRef<HTMLTextAreaElement>(null);
  // 長いできごとは欄を折り返して全部見せる。field-sizing は iOS の WebView に無いので高さを測る。
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    // 折り返す字数は画面の幅で変わるので、1 行の行送りで測った高さで判定する
    element.classList.remove("long");
    element.style.height = "auto";
    element.classList.toggle("long", element.scrollHeight > element.clientHeight);
    const border = element.offsetHeight - element.clientHeight;
    if (element.scrollHeight > 0) element.style.height = `${element.scrollHeight + border}px`;
  }, [value]);
  return (
    <div className="v2-scene-group-row">
      {/* 打っている途中で欄の種類が替わると変換が切れるので、短くても textarea にする */}
      <textarea
        ref={ref}
        rows={1}
        aria-label={name}
        aria-invalid={over || undefined}
        placeholder="なにがあったか"
        value={value}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.preventDefault();
        }}
        onChange={(event) => onChange(event.target.value.replace(/\n/g, ""))}
      />
      {value.length > ONE_LINE_LENGTH && (
        <div className={over ? "v2-scene-count over" : "v2-scene-count"}>
          {over && (
            <p className="v2-scene-error">
              <AlertIcon />
              <span>
                <span>できごとは {max} 文字までです。</span>
                <span>いま {count} 文字です。</span>
              </span>
            </p>
          )}
          <span
            className="v2-scene-count-num"
            role="img"
            aria-label={`${count} 文字。上限は ${max} 文字${over ? "。超えています" : ""}`}
          >
            {over && <AlertIcon />}
            <span>
              {count} / {max}
            </span>
          </span>
        </div>
      )}
    </div>
  );
};

const FailureCard = ({ failure }: { failure: SaveFailure }) =>
  failure === "offline" ? (
    <LedgerAlert
      title="オフラインです。"
      notes={["入れた内容は残っています。", "つながったら、もう一度保存できます。"]}
    />
  ) : (
    <LedgerAlert title="場面を保存できませんでした。" notes={["入れた内容は残っています。"]} />
  );

export const LedgerEdit = ({
  draft,
  saving,
  failure,
  onChange,
  onSave,
}: {
  draft: LedgerDraft;
  saving: boolean;
  failure: SaveFailure | null;
  onChange: (draft: LedgerDraft) => void;
  onSave: () => void;
}) => {
  const formRef = useRef<HTMLFormElement>(null);
  const eventsId = useId();
  // 保存を押した回数。0 の間は足りない行を指さない
  const [attempt, setAttempt] = useState(0);
  const over = draft.events.some((event) => event.length > EVENT_MAX_LENGTH);
  const lacking = [...draft.clothing, ...draft.items].some(lacksWhat);
  const blankEvent = draft.events.length > 1 && draft.events.some((event) => !event.trim());

  useEffect(() => {
    if (attempt > 0) formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [attempt]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (saving) return;
    setAttempt((count) => count + 1);
    if (!over && !lacking) onSave();
  };
  const buttonLabel = () => {
    if (saving) return "保存しています";
    return failure ? "もう一度" : "保存";
  };

  return (
    <form ref={formRef} className="v2-scene-form" onSubmit={submit} noValidate>
      <fieldset disabled={saving}>
        <div className="v2-scene-columns">
          <TextField
            label="場所"
            value={draft.location}
            onChange={(location) => onChange({ ...draft, location })}
          />
          <TextField
            label="時刻"
            value={draft.time}
            onChange={(time) => onChange({ ...draft, time })}
          />
        </div>
        <TextField
          label="居る人"
          value={draft.present}
          onChange={(present) => onChange({ ...draft, present })}
        />
        <PairGroup
          label="服装"
          detailLabel="どんなふうに"
          addLabel="服を足す"
          rows={draft.clothing}
          checked={attempt > 0}
          errorText="なにを着ているかを入れてください。"
          onChange={(clothing) => onChange({ ...draft, clothing })}
        />
        {/* 持ち物の足りない行は、板に文が無いので欄の枠だけで指す */}
        <PairGroup
          label="持ち物"
          detailLabel="どこに"
          addLabel="持ち物を足す"
          rows={draft.items}
          checked={attempt > 0}
          onChange={(items) => onChange({ ...draft, items })}
        />
        <TextField
          label="姿勢"
          value={draft.position}
          onChange={(position) => onChange({ ...draft, position })}
        />
        <div role="group" aria-labelledby={eventsId} className="v2-scene-group">
          <div id={eventsId} className="v2-scene-group-title">
            これまでのできごと
          </div>
          {draft.events.map((value, index) => (
            <EventField
              key={index}
              name={`できごと ${index + 1}つめ`}
              value={value}
              onChange={(next) =>
                onChange({
                  ...draft,
                  events: draft.events.map((item, at) => (at === index ? next : item)),
                })
              }
            />
          ))}
          <p className="v2-scene-hint">
            下にあるものほど、新しいできごとです。{blankEvent && EMPTY_HINT}
          </p>
          <AddButton
            label="できごとを足す"
            onClick={() => onChange({ ...draft, events: [...draft.events, ""] })}
          />
        </div>
      </fieldset>
      {failure && <FailureCard failure={failure} />}
      <div className="v2-scene-submit">
        {!failure && <p className="v2-scene-hint">保存すると、次の返事から反映されます。</p>}
        <button
          type="submit"
          className="v2-scene-save"
          disabled={saving}
          aria-disabled={over || saving || undefined}
        >
          {buttonLabel()}
        </button>
      </div>
    </form>
  );
};
