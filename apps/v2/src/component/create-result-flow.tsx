// できあがりの画面までの通信。文の下書き（少しずつ受け取る）と顔は別の要求にして、
// 顔の失敗で文を消さない。できた物は端末の下書きに残し、保存の失敗でも失わない。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useNavigate } from "@tanstack/react-router";
import { characterContentSchema, type CharacterContent } from "@v2/db/character-version";

import {
  checkAvatarFile,
  drawAvatar,
  uploadAvatarFile,
  type AvatarLook,
} from "../lib/avatar-client";
import { unsavedAvatarUrl } from "../lib/avatar-url";
import { CHARACTER_LIMIT } from "../lib/character-limit";
import { characterDraftKey, readCharacterDraft, type CharacterDraft } from "../lib/character-draft";
import {
  requestRevisedDraft,
  ShownError,
  streamCharacterDraft,
  type CharacterDraftFields,
  type CharacterDraftInput,
  type CharacterDraftStreamResult,
  type PartialDraft,
} from "../lib/character-draft-request";
import {
  CharacterRequestError,
  createIdHeaders,
  requestCharacter,
  savedCharacterSchema,
} from "../lib/character-editor";

import {
  CreateResult,
  ProgressCard,
  ResultCard,
  RetryButton,
  type FaceState,
  type SaveStart,
} from "./create-result";
import { CheckIcon, ChevronIcon } from "./make-screen";
import { BackIcon, useSlowFlag } from "./screen-state";

const SLOW_MS = 8000;

type Phase =
  | { kind: "generating" }
  | { kind: "failed"; message?: string }
  | { kind: "offline" }
  | { kind: "interrupted" }
  | { kind: "result"; content: CharacterContent };

const NOTHING: PartialDraft = { fields: {}, done: new Set() };

const lookOf = (fields: Partial<CharacterDraftFields>): AvatarLook => {
  const look = {
    hair: fields.lookHair ?? "",
    eyes: fields.lookEyes ?? "",
    body: fields.lookBody ?? "",
    outfit: fields.lookOutfit ?? "",
  };
  // 4 欄が 1 つも無いと描けないので、見た目の文で代える
  return Object.values(look).some(Boolean)
    ? look
    : { ...look, hair: (fields.appearance ?? "").slice(0, 100) };
};

const LIMIT_OF: Record<string, number> = {
  ...CHARACTER_LIMIT,
  lookHair: CHARACTER_LIMIT.look,
  lookEyes: CHARACTER_LIMIT.look,
  lookBody: CHARACTER_LIMIT.look,
  lookOutfit: CHARACTER_LIMIT.look,
};

const fits = (key: string, value: string | string[]): boolean =>
  Array.isArray(value)
    ? value.length <= CHARACTER_LIMIT.tagCount &&
      value.every((tag) => tag.length <= CHARACTER_LIMIT.tag)
    : value.length <= (LIMIT_OF[key] ?? 0);

// 空の欄は持ち越さない。必須の欄が空のまま残ると、次の下書きを上書きして中身にできなくなる
const filled = (value: string | string[]): boolean =>
  Array.isArray(value)
    ? value.length > 0 && value.every((tag) => tag.trim() !== "")
    : value.trim() !== "";

// 上限を超えた欄は残さない。残すと、次の正しい下書きを上書きして保存できなくなる
const completed = ({ fields, done }: PartialDraft): Partial<CharacterDraftFields> =>
  Object.fromEntries(
    Object.entries(fields).filter(
      ([key, value]) => done.has(key) && filled(value) && fits(key, value),
    ),
  );

// 直しに渡すのは下書きの欄だけ。顔の参照などは送らない
const draftFieldsOf = (content: CharacterContent): Partial<CharacterDraftFields> => ({
  name: content.name,
  tagline: content.tagline,
  tags: content.tags,
  lookHair: content.lookHair,
  lookEyes: content.lookEyes,
  lookBody: content.lookBody,
  lookOutfit: content.lookOutfit,
  bio: content.bio,
  personality: content.personality,
  appearance: content.appearance,
  speechStyle: content.speechStyle,
  prologue: content.prologue,
  greeting: content.greeting,
  privateNotes: content.privateNotes,
});

const toContent = (fields: Partial<CharacterDraftFields>, avatarRef: string | null) =>
  characterContentSchema.parse({ ...fields, avatarRef });

