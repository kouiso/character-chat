import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";

import { Link } from "@tanstack/react-router";
import { characterContentSchema, type CharacterContent } from "@v2/db/character-version";

import {
  EMPTY_CHARACTER_CONTENT,
  readCharacterDraft,
  type CharacterDraft,
} from "../lib/character-draft";
import { CharacterRequestError } from "../lib/character-editor";
import { CHARACTER_LIMIT } from "../lib/character-limit";

import { CharacterAvatarPicker } from "./character-avatar-picker";
import { EditorCard, EditorField, EditorSection } from "./character-field";
import { OpeningField, TagField, tagProblem } from "./character-list-field";
import { CharacterMemorySection } from "./character-memory-section";

export type CharacterFormValue = CharacterContent;

type Section = "basic" | "personality" | "opening" | "look" | "world" | "secret" | "other";

type TextKey = {
  [K in keyof CharacterFormValue]-?: CharacterFormValue[K] extends string ? K : never;
}[keyof CharacterFormValue];

type FieldSpec = {
  key: TextKey;
  label: string;
  section: Section;
  max: number;
  required?: boolean;
  multiline?: boolean;
  note?: ReactNode;
};

const FIELDS: FieldSpec[] = [
  { key: "name", label: "名前", section: "basic", max: CHARACTER_LIMIT.name, required: true },
  {
    key: "tagline",
    label: "ひとこと",
    section: "basic",
    max: CHARACTER_LIMIT.tagline,
    note: "名前の下に出ます。",
  },
  { key: "bio", label: "紹介", section: "basic", max: CHARACTER_LIMIT.bio, multiline: true },
  {
    key: "personality",
    label: "性格",
    section: "personality",
    max: CHARACTER_LIMIT.personality,
    required: true,
    multiline: true,
  },
  {
    key: "speechStyle",
    label: "話し方",
    section: "personality",
    max: CHARACTER_LIMIT.speechStyle,
    required: true,
    multiline: true,
  },
  {
    key: "greeting",
    label: "はじまりのひとこと",
    section: "opening",
    max: CHARACTER_LIMIT.greeting,
    required: true,
    multiline: true,
    note: "会話の最初のセリフです。出会うにも出ます。",
  },
  {
    key: "prologue",
    label: "プロローグ",
    section: "opening",
    max: CHARACTER_LIMIT.prologue,
    multiline: true,
  },
  {
    key: "appearance",
    label: "外見",
    section: "look",
    max: CHARACTER_LIMIT.appearance,
    multiline: true,
    note: "返事の文に使われます。",
  },
  { key: "lookHair", label: "髪", section: "look", max: CHARACTER_LIMIT.look },
  { key: "lookEyes", label: "目", section: "look", max: CHARACTER_LIMIT.look },
  { key: "lookBody", label: "体型", section: "look", max: CHARACTER_LIMIT.look },
  { key: "lookOutfit", label: "いつもの服", section: "look", max: CHARACTER_LIMIT.look },
  {
    key: "background",
    label: "背景",
    section: "world",
    max: CHARACTER_LIMIT.background,
    multiline: true,
  },
  {
    key: "worldSetting",
    label: "世界設定",
    section: "world",
    max: CHARACTER_LIMIT.worldSetting,
    multiline: true,
  },
  {
    key: "privateNotes",
    label: "内容",
    section: "secret",
    max: CHARACTER_LIMIT.privateNotes,
    multiline: true,
    note: (
      <>
        返事には出ますが、
        <br />
        プロフィールには出ません。
      </>
    ),
  },
  {
    key: "userCallName",
    label: "あなたの呼び方（このキャラがあなたを呼ぶ名前）",
    section: "other",
    max: CHARACTER_LIMIT.userCallName,
  },
  {
    key: "userRelationship",
    label: "あなたとの関係性（幼なじみ・上司と部下など）",
    section: "other",
    max: CHARACTER_LIMIT.userRelationship,
    multiline: true,
  },
];

const EMPTY = "まだ入っていません";

