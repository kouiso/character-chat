// 板 CreateResult「できあがり」。できた子を読み、ことばで直し、話しはじめる。
// 通信は呼ぶ側（create-result-flow.tsx）が持ち、ここは押した後の待ちと失敗だけを持つ。
import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from "react";

import { ActionSheet, ActionSheetDelete } from "./action-sheet";
import { CharCount } from "./char-count";
import { ConfirmSheet } from "./confirm-sheet";
import { DeleteConfirmSheet } from "./delete-confirm-sheet";
import { ArrowIcon, ChevronIcon } from "./make-screen";
import { AlertIcon, BackIcon, RefreshIcon } from "./screen-state";

import type { CharacterContent } from "@v2/db/character-version";

import "./create-result.css";
import "./make-screen.css";

const FEEDBACK_MAX = 500;
// 会話の入力欄（chat-view.tsx）と同じ伸び方
const FEEDBACK_MAX_HEIGHT_PX = 180;

export type SaveStart = "talk" | "choose";
export type Taken = { open(): void };
export type FaceState = "idle" | "drawing" | "failed";
// raw は確かめた時点の端末の中身。その後に書き換わった物は置き換えない
export type OtherDraft = {
  read(): { name: string; raw: string | null };
  replace(raw: string | null): void;
};

export const ResultCard = ({
  title,
  note,
  children,
}: {
  title: string;
  note?: ReactNode;
  children?: ReactNode;
}) => (
  <div role="alert" className="v2-result-card">
    <div className="v2-result-card-head">
      <span className="v2-result-card-icon">
        <AlertIcon />
      </span>
      <span>
        <span className="v2-result-card-title">{title}</span>
        {note && <span className="v2-result-note">{note}</span>}
      </span>
    </div>
    {children && <div className="v2-result-card-actions">{children}</div>}
  </div>
);

export const RetryButton = ({
  label = "もう一度",
  disabled,
  onClick,
}: {
  label?: string;
  disabled?: boolean;
  onClick(): void;
}) => (
  <button type="button" className="v2-result-press" disabled={disabled} onClick={onClick}>
    <RefreshIcon />
    <span>{label}</span>
  </button>
);

export const ProgressCard = ({
  title,
  action,
  children,
}: {
  title: ReactNode;
  // 題と同じ行の右に置く操作
  action?: ReactNode;
  children?: ReactNode;
}) => (
  <div role="status" className="v2-result-progress">
    <div className="v2-result-progress-head">
      <span>{title}</span>
      {action}
    </div>
    <div className="v2-result-progress-bar" aria-hidden="true">
      <span />
    </div>
    {children}
  </div>
);

// 押した後の待ちと失敗。二度押しは state の反映を待たずに止める。
const useAction = () => {
  const [state, setState] = useState<"idle" | "busy" | "failed">("idle");
  const [reason, setReason] = useState<string | null>(null);
  const running = useRef(false);
  const run = async (action: () => unknown): Promise<boolean> => {
    if (running.current) return false;
    running.current = true;
    setState("busy");
    setReason(null);
    try {
      await action();
      setState("idle");
      return true;
    } catch (cause) {
      // 断られた理由を画面に出してよい失敗だけ、reason に文を持たせて投げる
      if (cause instanceof Error && cause.name === "ShownError") setReason(cause.message);
      setState("failed");
      return false;
    } finally {
      running.current = false;
    }
  };
  return { state, reason, run };
};

const Section = ({ title, children }: { title: string; children: ReactNode }) => (
  <section className="v2-result-section">
    <h3>{title}</h3>
    {children}
  </section>
);

const Profile = ({ draft }: { draft: CharacterContent }) => {
  const line = draft.tagline || draft.bio;
  return (
    <>
      <div className="v2-result-name">
        <h2>{draft.name}</h2>
        {line && <span className="v2-result-note">{line}</span>}
      </div>
      <div className="v2-result-tags">
        {draft.tags.map((tag) => (
          <span key={tag}>
            <span className="v2-result-hash">#</span>
            {tag}
          </span>
        ))}
      </div>
    </>
  );
};

