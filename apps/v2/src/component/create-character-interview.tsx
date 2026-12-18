// 板 CreateCharacter「話しながら決める」。質問は 2 つ。1 つめは決まった問いに自由入力、
// 2 つめは答えをもとにサーバが用意する（選びやすい例つき）。答えは吹き出しで積み上がり、
// いつでも「ここまででつくる」で下書きの生成へ進める。途中で閉じても答えは端末に残る。
import { useEffect, useId, useRef, useState } from "react";

import { useNavigate } from "@tanstack/react-router";

import { characterDraftKey, writeGeneratedCharacterDraft } from "../lib/character-draft";
import { requestCharacterDraft } from "../lib/character-draft-request";

import { ArrowIcon } from "./make-screen";

const ANSWER_MAX = 500;
const SLOW_MS = 8000;

type InterviewQuestion = {
  question: string;
  choices: string[];
  index: number;
  total: number;
};

type InterviewState =
  | { step: "first" }
  | { step: "loading" }
  | { step: "second"; question: InterviewQuestion }
  | { step: "failed" }
  | { step: "creating" };

type InterviewAnswer = { question: string; answer: string };

const FIRST_QUESTION = "どんな子に会いたいですか？";

const interviewStoreKey = (ownerUserId: string): string =>
  `v2-create-interview:${encodeURIComponent(ownerUserId)}`;

type StoredInterview = {
  firstAnswer: string;
  committed: boolean;
  question: InterviewQuestion | null;
};

const readStoredInterview = (ownerUserId: string): StoredInterview => {
  try {
    const raw = localStorage.getItem(interviewStoreKey(ownerUserId));
    if (!raw) return { firstAnswer: "", committed: false, question: null };
    const parsed = JSON.parse(raw) as Partial<StoredInterview>;
    return {
      firstAnswer: typeof parsed.firstAnswer === "string" ? parsed.firstAnswer : "",
      committed: parsed.committed === true,
      question: parsed.question ?? null,
    };
  } catch {
    return { firstAnswer: "", committed: false, question: null };
  }
};

const writeStoredInterview = (ownerUserId: string, value: StoredInterview): void => {
  try {
    localStorage.setItem(interviewStoreKey(ownerUserId), JSON.stringify(value));
  } catch {
    // 端末に残せなくても画面の入力は消えないよう、そのまま続ける。
  }
};

const requestNextQuestion = async (
  keywords: string,
  answers: InterviewAnswer[],
  signal: AbortSignal,
): Promise<{ ok: true; question: InterviewQuestion } | { ok: false }> => {
  try {
    const res = await fetch("/api/characters/interview", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ keywords, answers }),
      signal,
    });
    if (!res.ok) return { ok: false };
    const body: unknown = await res.json().catch(() => null);
    if (typeof body !== "object" || body === null) return { ok: false };
    const candidate = body as Partial<InterviewQuestion>;
    if (
      typeof candidate.question !== "string" ||
      !Array.isArray(candidate.choices) ||
      typeof candidate.index !== "number" ||
      typeof candidate.total !== "number"
    ) {
      return { ok: false };
    }
    return {
      ok: true,
      question: {
        question: candidate.question,
        choices: candidate.choices.filter((choice): choice is string => typeof choice === "string"),
        index: candidate.index,
        total: candidate.total,
      },
    };
  } catch {
    return { ok: false };
  }
};