const readStored = (key: string): string | null => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};

type DraftState = "kept" | "failed" | "other";

// 端末のつくりかけは 1 つだけなので、この画面が見た物と違う時（別のタブが書いた）は触らない
const useStoredDraft = (key: string, createId: { current: string }) => {
  const [state, setState] = useState<DraftState>("kept");
  const [initial] = useState(() => readStored(key));
  const seen = useRef(initial);
  const owns = useCallback(() => {
    const stored = readStored(key);
    return stored === null || stored === seen.current;
  }, [key]);
  const keep = useCallback(
    (content: CharacterContent): boolean => {
      const write = (): DraftState => {
        if (!owns()) return "other";
        const draft: CharacterDraft = {
          schemaVersion: 1,
          expectedRevision: 0,
          content,
          createId: createId.current,
        };
        const text = JSON.stringify(draft);
        try {
          localStorage.setItem(key, text);
        } catch {
          return "failed";
        }
        seen.current = text;
        return "kept";
      };
      const next = write();
      setState(next);
      return next === "kept";
    },
    [key, createId, owns],
  );
  return {
    state,
    keep,
    peek: () => {
      const raw = readStored(key);
      let name = "";
      try {
        name = readCharacterDraft(key)?.content.name.trim() ?? "";
      } catch {
        // 読めない時は名前を出さずに確かめる
      }
      return { name, raw };
    },
    replace: (content: CharacterContent, raw: string | null) => {
      seen.current = raw;
      keep(content);
    },
    // 別のタブの下書きは消さない。消せなかった時は投げる
    remove: () => {
      if (owns()) localStorage.removeItem(key);
    },
  };
};

const useFace = (uploaded: string | null) => {
  const [face, setFace] = useState<{ state: FaceState; ref: string | null }>({
    state: "idle",
    ref: uploaded,
  });
  const controller = useRef<AbortController | null>(null);
  // 保存先に無かった画像。先に取り込んだ画像でも、この参照には戻さない
  const gone = useRef<string | null>(null);
  const drop = () => {
    gone.current = face.ref;
    setFace({ state: "idle", ref: null });
  };
  const stop = () => {
    controller.current?.abort();
    controller.current = null;
    setFace((current) => ({ ...current, state: "idle" }));
  };
  const draw = async (look: AvatarLook) => {
    controller.current?.abort();
    const current = new AbortController();
    controller.current = current;
    setFace((previous) => ({ ...previous, state: "drawing" }));
    try {
      const ref = await drawAvatar(undefined, look, current.signal);
      if (!current.signal.aborted) setFace({ state: "idle", ref });
    } catch {
      if (!current.signal.aborted) setFace((previous) => ({ ...previous, state: "failed" }));
    }
  };
  const pick = async (file: File) => {
    const rejected = checkAvatarFile(file);
    if (rejected) throw new ShownError(rejected);
    stop();
    try {
      setFace({ state: "idle", ref: await uploadAvatarFile(undefined, file) });
    } catch (cause) {
      throw new ShownError(cause instanceof Error ? cause.message : "顔を送れませんでした。");
    }
  };
  const reset = () => {
    controller.current?.abort();
    controller.current = null;
    setFace({ state: "idle", ref: uploaded === gone.current ? null : uploaded });
  };
  useEffect(() => () => controller.current?.abort(), []);
  return { ...face, draw, pick, stop, reset, drop };
};

// 1 回の生成で顔は 1 回だけ描く。
const faceOnce = (face: ReturnType<typeof useFace>, uploaded: string | null) => {
  let drawing = false;
  const draw = (fields: Partial<CharacterDraftFields>) => {
    if (drawing || uploaded) return;
    drawing = true;
    void face.draw(lookOf(fields));
  };
  // rewritten はサーバが「ここまでの文を捨てる」と知らせた時。欄の有無からは推し量らない
  // （名前の無いつづきや、名前が後に届く流れで、差分のたびに描き直してしまう）
  const follow = ({ fields, done }: PartialDraft, rewritten: boolean) => {
    // 候補が替わって書き直しになったら、顔も描き直す
    if (drawing && rewritten) {
      face.reset();
      drawing = false;
    }
    // 見た目の 4 欄は本文より先に届くので、そろった所で描き始める
    if (done.has("personality")) draw(fields);
  };
  return { draw, follow };
};