const Details = ({ draft }: { draft: CharacterContent }) => {
  const [secretOpen, setSecretOpen] = useState(false);
  return (
    <>
      <Section title="はじまりのひとこと">
        <p className="v2-result-bubble">{draft.greeting}</p>
      </Section>
      <Section title="性格と見た目">
        <p>{draft.personality}</p>
        {draft.appearance && <p>{draft.appearance}</p>}
      </Section>
      {draft.prologue && (
        <Section title="始まり方">
          <p>{draft.prologue}</p>
        </Section>
      )}
      {draft.privateNotes && (
        <>
          <button
            type="button"
            className="v2-result-secret"
            aria-expanded={secretOpen}
            onClick={() => setSecretOpen((open) => !open)}
          >
            <span>秘めた面</span>
            <ChevronIcon />
          </button>
          {secretOpen && <p className="v2-result-secret-body">{draft.privateNotes}</p>}
        </>
      )}
    </>
  );
};

const ReviseForm = ({
  text,
  onChange,
  state,
  reason,
  disabled,
  onSend,
  onRetry,
}: {
  text: string;
  onChange(next: string): void;
  state: "idle" | "busy" | "failed";
  reason: string | null;
  disabled: boolean;
  onSend(): void;
  onRetry(): void;
}) => {
  const inputId = useId();
  const over = text.length > FEEDBACK_MAX;
  const busy = state === "busy";
  const canSubmit = !(disabled || busy || over || text.trim() === "");
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    // 高さを一度戻してから scrollHeight を読まないと、文字を消した時に縮まない
    element.style.height = "0px";
    element.style.height = `${Math.min(element.scrollHeight, FEEDBACK_MAX_HEIGHT_PX)}px`;
    element.style.overflowY = element.scrollHeight > FEEDBACK_MAX_HEIGHT_PX ? "auto" : "hidden";
  }, [text]);
  return (
    <form
      className="v2-result-revise"
      onSubmit={(event) => {
        event.preventDefault();
        onSend();
      }}
    >
      <label htmlFor={inputId}>気になる所を、ことばで直す</label>
      {busy && <ProgressCard title="直しています" />}
      {state === "failed" && (
        <ResultCard
          title="キャラを直せませんでした。"
          note={reason ?? "入れた内容は残っています。"}
        >
          <RetryButton disabled={disabled} onClick={onRetry} />
        </ResultCard>
      )}
      <div className="v2-result-revise-row">
        <textarea
          ref={ref}
          id={inputId}
          rows={1}
          aria-label="気になる所を、ことばで直す"
          className={over ? "over" : undefined}
          value={text}
          placeholder={busy ? "つづけて書けます" : undefined}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            if (
              event.key !== "Enter" ||
              event.shiftKey ||
              event.nativeEvent.isComposing ||
              event.nativeEvent.keyCode === 229 ||
              !canSubmit
            )
              return;
            event.preventDefault();
            event.currentTarget.form?.requestSubmit();
          }}
        />
        <button type="submit" aria-label="送信" disabled={!canSubmit}>
          <SendIcon />
        </button>
      </div>
      <CharCount label="ことばで直す文" count={text.length} max={FEEDBACK_MAX} />
    </form>
  );
};

// 板の図像。送りは上向きの矢印、「もっと」は 3 つの点（記号の文字は使わない）
const SendIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden="true">
    <path d="M12 19V5" strokeLinecap="round" />
    <path d="M5.5 11.5L12 5l6.5 6.5" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

const MoreIcon = () => (
  <svg
    className="v2-result-more-icon"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    aria-hidden="true"
  >
    <circle cx="6" cy="12" r="1.1" />
    <circle cx="12" cy="12" r="1.1" />
    <circle cx="18" cy="12" r="1.1" />
  </svg>
);

type Action = ReturnType<typeof useAction>;

