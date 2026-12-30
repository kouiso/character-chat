// 板 CreateWizard「こだわってつくる」（2 段）。態度・仕事・性格・体型と始まり方を選んで
// できあがりの画面でつくる。途中の入力は端末に残し、保存できるまで消さない。
// 「…」のメニューから削除できる。顔は描いてもらう（初期値）か自分の画像を使う。
import { useEffect, useId, useRef, useState } from "react";

import { CreateResultFlow } from "./create-result-flow";
import { useWizardFaceUpload } from "./create-wizard-face-upload";

import type { CharacterDraftInput } from "../lib/character-draft-request";

const DETAIL_MAX = 1000;

// 板の選択肢。語は板のまま変えない。
const ATTITUDES = ["甘々", "ツンデレ", "そっけない", "強気", "受け身"] as const;
const JOBS = ["会社員", "お店の人", "医療の仕事", "自由業"] as const;
const PERSONALITIES = [
  "落ち着いた",
  "明るい",
  "物静か",
  "聞き上手",
  "世話好き",
  "マイペース",
] as const;
const BODY_TYPES = ["背が高い", "小柄", "すらりとした", "がっしり"] as const;
const BEGINNINGS = ["カフェで隣に座った", "偶然の再会", "深夜のコンビニ"] as const;

type WizardInput = {
  attitude: string | null;
  job: string | null;
  personalities: string[];
  bodyType: string | null;
  extra: string;
  beginning: string | null;
  beginningFree: string;
  detail: string;
  faceChoice: "generate" | "upload";
};

const EMPTY_INPUT: WizardInput = {
  attitude: null,
  job: null,
  personalities: [],
  bodyType: null,
  extra: "",
  beginning: null,
  beginningFree: "",
  detail: "",
  faceChoice: "generate",
};

const wizardDraftKey = (ownerUserId: string): string =>
  `v2-create-wizard-draft:${encodeURIComponent(ownerUserId)}`;

const readWizardInput = (ownerUserId: string): WizardInput => {
  try {
    const raw = localStorage.getItem(wizardDraftKey(ownerUserId));
    if (!raw) return EMPTY_INPUT;
    const parsed = JSON.parse(raw) as Partial<WizardInput>;
    return { ...EMPTY_INPUT, ...parsed, personalities: parsed.personalities ?? [] };
  } catch {
    return EMPTY_INPUT;
  }
};

const writeWizardInput = (ownerUserId: string, input: WizardInput): void => {
  try {
    localStorage.setItem(wizardDraftKey(ownerUserId), JSON.stringify(input));
  } catch {
    // 端末に残せなくても入力そのものは消えないよう、そのまま続ける。
  }
};

const clearWizardInput = (ownerUserId: string): boolean => {
  try {
    localStorage.removeItem(wizardDraftKey(ownerUserId));
    return true;
  } catch {
    return false;
  }
};

// 選んだ物を確認画面の欄へ重ねる文章へ組み立てる。性格と態度は人格、体型と「ほかに」は外見、
// こだわりは口調・話し方、始まり方はプロローグへ。名前は確認画面で入れる。
export const composeWizardFields = (input: WizardInput) => {
  const personalityParts = [
    input.job ? `${input.job}をしている` : "",
    input.personalities.length > 0 ? `${input.personalities.join("・")}な性格` : "",
    input.attitude ? `接し方は${input.attitude}` : "",
  ].filter((part) => part !== "");
  const appearanceParts = [input.bodyType ?? "", input.extra.trim()].filter((part) => part !== "");
  const beginning =
    input.beginningFree.trim() !== "" ? input.beginningFree.trim() : (input.beginning ?? "");
  return {
    personality: personalityParts.join("。"),
    appearance: appearanceParts.join("。"),
    speechStyle: input.detail.trim(),
    prologue: beginning === "" ? "" : `${beginning}。`,
  };
};

// 選んだ語はキーワードに、組み立てた文は「いまの下書き」として渡す。こだわりは 1,000 字まで
// 書けて、キーワードの 500 字には入らないため。
export const composeWizardRequest = (input: WizardInput): CharacterDraftInput => {
  const fields = composeWizardFields(input);
  const base = Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== ""));
  const keywords = [input.job, ...input.personalities, input.attitude, input.bodyType]
    .filter(Boolean)
    .join("、");
  return Object.keys(base).length > 0 ? { keywords, base } : { keywords };
};