const useGeneration = (
  input: CharacterDraftInput,
  uploaded: string | null,
  face: ReturnType<typeof useFace>,
) => {
  const [phase, setPhase] = useState<Phase>({ kind: "generating" });
  const [partial, setPartial] = useState<PartialDraft>(NOTHING);
  const [run, setRun] = useState(0);
  const controller = useRef<AbortController | null>(null);
  const kept = useRef<Partial<CharacterDraftFields>>({});

  // 走らせ直すのは run を進めた時だけなので、中身は描くたびに ref へ置き直す
  const start = useRef<() => () => void>(() => () => undefined);
  start.current = () => {
    const current = new AbortController();
    controller.current = current;
    const drawer = faceOnce(face, uploaded);
    setPhase({ kind: "generating" });
    setPartial(NOTHING);
    const show = (next: PartialDraft): PartialDraft => {
      const shown = { fields: { ...next.fields, ...kept.current }, done: next.done };
      setPartial(shown);
      return shown;
    };
    const onPartial = (next: PartialDraft, rewritten: boolean) => {
      if (!current.signal.aborted) drawer.follow(show(next), rewritten);
    };
    const settle = (result: CharacterDraftStreamResult) => {
      if (current.signal.aborted) return;
      if (result.kind === "done") {
        const fields = { ...input.base, ...result.draft, ...kept.current };
        // 中身にならない下書きで「つくっています」のまま固まらないようにする
        const content = characterContentSchema.safeParse({ ...fields, avatarRef: uploaded });
        if (!content.success) {
          face.reset();
          setPhase({ kind: "failed" });
          return;
        }
        drawer.draw(fields);
        setPhase({ kind: "result", content: content.data });
        return;
      }
      face.reset();
      if (result.kind !== "interrupted") {
        setPhase(result);
        return;
      }
      show(result.partial);
      // 先に残した欄を優先する。画面に出ている値を、後の中断で届いた値に替えない
      kept.current = { ...completed(result.partial), ...kept.current };
      setPhase({ kind: "interrupted" });
    };
    const base = { ...input.base, ...kept.current };
    const request = Object.keys(base).length > 0 ? { ...input, base } : input;
    void streamCharacterDraft(request, current.signal, onPartial).then(settle);
    return () => current.abort();
  };
  useEffect(() => start.current(), [run]);

  return {
    phase,
    partial,
    retry: () => setRun((value) => value + 1),
    stop: () => {
      controller.current?.abort();
      face.reset();
    },
    replace: (fields: Partial<CharacterDraftFields>) =>
      setPhase({ kind: "result", content: toContent(fields, uploaded) }),
  };
};

const FailedHead = ({ onBack }: { onBack(): void }) => (
  <div className="v2-make-head">
    <button type="button" className="v2-make-icon-button" aria-label="戻る" onClick={onBack}>
      <BackIcon />
    </button>
    <h1>新しい子をつくる</h1>
  </div>
);

const PartialSections = ({
  partial: { fields, done },
  missing,
}: {
  partial: PartialDraft;
  missing?: string;
}) => {
  const rows = [
    { title: "名前", texts: [fields.name], done: done.has("name") },
    {
      title: "性格と見た目",
      texts: [fields.personality, fields.appearance],
      done: done.has("appearance"),
    },
    { title: "始まり方", texts: [fields.prologue], done: done.has("prologue") },
    { title: "はじまりのひとこと", texts: [fields.greeting], done: done.has("greeting") },
  ];
  return (
    <>
      {rows.map((row) => {
        const texts = row.texts.filter((text): text is string => Boolean(text));
        return (
          <section key={row.title} className="v2-result-section marked">
            <span
              className={row.done ? "v2-result-mark done" : texts.length ? "v2-result-mark" : ""}
              aria-hidden="true"
            >
              {row.done && <CheckIcon />}
            </span>
            <div className="v2-result-section-head">
              <h2>{row.title}</h2>
              {!missing && !row.done && texts.length > 0 && (
                <span role="status" aria-label="書いています" className="v2-result-writing">
                  <span />
                  <span />
                  <span />
                </span>
              )}
            </div>
            {texts.map((text) => (
              <p key={text} className={row.title === "名前" ? "v2-result-strong" : undefined}>
                {text}
              </p>
            ))}
            {texts.length === 0 &&
              (missing ? (
                <p className="v2-result-missing">{missing}</p>
              ) : (
                <span className="v2-result-skeletons" aria-hidden="true">
                  <span className="v2-result-skeleton" />
                  <span className="v2-result-skeleton" />
                </span>
              ))}
          </section>
        );
      })}
    </>
  );
};