const FaceStatus = ({
  state,
  saving,
  onStop,
  onRetry,
}: {
  state: FaceState;
  saving: boolean;
  onStop?(): void;
  onRetry?(): void;
}) => {
  if (state === "idle") return null;
  return (
    <div className={state === "drawing" ? "v2-result-face-state drawing" : "v2-result-face-state"}>
      {state === "drawing" ? (
        <ProgressCard
          title="顔を描いています"
          action={
            <button
              type="button"
              className="v2-result-quiet"
              aria-label="顔を描くのを止める"
              onClick={onStop}
            >
              止める
            </button>
          }
        />
      ) : (
        <ResultCard title="顔を描けませんでした。">
          <RetryButton disabled={saving} onClick={() => onRetry?.()} />
        </ResultCard>
      )}
    </div>
  );
};

const FaceArea = ({
  name,
  face,
  state,
  saving,
  uploading,
  changing,
  saved,
  onBack,
  onStop,
  onDraw,
  onMore,
}: {
  name: string;
  face: string | null;
  state: FaceState;
  saving: boolean;
  uploading: boolean;
  changing: boolean;
  saved: boolean;
  onBack?(): void;
  onStop?(): void;
  onDraw?(): void;
  onMore(): void;
}) => (
  <div className="v2-result-face">
    {face && <img src={face} alt={name} />}
    <div className="v2-result-plate left">
      <button type="button" aria-label="戻る" onClick={onBack} disabled={saving}>
        <BackIcon />
      </button>
      <h1>できあがり</h1>
    </div>
    <div className="v2-result-plate right">
      {state === "idle" && (
        <button
          type="button"
          aria-label="描き直す"
          onClick={onDraw}
          disabled={saving || uploading || saved}
        >
          <RefreshIcon />
          <span>描き直す</span>
        </button>
      )}
      {state === "idle" && <span className="v2-result-divider" aria-hidden="true" />}
      <button
        type="button"
        aria-label="もっと（自分の画像を使う・細かく編集・ぜんぶやり直す）"
        onClick={onMore}
        disabled={saving || changing || uploading || saved}
      >
        <MoreIcon />
      </button>
    </div>
    <FaceStatus state={state} saving={saving || saved} onStop={onStop} onRetry={onDraw} />
  </div>
);

// 置き換えると別の画面で書いた物が消えるので、消える子の名前を見せて 1 回確かめる
const ReplaceSheet = ({
  name,
  onCancel,
  onConfirm,
}: {
  name: string;
  onCancel(): void;
  onConfirm(): void;
}) => (
  <ConfirmSheet
    title="この子で置き換えますか？"
    onDismiss={onCancel}
    actions={
      <>
        <button type="button" className="v2-confirm-cancel" onClick={onCancel}>
          やめる
        </button>
        <button type="button" className="v2-confirm-delete" onClick={onConfirm}>
          置き換える
        </button>
      </>
    }
  >
    <p className="v2-confirm-body">
      {name ? `「${name}」のつくりかけは消えます。` : "前のつくりかけは消えます。"}
      <br />
      元に戻せません。
    </p>
  </ConfirmSheet>
);

const OtherDraftCard = ({ otherDraft, saved }: { otherDraft: OtherDraft; saved: boolean }) => {
  const [asking, setAsking] = useState<ReturnType<OtherDraft["read"]> | null>(null);
  // 保存した子をつくりかけへ書くと、同じ子をもう 1 人つくれてしまう
  if (saved) return null;
  return (
    <>
      <ResultCard title="つくりかけを残せません。" note="別の画面に、つくりかけがあります。">
        <button
          type="button"
          className="v2-result-press"
          onClick={() => setAsking(otherDraft.read())}
        >
          この子で置き換える
        </button>
      </ResultCard>
      {asking && (
        <ReplaceSheet
          name={asking.name}
          onCancel={() => setAsking(null)}
          onConfirm={() => {
            setAsking(null);
            otherDraft.replace(asking.raw);
          }}
        />
      )}
    </>
  );
};

const UploadStatus = ({
  upload,
  disabled,
  onPickAgain,
}: {
  upload: Action;
  disabled: boolean;
  onPickAgain(): void;
}) => {
  if (upload.state === "busy") return <ProgressCard title="顔を送っています" />;
  if (upload.state !== "failed") return null;
  return (
    <ResultCard title={upload.reason ?? "顔を送れませんでした。"}>
      <button type="button" className="v2-result-press" disabled={disabled} onClick={onPickAgain}>
        画像を選び直す
      </button>
    </ResultCard>
  );
};