const ChoiceChips = ({
  label,
  options,
  selected,
  multi,
  onChange,
}: {
  label: string;
  options: readonly string[];
  selected: string | string[] | null;
  multi: boolean;
  onChange: (next: string | string[] | null) => void;
}) => {
  const groupId = useId();
  const isPicked = (option: string) =>
    Array.isArray(selected) ? selected.includes(option) : selected === option;
  const toggle = (option: string) => {
    if (!multi) {
      onChange(selected === option ? null : option);
      return;
    }
    const list = Array.isArray(selected) ? selected : [];
    onChange(list.includes(option) ? list.filter((item) => item !== option) : [...list, option]);
  };
  return (
    <>
      <span className="v2-make-label" id={groupId}>
        {label}
        {multi ? "いくつでも" : ""}
      </span>
      <div role="group" aria-labelledby={groupId} className="v2-make-template">
        {options.map((option) => (
          <button
            key={option}
            type="button"
            className="v2-make-chip"
            aria-pressed={isPicked(option)}
            onClick={() => toggle(option)}
          >
            <span>{option}</span>
          </button>
        ))}
      </div>
    </>
  );
};

const StageOne = ({
  input,
  patch,
  onNext,
}: {
  input: WizardInput;
  patch: (part: Partial<WizardInput>) => void;
  onNext: () => void;
}) => {
  const extraId = useId();
  return (
    <>
      <ChoiceChips
        label="態度"
        options={ATTITUDES}
        selected={input.attitude}
        multi={false}
        onChange={(next) => patch({ attitude: typeof next === "string" ? next : null })}
      />
      <ChoiceChips
        label="仕事"
        options={JOBS}
        selected={input.job}
        multi={false}
        onChange={(next) => patch({ job: typeof next === "string" ? next : null })}
      />
      <ChoiceChips
        label="性格"
        options={PERSONALITIES}
        selected={input.personalities}
        multi
        onChange={(next) => patch({ personalities: Array.isArray(next) ? next : [] })}
      />
      <ChoiceChips
        label="体型"
        options={BODY_TYPES}
        selected={input.bodyType}
        multi={false}
        onChange={(next) => patch({ bodyType: typeof next === "string" ? next : null })}
      />
      <label className="v2-make-label" htmlFor={extraId}>
        ほかに
      </label>
      <input
        id={extraId}
        className="v2-make-input"
        value={input.extra}
        maxLength={500}
        placeholder="例: 眼鏡、関西弁、ほくろ"
        onChange={(event) => patch({ extra: event.target.value })}
      />
      <button type="button" className="v2-make-primary" onClick={onNext}>
        <span>つぎへ</span>
      </button>
    </>
  );
};

type FaceImageState =
  | { kind: "none" }
  | { kind: "picked"; file: File; previewUrl: string }
  | { kind: "shape-error" }
  | { kind: "size-error" };

const FaceImagePicker = ({
  imageState,
  onPick,
  onReplace,
}: {
  imageState: FaceImageState;
  onPick: (file: File) => void;
  onReplace: () => void;
}) => {
  const inputRef = useRef<HTMLInputElement>(null);
  if (imageState.kind === "picked") {
    return (
      <div className="v2-wizard-face-preview">
        <img src={imageState.previewUrl} alt="顔に使う画像の見本" className="v2-wizard-face-img" />
        <span className="v2-make-row-text">
          <span className="v2-make-row-name">この画像を顔にします</span>
          <span className="v2-make-row-note">丸く切り抜いて使います。</span>
        </span>
        <button type="button" className="v2-make-quiet-link" onClick={onReplace}>
          替える
        </button>
      </div>
    );
  }
  return (
    <>
      <button
        type="button"
        className="v2-make-surface-button"
        onClick={() => inputRef.current?.click()}
      >
        <span>画像を選ぶ</span>
      </button>
      <p className="v2-make-note">顔がはっきり写った画像が向いています。</p>
      {imageState.kind === "shape-error" && (
        <p className="v2-make-note" role="alert">
          この形の画像は使えません。写真か絵の画像を選んでください。
        </p>
      )}
      {imageState.kind === "size-error" && (
        <p className="v2-make-note" role="alert">
          画像が大きすぎます。小さめの画像を選んでください。
        </p>
      )}
      <input
        ref={inputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) onPick(file);
          event.target.value = "";
        }}
      />
    </>
  );
};