const openingSummary = (content: CharacterFormValue): string => {
  const scenes = content.openingScenes.filter((scene) => scene.trim()).length;
  const parts = [
    content.greeting ? "はじまりのひとこと" : "",
    scenes > 0 ? `始まり方 ${scenes} つ` : "",
  ].filter(Boolean);
  return parts.join("・") || EMPTY;
};

const lookValues = (content: CharacterFormValue) => [
  content.lookHair,
  content.lookEyes,
  content.lookBody,
  content.lookOutfit,
];

const summaries = (content: CharacterFormValue) => ({
  basic: [content.name, content.tagline].filter(Boolean).join("・") || EMPTY,
  personality: content.personality || EMPTY,
  opening: openingSummary(content),
  look: content.appearance || lookValues(content).filter(Boolean).join("・") || EMPTY,
  world: content.background || content.worldSetting || EMPTY,
  secret: content.privateNotes ? "入っています" : EMPTY,
});

const isOver = (content: CharacterFormValue, pendingTag: string): boolean =>
  FIELDS.some((field) => (content[field.key] ?? "").length > field.max) ||
  content.openingScenes.some((scene) => scene.length > CHARACTER_LIMIT.openingScene) ||
  content.memoryInstruction.length > CHARACTER_LIMIT.memoryInstruction ||
  tagProblem(content.tags) !== null ||
  pendingTag.trim().length > CHARACTER_LIMIT.tag;

const overSections = (content: CharacterFormValue): Section[] => [
  ...FIELDS.filter((field) => (content[field.key] ?? "").length > field.max).map(
    (field) => field.section,
  ),
  ...(content.openingScenes.some((scene) => scene.length > CHARACTER_LIMIT.openingScene)
    ? (["opening"] as const)
    : []),
  ...(tagProblem(content.tags) !== null ? (["basic"] as const) : []),
];

const missingFields = (content: CharacterFormValue) =>
  FIELDS.filter((field) => field.required && !(content[field.key] ?? "").trim());

type Failure =
  // taken は、この作成 ID の子が違う中身ですでに作られている
  | { kind: "conflict" }
  | { kind: "taken" }
  | { kind: "failed" }
  | { kind: "rejected"; message: string };

const failureOf = (error: unknown): Failure => {
  if (!(error instanceof CharacterRequestError)) return { kind: "failed" };
  if (error.code === "already_created") return { kind: "taken" };
  if (error.status === 409 && error.code !== "avatar_missing") return { kind: "conflict" };
  // 422 は 18 歳未満の確認など、直せる理由がサーバの文にある
  return error.status === 422 || error.status === 409
    ? { kind: "rejected", message: error.message }
    : { kind: "failed" };
};

const SaveButton = ({
  formId,
  failure,
  saving,
  blocked,
  onReload,
}: {
  formId: string;
  failure: Failure | null;
  saving: boolean;
  blocked: boolean;
  onReload: () => void;
}) => {
  if (failure?.kind === "conflict") {
    return (
      <button type="button" className="v2-edit-save" onClick={onReload}>
        読み直す
      </button>
    );
  }
  const idle =
    failure?.kind === "taken"
      ? "新しい子として保存"
      : failure?.kind === "failed"
        ? "もう一度"
        : "保存";
  return (
    <button type="submit" form={formId} className="v2-edit-save" disabled={saving || blocked}>
      {saving ? "保存しています" : idle}
    </button>
  );
};

const FailureCard = ({ failure, createId }: { failure: Failure | null; createId: string }) => {
  // 断られた理由は入力欄の上に出すので、下の帯には出さない
  if (!failure || failure.kind === "rejected") return null;
  if (failure.kind === "conflict") {
    return (
      <EditorCard
        title="ほかの画面で変えた内容があります。"
        note="読み直してから保存してください。"
      />
    );
  }
  if (failure.kind === "taken") {
    return (
      <EditorCard
        title="この子はすでに作られています。"
        note="入れた内容は残っています。"
        action={
          <Link to="/characters/$id" params={{ id: createId }} className="v2-edit-surface">
            作られた子を開く
          </Link>
        }
      />
    );
  }
  return <EditorCard title="キャラを保存できませんでした。" note="入れた内容は残っています。" />;
};