const Notices = ({
  upload,
  redo,
  faceState,
  storageFailed,
  redoBlocked,
  onRedo,
  saved,
  saving,
  onPickAgain,
  otherDraft,
}: {
  saving: boolean;
  onPickAgain(): void;
  upload: Action;
  redo: Action;
  faceState: FaceState;
  storageFailed: boolean;
  redoBlocked: boolean;
  onRedo(): void;
  saved: boolean;
  otherDraft?: OtherDraft;
}) => (
  <>
    {faceState === "failed" && (
      <p className="v2-result-note v2-result-face-note">
        このまま話せます。顔はあとから描き直せます。
      </p>
    )}
    <UploadStatus upload={upload} disabled={saving || saved} onPickAgain={onPickAgain} />
    {storageFailed && (
      <ResultCard title="つくりかけを残せません。" note="このまま最後まで進めてください。" />
    )}
    {otherDraft && <OtherDraftCard otherDraft={otherDraft} saved={saved} />}
    {redo.state === "busy" && <ProgressCard title="つくっています" />}
    {redo.state === "failed" && (
      <ResultCard
        title="キャラをつくり直せませんでした。"
        note={redo.reason ?? "いまのできあがりは残っています。"}
      >
        <RetryButton disabled={redoBlocked} onClick={onRedo} />
      </ResultCard>
    )}
  </>
);

const TalkButton = ({
  name,
  state,
  retryLabel,
  disabled,
  onTalk,
  onRetry,
}: {
  name: string;
  retryLabel: string;
  state: Action["state"];
  disabled: boolean;
  onTalk(): void;
  onRetry(): void;
}) => {
  if (state === "busy") {
    return (
      <button type="button" className="v2-result-talk" disabled>
        保存しています
      </button>
    );
  }
  if (state === "failed") {
    return (
      <button type="button" className="v2-result-talk" disabled={disabled} onClick={onRetry}>
        {retryLabel}
      </button>
    );
  }
  return (
    <button
      type="button"
      className="v2-result-talk"
      aria-label={`${name}と、すぐ話しはじめる`}
      disabled={disabled}
      onClick={onTalk}
    >
      <span>話す</span>
      <ArrowIcon />
    </button>
  );
};

const SaveBar = ({
  name,
  save,
  saved,
  taken,
  disabled,
  onSave,
}: {
  name: string;
  save: Action;
  saved: boolean;
  taken?: Taken;
  disabled: boolean;
  onSave(start: SaveStart): unknown;
}) => {
  const [start, setStart] = useState<SaveStart>("talk");
  const talk = (next: SaveStart) => {
    setStart(next);
    void save.run(() => onSave(next));
  };
  return (
    // 下の帯の主ボタンは画面の下に固定する（KIT 10.3）。失敗の札も帯と一緒に見せる
    <div className="v2-result-footer">
      {/* 板では失敗の札は区切り線より上にあるので、下の帯の外へ置く */}
      {save.state === "failed" && (
        <div className="v2-result-save-failed">
          {saved ? (
            <ResultCard title="会話を開けませんでした。" note="キャラは保存できています。" />
          ) : taken ? (
            <ResultCard title="この子はすでに作られています。" note="入れた内容は残っています。">
              <button type="button" className="v2-result-press" onClick={taken.open}>
                作られた子を開く
              </button>
            </ResultCard>
          ) : (
            <ResultCard
              title="キャラを保存できませんでした。"
              note={save.reason ?? "入れた内容は残っています。"}
            />
          )}
        </div>
      )}
      <div className="v2-result-actions">
        <TalkButton
          name={name}
          state={save.state}
          retryLabel={taken ? "新しい子として保存" : "もう一度"}
          disabled={disabled}
          onTalk={() => talk("talk")}
          onRetry={() => talk(start)}
        />
        {(save.state === "idle" || (save.state === "failed" && saved)) && (
          <button
            type="button"
            className="v2-result-choose"
            disabled={disabled}
            onClick={() => talk("choose")}
          >
            <span>始まり方を選んで話す</span>
            <ChevronIcon />
          </button>
        )}
      </div>
    </div>
  );
};