const StageTwo = ({
  input,
  patch,
  imageState,
  onPickImage,
  onReplaceImage,
  detailLength,
  sending,
  uploadError,
  onCreate,
}: {
  input: WizardInput;
  patch: (part: Partial<WizardInput>) => void;
  imageState: FaceImageState;
  onPickImage: (file: File) => void;
  onReplaceImage: () => void;
  detailLength: number;
  sending: boolean;
  uploadError: string | null;
  onCreate: () => void;
}) => {
  const freeId = useId();
  const detailId = useId();
  const overLimit = detailLength > DETAIL_MAX;
  return (
    // 送っている間に書き足した分は下書きに入らないので、欄ごと止める。
    <fieldset className="v2-wizard-fields" disabled={sending}>
      <ChoiceChips
        label="始まり方"
        options={BEGINNINGS}
        selected={input.beginning}
        multi={false}
        onChange={(next) => patch({ beginning: typeof next === "string" ? next : null })}
      />
      <label className="v2-make-label" htmlFor={freeId}>
        自由に書く
      </label>
      <input
        id={freeId}
        className="v2-make-input"
        value={input.beginningFree}
        maxLength={500}
        placeholder="自由に書く"
        onChange={(event) => patch({ beginningFree: event.target.value })}
      />
      <label className="v2-make-label" htmlFor={detailId}>
        こだわり
      </label>
      <textarea
        id={detailId}
        className="v2-make-input"
        rows={4}
        value={input.detail}
        onChange={(event) => patch({ detail: event.target.value })}
      />
      <p className="v2-make-note">書かなくても大丈夫です。</p>
      <p
        className={overLimit ? "v2-make-note v2-wizard-over" : "v2-make-note"}
        role={overLimit ? "alert" : undefined}
      >
        {overLimit
          ? `こだわりは 1,000 文字までです。いま ${detailLength.toLocaleString()} 文字です。`
          : ""}
        <span className="v2-wizard-count">{detailLength.toLocaleString()} / 1,000</span>
      </p>
      <span className="v2-make-label">顔</span>
      <div role="group" aria-label="顔" className="v2-make-template">
        <button
          type="button"
          className="v2-make-chip"
          aria-pressed={input.faceChoice === "generate"}
          onClick={() => patch({ faceChoice: "generate" })}
        >
          <span>描いてもらう</span>
        </button>
        <button
          type="button"
          className="v2-make-chip"
          aria-pressed={input.faceChoice === "upload"}
          onClick={() => patch({ faceChoice: "upload" })}
        >
          <span>自分の画像を使う</span>
        </button>
      </div>
      <p className="v2-make-note">
        できあがりに合わせて顔を描きます。あとから何度でも替えられます。
      </p>
      {input.faceChoice === "upload" && (
        <FaceImagePicker imageState={imageState} onPick={onPickImage} onReplace={onReplaceImage} />
      )}
      {sending && (
        <p className="v2-make-note" role="status">
          顔を送っています
        </p>
      )}
      {uploadError && (
        <p className="v2-make-note v2-wizard-over" role="alert">
          {uploadError}
        </p>
      )}
      <button type="button" className="v2-make-primary" disabled={overLimit} onClick={onCreate}>
        <span>つくる</span>
      </button>
    </fieldset>
  );
};

const DeleteConfirm = ({
  busy,
  failed,
  onCancel,
  onDelete,
}: {
  busy: boolean;
  failed: boolean;
  onCancel: () => void;
  onDelete: () => void;
}) => (
  <div
    role="dialog"
    aria-modal="true"
    aria-labelledby="v2-wizard-delete-title"
    className="v2-wizard-dialog"
  >
    <h2 id="v2-wizard-delete-title">つくりかけを削除しますか？</h2>
    <p>ここまでに入れた内容が消えます。元に戻せません。</p>
    {busy && <p role="status">削除しています</p>}
    {failed && <p role="alert">つくりかけを削除できませんでした。つくりかけは残っています。</p>}
    <div className="v2-wizard-dialog-actions">
      <button type="button" className="v2-make-quiet-link" onClick={onCancel} disabled={busy}>
        やめる
      </button>
      <button type="button" className="v2-make-primary" onClick={onDelete} disabled={busy}>
        <span>{failed ? "もう一度" : "削除する"}</span>
      </button>
    </div>
  </div>
);

