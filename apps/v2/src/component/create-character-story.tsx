// 板 CreateCharacter「物語からつくる」。物語や設定を貼り付けると、サーバが読み取って
// 登場する子と始まり方を確かめてから下書きを作る。入力は端末に残し、失敗しても消えない。
import { useEffect, useId, useRef, useState } from "react";

import { useNavigate } from "@tanstack/react-router";

import { characterDraftKey, writeGeneratedCharacterDraft } from "../lib/character-draft";
import { requestCharacterDraft } from "../lib/character-draft-request";

import { ArrowIcon } from "./make-screen";

const STORY_MAX = 1000;
const SLOW_MS = 8000;

type ReadResult = {
  name: string;
  beginning: string;
  draft: {
    name: string;
    bio: string;
    personality: string;
    speechStyle: string;
    greeting: string;
    prologue?: string;
  };
};

type StoryState =
  | { step: "input" }
  | { step: "reading" }
  | { step: "confirm"; result: ReadResult }
  | { step: "failed" }
  | { step: "creating" };

const storyStoreKey = (ownerUserId: string): string =>
  `v2-create-story:${encodeURIComponent(ownerUserId)}`;

const readStoredStory = (ownerUserId: string): string => {
  try {
    return localStorage.getItem(storyStoreKey(ownerUserId)) ?? "";
  } catch {
    return "";
  }
};

export const CreateCharacterStory = ({ ownerUserId }: { ownerUserId: string }) => {
  const navigate = useNavigate();
  const inputId = useId();
  const [story, setStory] = useState(() => readStoredStory(ownerUserId));
  const [state, setState] = useState<StoryState>({ step: "input" });
  const [slow, setSlow] = useState(false);
  const [emptyError, setEmptyError] = useState(false);
  const controller = useRef<AbortController | null>(null);

  useEffect(
    () => () => {
      controller.current?.abort();
    },
    [],
  );

  useEffect(() => {
    try {
      localStorage.setItem(storyStoreKey(ownerUserId), story);
    } catch {
      // 端末に残せなくても画面の入力は消えないよう、そのまま続ける。
    }
  }, [ownerUserId, story]);

  const finishWith = (draft: ReadResult["draft"] | null) => {
    setState({ step: "creating" });
    if (draft) {
      try {
        writeGeneratedCharacterDraft(characterDraftKey(ownerUserId), draft);
      } catch {
        setState({ step: "failed" });
        return;
      }
    }
    try {
      localStorage.removeItem(storyStoreKey(ownerUserId));
    } catch {
      // 消せなくても次回上書きされるので進める。
    }
    void navigate({ to: draft ? "/characters/new" : "/characters/create" });
  };

  // 読み取りに失敗した時の「つくる」は、名前と始まり方をおまかせで決める通常の生成へ進む。
  const createOmakase = async () => {
    const current = new AbortController();
    controller.current = current;
    setState({ step: "reading" });
    const result = await requestCharacterDraft("", current.signal);
    if (current.signal.aborted) return;
    if (!result.ok) {
      setState({ step: "failed" });
      return;
    }
    finishWith(result.draft);
  };

  const submit = async () => {
    if (state.step !== "input" && state.step !== "failed") return;
    if (story.trim() === "") {
      setEmptyError(true);
      return;
    }
    setEmptyError(false);
    const current = new AbortController();
    controller.current = current;
    setState({ step: "reading" });
    setSlow(false);
    const timer = setTimeout(() => setSlow(true), SLOW_MS);
    const result = await requestCharacterDraft("", current.signal, undefined, undefined, story);
    clearTimeout(timer);
    if (current.signal.aborted) return;
    if (!result.ok) {
      setState({ step: "failed" });
      return;
    }
    const beginning = result.draft.prologue?.trim() ?? "";
    setState({
      step: "confirm",
      result: {
        name: result.draft.name,
        beginning: beginning === "" ? "（おまかせ）" : beginning,
        draft: result.draft,
      },
    });
  };

  const stopReading = () => {
    controller.current?.abort();
    setState({ step: "input" });
  };

  const overLimit = story.length > STORY_MAX;
  const busy = state.step === "reading" || state.step === "creating";

  if (state.step === "creating") {
    return (
      <div className="v2-make-body">
        <output>つくっています</output>
      </div>
    );
  }
  if (state.step === "confirm") {
    return <ConfirmView result={state.result} onCreate={() => finishWith(state.result.draft)} />;
  }
  return (
    <InputView
      inputId={inputId}
      story={story}
      reading={state.step === "reading"}
      slow={slow}
      failed={state.step === "failed"}
      emptyError={emptyError}
      overLimit={overLimit}
      busy={busy}
      onChange={(next) => {
        setStory(next);
        setEmptyError(false);
      }}
      onSubmit={() => void submit()}
      onStop={stopReading}
      onOmakase={() => void createOmakase()}
    />
  );
};