const Generating = ({
  partial,
  drawing,
  onStop,
}: {
  partial: PartialDraft;
  drawing: boolean;
  onStop(): void;
}) => {
  const slow = useSlowFlag(SLOW_MS);
  return (
    <main className="v2-make v2-result">
      <div className="v2-make-head root v2-result-making">
        <h1>つくっています</h1>
        <button type="button" className="v2-result-quiet" onClick={onStop}>
          止める
        </button>
      </div>
      <div className="v2-result-body rows">
        <ProgressCard
          title={
            drawing
              ? slow
                ? "まだ描いています"
                : "顔を描いています"
              : slow
                ? "まだつくっています"
                : "つくっています"
          }
        >
          {slow && <p className="v2-result-note">このまま待てます。</p>}
        </ProgressCard>
        <PartialSections partial={partial} />
        <p className="v2-result-note">
          {!slow && (
            <>
              できた所から読めます。
              <br />
            </>
          )}
          止めても、入れた内容は残ります。
        </p>
      </div>
    </main>
  );
};

const Failure = ({
  phase,
  partial,
  onBack,
  onRetry,
}: {
  phase: Exclude<Phase, { kind: "generating" } | { kind: "result" }>;
  partial: PartialDraft;
  onBack(): void;
  onRetry(): void;
}) => (
  <main className="v2-make v2-result">
    <FailedHead onBack={onBack} />
    <div className={phase.kind === "interrupted" ? "v2-result-body rows" : "v2-result-body"}>
      {phase.kind === "failed" && (
        <ResultCard
          title="キャラをつくれませんでした。"
          note={phase.message ?? "入れた内容は残っています。"}
        >
          <RetryButton onClick={onRetry} />
          <button type="button" className="v2-result-link" onClick={onBack}>
            <span>条件を少し変える</span>
            <ChevronIcon />
          </button>
        </ResultCard>
      )}
      {phase.kind === "offline" && (
        <ResultCard
          title="オフラインです。"
          note={
            <>
              入れた内容は残っています。
              <br />
              つながったら、もう一度つくれます。
            </>
          }
        >
          <RetryButton onClick={onRetry} />
        </ResultCard>
      )}
      {phase.kind === "interrupted" && (
        <>
          <ResultCard title="途中で止まりました。" note="できた所は残っています。">
            <RetryButton label="つづきをつくる" onClick={onRetry} />
          </ResultCard>
          <PartialSections partial={partial} missing="まだできていません" />
        </>
      )}
    </div>
  </main>
);

// 直せる理由がある失敗は、その文を札に出す
const saveErrorOf = (cause: unknown): unknown => {
  if (!(cause instanceof CharacterRequestError)) return cause;
  if (cause.status === 422) return new ShownError(cause.message);
  if (cause.code === "avatar_missing") {
    return new ShownError(
      `${cause.message}上の「描き直す」でも作れます。このまま顔なしでも保存できます。`,
    );
  }
  return cause;
};