const initialDraft = (
  restored: CharacterDraft | null,
  revision: number,
  baseline: CharacterFormValue,
): CharacterDraft => {
  if (!restored) {
    return { schemaVersion: 1, expectedRevision: revision, content: baseline };
  }
  // 札にする前の下書きはタグを 1 本の文字列で持ち、content.tags は直す前のままだった。
  // この項目が在れば古い形なので、全部消した空文字も含めてこちらを戻す。
  const { tagsText, ...draft } = restored;
  if (tagsText === undefined) return draft;
  const tags = tagsText
    .split(/[\n,、]/)
    .map((tag) => tag.trim())
    .filter(Boolean);
  return { ...draft, content: { ...draft.content, tags } };
};

const readSavedDraft = (draftKey: string): CharacterDraft | null => {
  try {
    return readCharacterDraft(draftKey);
  } catch {
    /* 端末保存が禁止されていても入力は続けられるようにする。 */
    return null;
  }
};

// 入力中の値と、端末に残すつくりかけ。
const useFormDraft = (
  draftKey: string,
  revision: number,
  initial: CharacterFormValue,
  creating: boolean,
) => {
  const [restored] = useState(() => readSavedDraft(draftKey));
  const [createId, setCreateId] = useState(() => restored?.createId ?? crypto.randomUUID());
  const [baseline, setBaseline] = useState(initial);
  const [draft, setDraft] = useState(() => initialDraft(restored, revision, baseline));
  const [savedRevision, setSavedRevision] = useState(revision);
  const [storageError, setStorageError] = useState(false);
  const [persist, setPersist] = useState(false);

  const write = useCallback(
    (id: string = createId) => {
      try {
        const next = creating ? { ...draft, createId: id } : draft;
        localStorage.setItem(draftKey, JSON.stringify(next));
        setStorageError(false);
      } catch {
        setStorageError(true);
      }
    },
    [draftKey, draft, creating, createId],
  );

  useEffect(() => {
    if (persist) write();
  }, [write, persist]);

  // 送る前に作成 ID を端末へ残す。応答を失って読み込み直しても同じ子になる
  const reserve = (id: string) => {
    if (!creating) return;
    write(id);
    setPersist(true);
  };

  const renewId = () => {
    const next = crypto.randomUUID();
    setCreateId(next);
    return next;
  };

  const change = (next: Partial<CharacterFormValue>) => {
    setPersist(true);
    setDraft((previous) => ({ ...previous, content: { ...previous.content, ...next } }));
  };

  const markSaved = (content: CharacterFormValue, next: number) => {
    setPersist(false);
    setSavedRevision(next);
    setBaseline(content);
    setDraft({ schemaVersion: 1, expectedRevision: next, content });
    try {
      localStorage.removeItem(draftKey);
    } catch {
      setStorageError(true);
    }
  };

  return {
    content: draft.content,
    createId,
    reserve,
    renewId,
    expectedRevision: draft.expectedRevision,
    // 別の画面で保存された後の古い下書きは、送る前に分かる
    stale: draft.expectedRevision !== savedRevision,
    dirty: JSON.stringify(draft.content) !== JSON.stringify(baseline),
    restored: restored !== null,
    storageError,
    change,
    markSaved,
  };
};

const useOpenSections = (content: CharacterFormValue) => {
  // 上限を超えた値を持つ子は、印が見えるように節を開いておく
  const [open, setOpen] = useState<ReadonlySet<Section>>(() => new Set(overSections(content)));
  const toggle = (section: Section) =>
    setOpen((previous) => {
      const next = new Set(previous);
      if (!next.delete(section)) next.add(section);
      return next;
    });
  const reveal = (sections: Section[]) =>
    setOpen((previous) => new Set([...previous, ...sections]));
  return { open, toggle, reveal };
};