type Sheet = "closed" | "menu" | "redo" | "delete";

const MoreMenu = ({
  name,
  onPick,
  onEdit,
  onOpen,
}: {
  name: string;
  onPick(): void;
  onEdit?(): void;
  onOpen(sheet: Sheet): void;
}) => (
  <ActionSheet title={name} closeLabel={`${name}を閉じる`} onClose={() => onOpen("closed")}>
    <div className="v2-result-menu">
      <button
        type="button"
        onClick={() => {
          onOpen("closed");
          onPick();
        }}
      >
        自分の画像を使う
      </button>
      <button
        type="button"
        onClick={() => {
          onOpen("closed");
          onEdit?.();
        }}
      >
        <span>細かく編集</span>
        <ChevronIcon />
      </button>
      <button type="button" onClick={() => onOpen("redo")}>
        ぜんぶやり直す
      </button>
    </div>
    <div className="v2-result-menu">
      <ActionSheetDelete label="つくりかけを削除" onClick={() => onOpen("delete")} />
    </div>
  </ActionSheet>
);

const RedoSheet = ({ onCancel, onConfirm }: { onCancel(): void; onConfirm(): void }) => (
  <ConfirmSheet
    title="ぜんぶやり直しますか？"
    onDismiss={onCancel}
    actions={
      <>
        <button type="button" className="v2-confirm-cancel" onClick={onCancel}>
          やめる
        </button>
        <button type="button" className="v2-confirm-keep" onClick={onConfirm}>
          やり直す
        </button>
      </>
    }
  >
    <p className="v2-confirm-body">
      いまのできあがりは消えます。
      <br />
      最初に入れた内容は残ります。
    </p>
  </ConfirmSheet>
);

const DeleteSheet = ({ onCancel, onDelete }: { onCancel(): void; onDelete?(): boolean }) => (
  <DeleteConfirmSheet
    title="つくりかけを削除しますか？"
    body={["ここまでに入れた内容が消えます。", "元に戻せません。"]}
    failure={{
      message: "つくりかけを削除できませんでした。",
      note: "つくりかけは残っています。",
    }}
    onConfirm={async () => {
      if (onDelete?.() === false) throw new Error("つくりかけを削除できない");
    }}
    onDone={onCancel}
    onClose={onCancel}
  />
);

// 直しの欄の文と送り。失敗した文は欄へ戻す（待つ間に書き足した分があれば、そちらを残す）。
const useRevise = (onRevise: (feedback: string) => unknown, blocked: boolean) => {
  const [text, setText] = useState("");
  const [sent, setSent] = useState("");
  const action = useAction();
  const send = async (value: string) => {
    const over = value.length > FEEDBACK_MAX;
    if (value.trim() === "" || over || blocked || action.state === "busy") return;
    setSent(value);
    setText("");
    if (!(await action.run(() => onRevise(value.trim())))) {
      setText((current) => current || value);
    }
  };
  return {
    text,
    setText,
    state: action.state,
    reason: action.reason,
    send: () => void send(text),
    retry: () => void send(text || sent),
  };
};

const Sheets = ({
  sheet,
  name,
  onOpen,
  onPick,
  onEdit,
  onRedo,
  onDelete,
}: {
  sheet: Sheet;
  name: string;
  onOpen(next: Sheet): void;
  onPick(): void;
  onEdit?(): void;
  onRedo(): void;
  onDelete?(): boolean;
}) => {
  const close = () => onOpen("closed");
  if (sheet === "menu") {
    return <MoreMenu name={name} onPick={onPick} onEdit={onEdit} onOpen={onOpen} />;
  }
  if (sheet === "redo") {
    return (
      <RedoSheet
        onCancel={close}
        onConfirm={() => {
          close();
          onRedo();
        }}
      />
    );
  }
  return sheet === "delete" ? <DeleteSheet onCancel={close} onDelete={onDelete} /> : null;
};