export const CreateWizard = ({ ownerUserId }: { ownerUserId: string }) => {
  const [result, setResult] = useState<{
    request: CharacterDraftInput;
    avatarRef: string | null;
  } | null>(null);
  const [stage, setStage] = useState<1 | 2>(1);
  const [input, setInput] = useState<WizardInput>(() => readWizardInput(ownerUserId));
  const [menuOpen, setMenuOpen] = useState(false);
  const [deleteState, setDeleteState] = useState<"closed" | "confirm" | "busy" | "failed">(
    "closed",
  );
  const [imageState, setImageState] = useState<FaceImageState>({ kind: "none" });

  const face = useWizardFaceUpload();

  useEffect(() => {
    writeWizardInput(ownerUserId, input);
  }, [ownerUserId, input]);

  useEffect(
    () => () => {
      if (imageState.kind === "picked") URL.revokeObjectURL(imageState.previewUrl);
    },
    [imageState],
  );

  const patch = (part: Partial<WizardInput>) => {
    if (part.faceChoice) face.clearError();
    setInput((prev) => ({ ...prev, ...part }));
  };

  const pickImage = (file: File) => {
    face.clearError();
    if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type)) {
      setImageState({ kind: "shape-error" });
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setImageState({ kind: "size-error" });
      return;
    }
    if (imageState.kind === "picked") URL.revokeObjectURL(imageState.previewUrl);
    setImageState({ kind: "picked", file, previewUrl: URL.createObjectURL(file) });
  };

  const openResult = (avatarRef: string | null) =>
    setResult({ request: composeWizardRequest(input), avatarRef });

  const finish = () => {
    if (input.faceChoice !== "upload" || imageState.kind !== "picked") {
      openResult(null);
      return;
    }
    setMenuOpen(false);
    setDeleteState("closed");
    void face.upload(imageState.file).then((avatarRef) => avatarRef && openResult(avatarRef));
  };

  const confirmDelete = () => {
    setDeleteState("busy");
    const ok = clearWizardInput(ownerUserId);
    if (!ok) {
      setDeleteState("failed");
      return;
    }
    setInput(EMPTY_INPUT);
    setDeleteState("closed");
    setMenuOpen(false);
    setStage(1);
  };

  const detailLength = input.detail.length;

  if (result) {
    return (
      <CreateResultFlow
        ownerUserId={ownerUserId}
        input={result.request}
        avatarRef={result.avatarRef}
        onBack={() => setResult(null)}
        onFinished={() => clearWizardInput(ownerUserId)}
        onDiscard={() => {
          clearWizardInput(ownerUserId);
          setInput(EMPTY_INPUT);
          setImageState({ kind: "none" });
          setStage(1);
          setResult(null);
        }}
      />
    );
  }

  return (
    <main className="v2-make">
      <div className="v2-make-head">
        <span className="v2-make-head-title">こだわってつくる</span>
        <span className="v2-wizard-steps">{stage} / 2</span>
        <button
          type="button"
          className="v2-make-icon-button"
          aria-label="もっと（つくりかけを削除）"
          aria-expanded={menuOpen}
          disabled={face.sending}
          onClick={() => setMenuOpen((open) => !open)}
        >
          …
        </button>
      </div>
      {menuOpen && (
        <div className="v2-wizard-menu" role="menu">
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setMenuOpen(false);
              setDeleteState("confirm");
            }}
          >
            つくりかけを削除
          </button>
          <p className="v2-make-note">戻るだけなら、つくりかけは残ります。</p>
        </div>
      )}
      <div className="v2-make-body">
        <h1 className="v2-wizard-stage-title">{stage === 1 ? "この子のこと" : "始まり方"}</h1>
        {stage === 1 ? (
          <StageOne input={input} patch={patch} onNext={() => setStage(2)} />
        ) : (
          <StageTwo
            input={input}
            patch={patch}
            imageState={imageState}
            onPickImage={pickImage}
            onReplaceImage={() => {
              face.clearError();
              setImageState({ kind: "none" });
            }}
            detailLength={detailLength}
            sending={face.sending}
            uploadError={face.error}
            onCreate={finish}
          />
        )}
      </div>
      {deleteState !== "closed" && (
        <DeleteConfirm
          busy={deleteState === "busy"}
          failed={deleteState === "failed"}
          onCancel={() => setDeleteState("closed")}
          onDelete={confirmDelete}
        />
      )}
    </main>
  );
};