const useSave = (
  form: ReturnType<typeof useFormDraft>,
  onSubmit: (
    value: CharacterFormValue,
    expectedRevision: number,
    createId: string,
  ) => Promise<number>,
  onInvalid: () => void,
) => {
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const submitting = useRef(false);

  const submit = async () => {
    if (submitting.current) return;
    const parsed = characterContentSchema.safeParse(form.content);
    if (!parsed.success) {
      onInvalid();
      return;
    }
    submitting.current = true;
    setSaving(true);
    // 違う中身で使われた ID は送り直さず、新しい子として作る
    const createId = failure?.kind === "taken" ? form.renewId() : form.createId;
    setFailure(null);
    try {
      form.reserve(createId);
      form.markSaved(parsed.data, await onSubmit(parsed.data, form.expectedRevision, createId));
    } catch (cause) {
      setFailure(failureOf(cause));
    } finally {
      submitting.current = false;
      setSaving(false);
    }
  };

  // 打ち直したら前の失敗の札は下ろす。版の食い違いは読み直すまで残る。
  const clearFailure = () =>
    setFailure((current) =>
      current?.kind === "conflict" || current?.kind === "taken" ? current : null,
    );
  const shown: Failure | null = failure ?? (form.stale ? { kind: "conflict" } : null);

  return { saving, failure: shown, submit, clearFailure };
};

const VisibilityField = ({
  value,
  onChange,
}: {
  value: CharacterFormValue["visibility"];
  onChange: (value: CharacterFormValue["visibility"]) => void;
}) => {
  const id = useId();
  return (
    <div className="v2-edit-field">
      <label htmlFor={id}>公開設定</label>
      <select
        id={id}
        aria-label="公開設定"
        value={value}
        onChange={(event) => {
          const next = event.target.value;
          if (next === "private" || next === "shared" || next === "public") onChange(next);
        }}
      >
        <option value="private">非公開</option>
        <option value="shared">限定公開</option>
        <option value="public">公開</option>
      </select>
      <div className="v2-edit-note">
        公開設定は保存のみです。この操作で外部へ公開したりはしません。
      </div>
    </div>
  );
};

// 保存を押した所からは入力欄の上が見えないので、理由の札を画面に入れる
const bringIntoView = (element: HTMLDivElement | null) =>
  element?.scrollIntoView?.({ block: "nearest" });

const FormNotes = ({
  failure,
  restored,
  content,
}: {
  failure: Failure | null;
  restored: boolean;
  content: CharacterFormValue;
}) => (
  <>
    {failure?.kind === "rejected" && (
      <div ref={bringIntoView}>
        <EditorCard title={failure.message} note="入れた内容は残っています。" />
      </div>
    )}
    {restored && <p className="v2-edit-note">前に入れた内容を戻しました。</p>}
    <p className="v2-edit-note">
      保存すると、次に始める会話から変わります。
      <br />
      いまの会話はそのままです。
    </p>
    {content.legacyReconstructed && (
      <p className="v2-edit-note">
        旧設定から再構成した版です。新しく保存する場合は、性格と話し方を入力上限に合わせて整理してください。
      </p>
    )}
  </>
);

type SectionsProps = {
  content: CharacterFormValue;
  change: (next: Partial<CharacterFormValue>) => void;
  open: ReadonlySet<Section>;
  toggle: (section: Section) => void;
  pendingTag: string;
  onPendingTagChange: (value: string) => void;
  showMissing: (field: FieldSpec) => boolean;
};