export const CreateResultFlow = ({
  ownerUserId,
  input,
  avatarRef = null,
  onBack,
  onFinished,
  onDiscard,
}: {
  ownerUserId: string;
  input: CharacterDraftInput;
  // 先に取り込んだ自分の画像。ある時は描かない
  avatarRef?: string | null;
  // 入力の画面へ戻る
  onBack(): void;
  // 保存できた、または編集の画面へ引き継いだ
  onFinished?(): void;
  // つくりかけを削除した。入れた内容も消して入力の画面へ戻る
  onDiscard(): void;
}) => {
  const navigate = useNavigate();
  const face = useFace(avatarRef);
  const generation = useGeneration(input, avatarRef, face);
  const savedId = useRef<string | null>(null);
  // 保存した後も画面に残るのは会話へ移れなかった時だけ。そこから直しても保存されないので止める
  const [saved, setSaved] = useState(false);
  const request = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      request.current?.abort();
    };
  }, []);

  // 作り直した ID を同じ描画のうちに送信と端末の下書きへ使うので、state ではなく ref で持つ
  const [firstId] = useState(() => crypto.randomUUID());
  const createId = useRef(firstId);
  // この ID の子が、違う中身ですでに作られている
  const [taken, setTaken] = useState(false);
  const stored = useStoredDraft(characterDraftKey(ownerUserId), createId);
  const { keep } = stored;
  const { phase } = generation;
  const content = useMemo(
    () => (phase.kind === "result" ? { ...phase.content, avatarRef: face.ref } : null),
    [phase, face.ref],
  );
  useEffect(() => {
    if (content && !savedId.current) keep(content);
  }, [keep, content]);

  if (phase.kind === "generating") {
    return (
      <Generating
        partial={generation.partial}
        drawing={!avatarRef}
        onStop={() => {
          generation.stop();
          onBack();
        }}
      />
    );
  }
  if (phase.kind !== "result") {
    return (
      <Failure
        phase={phase}
        partial={generation.partial}
        onBack={onBack}
        onRetry={generation.retry}
      />
    );
  }
  if (!content) return null;

  const revised = async (next: CharacterDraftInput) => {
    const current = new AbortController();
    request.current = current;
    const draft = await requestRevisedDraft(next, current.signal);
    current.signal.throwIfAborted();
    return draft;
  };

  const renewTaken = () => {
    if (!taken) return;
    createId.current = crypto.randomUUID();
    setTaken(false);
    // 応答を失って読み込み直しても、同じ新しい子になるように先に残す
    stored.keep(content);
  };

  // 断られた理由ごとに、次に送る中身と ID を直せる状態にする
  const refused = (cause: unknown): unknown => {
    if (cause instanceof CharacterRequestError) {
      if (cause.code === "already_created") setTaken(true);
      if (cause.code === "avatar_missing") face.drop();
    }
    return saveErrorOf(cause);
  };

  const save = async (start: SaveStart) => {
    // 保存できた後に移れなかった時の「もう一度」で、2 人目をつくらない
    if (!savedId.current) {
      // 描いている途中の顔は送る中身に入らないので、後から届いても画面に出さない
      if (face.state === "drawing") face.stop();
      renewTaken();
      try {
        const created = await requestCharacter("/api/characters", savedCharacterSchema, {
          method: "POST",
          headers: createIdHeaders(createId.current),
          body: JSON.stringify(content),
        });
        savedId.current = created.id;
        setSaved(true);
      } catch (cause) {
        throw refused(cause);
      }
      face.stop();
      try {
        stored.remove();
      } catch {
        // 消せなくても次につくる時に上書きされる
      }
      onFinished?.();
    }
    // 保存を待つ間に別の画面へ移っていたら、会話へ連れ戻さない
    if (!mounted.current) return;
    await navigate({
      to: "/chat/$id",
      params: { id: savedId.current },
      // newChat がある時だけ、始まり方を選ぶシートから始まる
      search: start === "choose" ? { newChat: crypto.randomUUID() } : {},
    });
  };

  return (
    <CreateResult
      draft={content}
      face={unsavedAvatarUrl(undefined, content.avatarRef)}
      faceState={face.state}
      storageFailed={stored.state === "failed"}
      saved={saved}
      taken={
        taken
          ? {
              open: () =>
                void navigate({ to: "/characters/$id", params: { id: createId.current } }),
            }
          : undefined
      }
      otherDraft={
        stored.state === "other"
          ? { read: stored.peek, replace: (raw) => stored.replace(content, raw) }
          : undefined
      }
      onSave={save}
      onRevise={async (feedback) => {
        const base = draftFieldsOf(content);
        const draft = await revised({ ...input, base, feedback });
        generation.replace({ ...base, ...draft });
      }}
      onRedo={async () => {
        const draft = await revised(input);
        const fields = { ...input.base, ...draft };
        generation.replace(fields);
        face.reset();
        if (!avatarRef) void face.draw(lookOf(fields));
      }}
      onBack={onBack}
      onStopFace={face.stop}
      onDrawFace={() => void face.draw(lookOf(draftFieldsOf(content)))}
      onPickFace={face.pick}
      onEdit={() => {
        // 書けない時に移ると中身が失われるので、この画面に残る
        if (!stored.keep(content)) return;
        // 中身は編集の画面へ引き継いだので、入力は残さない
        onFinished?.();
        void navigate({ to: "/characters/new" });
      }}
      onDelete={() => {
        try {
          stored.remove();
        } catch {
          return false;
        }
        face.stop();
        onDiscard();
        return true;
      }}
    />
  );
};