const FaceFileInput = ({
  ref,
  onPick,
}: {
  ref: RefObject<HTMLInputElement | null>;
  onPick(file: File): void;
}) => (
  <input
    ref={ref}
    type="file"
    aria-label="顔にする画像のファイル"
    accept="image/png,image/jpeg,image/webp,image/gif"
    hidden
    onChange={(event) => {
      const file = event.target.files?.[0];
      if (file) onPick(file);
      event.target.value = "";
    }}
  />
);

export const CreateResult = ({
  draft,
  face,
  onSave,
  onRevise,
  onRedo,
  faceState = "idle",
  storageFailed = false,
  saved,
  taken,
  otherDraft,
  onBack,
  onStopFace,
  onDrawFace,
  onPickFace,
  onEdit,
  onDelete,
}: {
  draft: CharacterContent;
  face: string | null;
  onSave(start: SaveStart): unknown;
  onRevise(feedback: string): unknown;
  onRedo(): unknown;
  faceState?: FaceState;
  // つくりかけを端末へ書けなかった
  storageFailed?: boolean;
  // 保存は済んだ。中身を変える操作は受け付けない
  saved?: boolean;
  // この下書きの子が、違う中身ですでに作られている
  taken?: Taken;
  // ある時は、別の画面のつくりかけがあって残せていない
  otherDraft?: OtherDraft;
  onBack?(): void;
  onStopFace?(): void;
  onDrawFace?(): void;
  onPickFace?(file: File): unknown;
  onEdit?(): void;
  // 消せなかった時は false
  onDelete?(): boolean;
}) => {
  const [sheet, setSheet] = useState<Sheet>("closed");
  const fileRef = useRef<HTMLInputElement>(null);
  const save = useAction();
  const redo = useAction();
  const upload = useAction();
  const saving = save.state === "busy";
  const locked = saved === true;
  const reviseBlocked = locked || saving || redo.state === "busy";
  const revise = useRevise(onRevise, reviseBlocked);
  // 直し・やり直しの途中で保存すると、どちらの中身が残ったか分からなくなる
  const changing = revise.state === "busy" || redo.state === "busy";
  // 保存や直しと重ねて下書きを要求すると、どちらの中身が残るか分からない
  const redoBlocked = locked || [save.state, revise.state, upload.state].includes("busy");
  const redraw = () => {
    if (!redoBlocked) void redo.run(onRedo);
  };

  return (
    <main className="v2-make v2-result">
      <FaceArea
        name={draft.name}
        face={face}
        state={faceState}
        saving={saving}
        uploading={upload.state === "busy"}
        changing={changing}
        saved={locked}
        onBack={onBack}
        onStop={onStopFace}
        onDraw={onDrawFace}
        onMore={() => setSheet("menu")}
      />
      <FaceFileInput ref={fileRef} onPick={(file) => void upload.run(() => onPickFace?.(file))} />
      <div className="v2-result-body done">
        <Profile draft={draft} />
        <Notices
          upload={upload}
          redo={redo}
          faceState={faceState}
          storageFailed={storageFailed}
          redoBlocked={redoBlocked}
          onRedo={redraw}
          saved={locked}
          saving={saving}
          onPickAgain={() => fileRef.current?.click()}
          otherDraft={otherDraft}
        />
        <Details draft={draft} />
        <ReviseForm
          text={revise.text}
          onChange={revise.setText}
          state={revise.state}
          reason={revise.reason}
          disabled={reviseBlocked}
          onSend={revise.send}
          onRetry={revise.retry}
        />
      </div>
      <SaveBar
        name={draft.name}
        save={save}
        saved={locked}
        taken={taken}
        disabled={
          saving || changing || upload.state === "busy" || revise.text.length > FEEDBACK_MAX
        }
        onSave={onSave}
      />
      <Sheets
        sheet={sheet}
        name={draft.name}
        onOpen={setSheet}
        onPick={() => fileRef.current?.click()}
        onEdit={onEdit}
        onRedo={redraw}
        onDelete={onDelete}
      />
    </main>
  );
};