const CharacterSections = ({
  content,
  change,
  open,
  toggle,
  pendingTag,
  onPendingTagChange,
  showMissing,
}: SectionsProps) => {
  const summary = summaries(content);
  const field = (spec: FieldSpec) => (
    <EditorField
      key={spec.key}
      label={spec.label}
      value={content[spec.key] ?? ""}
      max={spec.max}
      required={spec.required}
      multiline={spec.multiline}
      note={spec.note}
      placeholder={spec.key === "name" ? "名前" : undefined}
      error={showMissing(spec) ? `${spec.label}を入れてください。` : undefined}
      onChange={(value) => change({ [spec.key]: value })}
    />
  );
  const fields = (section: Section) =>
    FIELDS.filter((spec) => spec.section === section && !spec.key.startsWith("look")).map(field);
  const section = (key: Exclude<Section, "other">, title: string, children: ReactNode) => (
    <EditorSection
      title={title}
      summary={summary[key]}
      open={open.has(key)}
      onToggle={() => toggle(key)}
    >
      {children}
    </EditorSection>
  );

  return (
    <>
      {section(
        "basic",
        "きほん",
        <>
          {fields("basic")}
          <TagField
            problem={tagProblem(content.tags)}
            tags={content.tags}
            pending={pendingTag}
            onPendingChange={onPendingTagChange}
            onChange={(tags) => change({ tags })}
          />
        </>,
      )}
      {section("personality", "性格と話し方", fields("personality"))}
      {section(
        "opening",
        "始まり",
        <>
          {fields("opening").slice(0, 1)}
          <OpeningField
            scenes={content.openingScenes}
            onChange={(openingScenes) => change({ openingScenes })}
          />
          {fields("opening").slice(1)}
        </>,
      )}
      {section(
        "look",
        "見た目",
        <>
          {fields("look")}
          <div className="v2-edit-field" role="group" aria-label="絵の見た目">
            <div className="v2-edit-label">絵の見た目</div>
            <div className="v2-edit-note">画像をもらう時と、顔を描き直す時に使われます。</div>
            <div className="v2-edit-note">空のままだと描けません。</div>
            {FIELDS.filter((spec) => spec.key.startsWith("look")).map(field)}
          </div>
        </>,
      )}
      {section("world", "背景と世界", fields("world"))}
      {section("secret", "秘めた面", fields("secret"))}
      <CharacterMemorySection
        defaultOpen={content.memoryInstruction.length > CHARACTER_LIMIT.memoryInstruction}
        value={{
          memoryInstruction: content.memoryInstruction,
          memoryKinds: content.memoryKinds,
        }}
        onChange={change}
      />
      <EditorSection
        title="ほか"
        summary="資料・声・前の設定"
        open={open.has("other")}
        onToggle={() => toggle("other")}
      >
        {fields("other")}
        <VisibilityField
          value={content.visibility}
          onChange={(visibility) => change({ visibility })}
        />
      </EditorSection>
    </>
  );
};

// 打った結果が空なら、保存を押す前でも欄の下に出す
const missingJudge =
  (content: CharacterFormValue, attempted: boolean, dirty: boolean) => (field: FieldSpec) =>
    Boolean(field.required) &&
    !(content[field.key] ?? "").trim() &&
    (attempted || (dirty && field.key === "name"));

const initialContent = (
  initial: CharacterFormValue | undefined,
  initialName: string | undefined,
): CharacterFormValue => initial ?? { ...EMPTY_CHARACTER_CONTENT, name: initialName ?? "" };

// 直す時の行は「ほか」の中。作る時の「つくりかけを削除」は畳まずに出す
const OtherSlot = ({ shown, children }: { shown: boolean; children: ReactNode }) =>
  shown ? children : null;

const FaceRow = ({
  characterId,
  savedAvatar,
  content,
  change,
  onSendingChange,
  onNeedLook,
}: {
  characterId?: string;
  savedAvatar?: CharacterFormValue;
  content: CharacterFormValue;
  change: (next: Partial<CharacterFormValue>) => void;
  onSendingChange: (sending: boolean) => void;
  onNeedLook: () => void;
}) => (
  <CharacterAvatarPicker
    characterId={characterId}
    name={content.name}
    tagline={content.tagline}
    look={{
      hair: content.lookHair,
      eyes: content.lookEyes,
      body: content.lookBody,
      outfit: content.lookOutfit,
    }}
    savedAvatarRef={savedAvatar?.avatarRef ?? null}
    avatarRef={content.avatarRef}
    onChange={(avatarRef) => change({ avatarRef })}
    onSendingChange={onSendingChange}
    onNeedLook={onNeedLook}
  />
);