export const CreateCharacterInterview = ({ ownerUserId }: { ownerUserId: string }) => {
  const navigate = useNavigate();
  const inputId = useId();
  const stored = useRef<StoredInterview | null>(null);
  if (stored.current === null) stored.current = readStoredInterview(ownerUserId);
  const [firstAnswer, setFirstAnswer] = useState(stored.current.firstAnswer);
  const [committed, setCommitted] = useState(stored.current.committed);
  const [state, setState] = useState<InterviewState>(
    stored.current.question
      ? { step: "second", question: stored.current.question }
      : { step: "first" },
  );
  const [slow, setSlow] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const controller = useRef<AbortController | null>(null);

  useEffect(
    () => () => {
      controller.current?.abort();
    },
    [],
  );

  useEffect(() => {
    writeStoredInterview(ownerUserId, {
      firstAnswer,
      committed,
      question: state.step === "second" ? state.question : null,
    });
  }, [ownerUserId, firstAnswer, committed, state]);

  const firstAnswers = (): InterviewAnswer[] =>
    firstAnswer.trim() === "" ? [] : [{ question: FIRST_QUESTION, answer: firstAnswer.trim() }];

  const askSecond = async () => {
    if (state.step !== "first" && state.step !== "failed") return;
    setCommitted(true);
    const current = new AbortController();
    controller.current = current;
    setState({ step: "loading" });
    setSlow(false);
    const timer = setTimeout(() => setSlow(true), SLOW_MS);
    const result = await requestNextQuestion("", firstAnswers(), current.signal);
    clearTimeout(timer);
    if (current.signal.aborted) return;
    if (!result.ok) {
      setState({ step: "failed" });
      return;
    }
    setState({ step: "second", question: result.question });
  };

  const createDraft = async (finalAnswers: InterviewAnswer[]) => {
    const current = new AbortController();
    controller.current = current;
    setState({ step: "creating" });
    setCreateError(null);
    const result = await requestCharacterDraft("", current.signal, undefined, finalAnswers);
    if (current.signal.aborted) return;
    if (!result.ok) {
      setCreateError(result.message);
      setState(
        stored.current?.question
          ? { step: "second", question: stored.current.question }
          : { step: "first" },
      );
      return;
    }
    try {
      writeGeneratedCharacterDraft(characterDraftKey(ownerUserId), result.draft);
    } catch {
      setCreateError("下書きを端末へ残せませんでした。答えは残っています。");
      setState({ step: "first" });
      return;
    }
    try {
      localStorage.removeItem(interviewStoreKey(ownerUserId));
    } catch {
      // 消せなくても次回上書きされるので進める。
    }
    await navigate({ to: "/characters/new" });
  };

  const answerSecond = (answer: string) => {
    if (state.step !== "second" || answer.trim() === "") return;
    const next = [...firstAnswers(), { question: state.question.question, answer: answer.trim() }];
    void createDraft(next);
  };

  const skipToCreate = () => {
    void createDraft(firstAnswers());
  };

  const stopWaiting = () => {
    controller.current?.abort();
    setState({ step: "first" });
  };

  if (state.step === "creating") {
    return (
      <div className="v2-make-body">
        <output>つくっています</output>
      </div>
    );
  }
  const showBubble = committed && firstAnswer.trim() !== "";
  if (state.step === "second") {
    return (
      <SecondStepView
        question={state.question}
        firstAnswer={showBubble ? firstAnswer : null}
        errorMessage={createError}
        onAnswer={answerSecond}
        onSkip={skipToCreate}
      />
    );
  }
  if (state.step === "loading" || state.step === "failed") {
    return (
      <WaitingStepView
        failed={state.step === "failed"}
        slow={slow}
        firstAnswer={showBubble ? firstAnswer : null}
        onStop={stopWaiting}
        onRetry={() => void askSecond()}
        onSkip={skipToCreate}
      />
    );
  }
  return (
    <FirstStepView
      inputId={inputId}
      value={firstAnswer}
      errorMessage={createError}
      onChange={setFirstAnswer}
      onNext={() => void askSecond()}
      onSkip={skipToCreate}
    />
  );
};

const SkipLink = ({ onSkip }: { onSkip: () => void }) => (
  <button type="button" className="v2-make-quiet-link" onClick={onSkip}>
    ここまででつくる
  </button>
);