const ConfirmView = ({ result, onCreate }: { result: ReadResult; onCreate: () => void }) => (
  <div className="v2-make-body">
    <output>読み取りました</output>
    <p className="v2-make-label">登場する子</p>
    <p>{result.name}</p>
    <p className="v2-make-label">始まり方</p>
    <p>{result.beginning}</p>
    <p className="v2-make-note">
      物語のつづきから話すことも、同じ子と別の始まり方で
      <br />
      話すこともできます。
    </p>
    <button type="button" className="v2-make-primary" onClick={onCreate}>
      <span>つくる</span>
      <ArrowIcon />
    </button>
  </div>
);

const ReadingNote = ({ slow, onStop }: { slow: boolean; onStop: () => void }) => (
  <>
    <output>{slow ? "まだ読み取っています" : "読み取っています"}</output>
    {slow && <p className="v2-make-note">このまま待てます。</p>}
    <button type="button" className="v2-make-quiet-link" onClick={onStop}>
      止める
    </button>
  </>
);

const FailedNote = ({ onRetry, onOmakase }: { onRetry: () => void; onOmakase: () => void }) => (
  <>
    <p className="v2-make-note" role="alert">
      物語を読み取れませんでした。入れた内容は残っています。
    </p>
    <button type="button" className="v2-make-primary" onClick={onRetry}>
      <span>もう一度</span>
    </button>
    <p className="v2-make-note">
      このままつくると、名前と始まり方は
      <br />
      おまかせで決めます。
    </p>
    <button type="button" className="v2-make-quiet-link" onClick={onOmakase}>
      つくる
    </button>
  </>
);

const InputView = ({
  inputId,
  story,
  reading,
  slow,
  failed,
  emptyError,
  overLimit,
  busy,
  onChange,
  onSubmit,
  onStop,
  onOmakase,
}: {
  inputId: string;
  story: string;
  reading: boolean;
  slow: boolean;
  failed: boolean;
  emptyError: boolean;
  overLimit: boolean;
  busy: boolean;
  onChange: (next: string) => void;
  onSubmit: () => void;
  onStop: () => void;
  onOmakase: () => void;
}) => (
  <div className="v2-make-body">
    <label className="v2-make-label" htmlFor={inputId}>
      物語や設定を貼り付け
    </label>
    {emptyError && (
      <p className="v2-make-note" role="alert">
        物語か設定を貼ってください。
      </p>
    )}
    <p className="v2-make-note">途中でも、あらすじだけでも大丈夫です。</p>
    <textarea
      id={inputId}
      className="v2-make-input"
      rows={8}
      value={story}
      disabled={busy}
      onChange={(event) => onChange(event.target.value)}
    />
    {overLimit && (
      <p className="v2-make-note" role="alert">
        物語や設定は 1,000 文字までです。いま {story.length.toLocaleString()} 文字です。
      </p>
    )}
    <p className="v2-make-note">
      <span className="v2-wizard-count">{story.length.toLocaleString()} / 1,000</span>
    </p>
    {reading && <ReadingNote slow={slow} onStop={onStop} />}
    {failed && <FailedNote onRetry={onSubmit} onOmakase={onOmakase} />}
    {!reading && !failed && (
      <button type="button" className="v2-make-primary" disabled={overLimit} onClick={onSubmit}>
        <span>つくる</span>
        <ArrowIcon />
      </button>
    )}
  </div>
);