const SaveBar = ({
  formId,
  createId,
  storageError,
  failure,
  saving,
  blocked,
  avatarSending,
  disabled,
  onReload,
}: {
  formId: string;
  createId: string;
  storageError: boolean;
  failure: Failure | null;
  saving: boolean;
  blocked: boolean;
  avatarSending: boolean;
  disabled: boolean;
  onReload: () => void;
}) => (
  <div className="v2-edit-bar">
    {storageError && (
      <EditorCard title="入れた内容をとっておけません。" note="閉じる前に保存してください。" />
    )}
    <FailureCard failure={failure} createId={createId} />
    {blocked && <EditorCard title="まだ保存できません。" note="印のある所を直してください。" />}
    <SaveButton
      formId={formId}
      failure={failure}
      saving={saving}
      blocked={blocked || avatarSending || disabled}
      onReload={onReload}
    />
  </div>
);

export const CharacterForm = ({
  initial,
  initialName,
  revision,
  draftKey,
  characterId,
  onSubmit,
  onReload,
  onDirtyChange,
  other,
  disabled = false,
}: {
  initial?: CharacterFormValue;
  // 空の状態から来た検索語。既存の下書きがある時は下書きを優先する。
  initialName?: string;
  characterId?: string;
  revision: number;
  draftKey: string;
  disabled?: boolean;
  // 保存できたら新しい版の番号を返す。失敗は投げる。
  onSubmit: (
    value: CharacterFormValue,
    expectedRevision: number,
    createId: string,
  ) => Promise<number>;
  onReload: () => void;
  onDirtyChange?: (dirty: boolean) => void;
  // 「ほか」の節に足す行（資料・声・前の設定など）
  other?: ReactNode;
}) => {
  const formId = useId();
  const form = useFormDraft(draftKey, revision, initialContent(initial, initialName), !characterId);
  const { content, dirty } = form;
  const { open, toggle, reveal } = useOpenSections(content);
  const [pendingTag, setPendingTag] = useState("");
  const [attempted, setAttempted] = useState(false);
  const [avatarSending, setAvatarSending] = useState(false);
  const missing = missingFields(content);
  const save = useSave(form, onSubmit, () => {
    setAttempted(true);
    reveal(missing.map((field) => field.section));
  });
  useEffect(() => onDirtyChange?.(dirty), [dirty, onDirtyChange]);

  const change = (next: Partial<CharacterFormValue>) => {
    save.clearFailure();
    form.change(next);
  };
  const over = isOver(content, pendingTag);
  const blocked = over || (attempted && missing.length > 0);
  const showMissing = missingJudge(content, attempted, dirty);

  return (
    <>
      <form
        id={formId}
        className="v2-character-form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          // 取り込み前の古い avatarRef で保存しない。ボタンの disabled だけでなく送信側でも止める。
          if (!avatarSending && !over) void save.submit();
        }}
      >
        <fieldset disabled={save.saving || disabled}>
          <FaceRow
            characterId={characterId}
            savedAvatar={initial}
            content={content}
            change={change}
            onSendingChange={setAvatarSending}
            onNeedLook={() => reveal(["look"])}
          />
          <FormNotes failure={save.failure} restored={form.restored} content={content} />
          <CharacterSections
            content={content}
            change={change}
            open={open}
            toggle={toggle}
            pendingTag={pendingTag}
            onPendingTagChange={setPendingTag}
            showMissing={showMissing}
          />
        </fieldset>
      </form>
      <OtherSlot shown={!characterId || open.has("other")}>{other}</OtherSlot>
      <SaveBar
        formId={formId}
        createId={form.createId}
        storageError={form.storageError}
        failure={save.failure}
        saving={save.saving}
        blocked={blocked}
        avatarSending={avatarSending}
        disabled={disabled}
        onReload={onReload}
      />
    </>
  );
};