const FirstStepView = ({
  inputId,
  value,
  errorMessage,
  onChange,
  onNext,
  onSkip,
}: {
  inputId: string;
  value: string;
  errorMessage: string | null;
  onChange: (next: string) => void;
  onNext: () => void;
  onSkip: () => void;
}) => (
  <div className="v2-make-body">
    <p className="v2-wizard-steps" aria-label="質問の進み具合">
      1 / 2
    </p>
    <SkipLink onSkip={onSkip} />
    <label className="v2-make-label" htmlFor={inputId}>
      {FIRST_QUESTION}
    </label>
    <p className="v2-make-note">雰囲気だけでも大丈夫です。</p>
    <textarea
      id={inputId}
      className="v2-make-input"
      rows={3}
      value={value}
      maxLength={ANSWER_MAX}
      onChange={(event) => onChange(event.target.value)}
    />
    <p className="v2-make-note">
      <span className="v2-wizard-count">{value.length} / 500</span>
    </p>
    <button type="button" className="v2-make-primary" onClick={onNext}>
      <span>つぎへ</span>
      <ArrowIcon />
    </button>
    <ErrorNote message={errorMessage} />
  </div>
);

const AnswerBubble = ({ firstAnswer }: { firstAnswer: string | null }) => {
  if (firstAnswer === null) return null;
  return <p className="v2-make-note">{firstAnswer}</p>;
};

const SecondStepView = ({
  question,
  firstAnswer,
  errorMessage,
  onAnswer,
  onSkip,
}: {
  question: InterviewQuestion;
  firstAnswer: string | null;
  errorMessage: string | null;
  onAnswer: (answer: string) => void;
  onSkip: () => void;
}) => (
  <div className="v2-make-body">
    <p className="v2-wizard-steps" aria-label="質問の進み具合">
      2 / 2
    </p>
    <p className="v2-make-note">質問はこれで最後です</p>
    <SkipLink onSkip={onSkip} />
    <p className="v2-make-label">{FIRST_QUESTION}</p>
    <AnswerBubble firstAnswer={firstAnswer} />
    <p className="v2-make-note">いいですね。ひとつだけ聞かせてください。</p>
    <p className="v2-make-label">{question.question}</p>
    <div className="v2-make-template">
      {question.choices.map((choice) => (
        <button
          key={choice}
          type="button"
          className="v2-make-chip"
          onClick={() => onAnswer(choice)}
        >
          <span>{choice}</span>
        </button>
      ))}
    </div>
    <ErrorNote message={errorMessage} />
  </div>
);

const WaitingStepView = ({
  failed,
  slow,
  firstAnswer,
  onStop,
  onRetry,
  onSkip,
}: {
  failed: boolean;
  slow: boolean;
  firstAnswer: string | null;
  onStop: () => void;
  onRetry: () => void;
  onSkip: () => void;
}) => (
  <div className="v2-make-body">
    <p className="v2-wizard-steps" aria-label="質問の進み具合">
      1 / 2
    </p>
    <output>{failed ? "質問を待っています" : "質問を用意しています"}</output>
    <SkipLink onSkip={onSkip} />
    <p className="v2-make-label">{FIRST_QUESTION}</p>
    <AnswerBubble firstAnswer={firstAnswer} />
    {!failed && slow && <p className="v2-make-note">少し時間がかかっています</p>}
    {!failed && (
      <button type="button" className="v2-make-quiet-link" onClick={onStop}>
        止める
      </button>
    )}
    {failed && (
      <>
        <p className="v2-make-note" role="alert">
          次の質問を用意できませんでした。入れた内容は残っています。
        </p>
        <button type="button" className="v2-make-primary" onClick={onRetry}>
          <span>もう一度</span>
        </button>
      </>
    )}
  </div>
);

const ErrorNote = ({ message }: { message: string | null }) => {
  if (message === null) return null;
  return (
    <p className="v2-make-note" role="alert">
      {message}
    </p>
  );
};
