// 板 CreateCharacter「話しながら決める」。質問は 2 つ。1 つめは決まった問いに自由入力、
// 2 つめは答えをもとにサーバが用意する（選びやすい例つき）。いつでも「ここまででつくる」で
// 下書きの生成へ進める。途中で閉じても答えは端末に残る。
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
  answers: InterviewAnswer[];
  question: InterviewQuestion | null;
};

const readStoredInterview = (ownerUserId: string): StoredInterview => {
  try {
    const raw = localStorage.getItem(interviewStoreKey(ownerUserId));
    if (!raw) return { firstAnswer: "", answers: [], question: null };
    const parsed = JSON.parse(raw) as Partial<StoredInterview>;
    return {
      firstAnswer: typeof parsed.firstAnswer === "string" ? parsed.firstAnswer : "",
      answers: Array.isArray(parsed.answers) ? parsed.answers : [],
      question: parsed.question ?? null,
    };
  } catch {
    return { firstAnswer: "", answers: [], question: null };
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
  const [answers, setAnswers] = useState<InterviewAnswer[]>(stored.current.answers);
  const [state, setState] = useState<InterviewState>(
    stored.current.question
      ? { step: "second", question: stored.current.question }
      : { step: "first" },
  );
  const [secondAnswer, setSecondAnswer] = useState("");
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
      answers,
      question: state.step === "second" ? state.question : null,
    });
  }, [ownerUserId, firstAnswer, answers, state]);

  const askSecond = async () => {
    if (state.step !== "first") return;
    const current = new AbortController();
    controller.current = current;
    setState({ step: "loading" });
    setSlow(false);
    const timer = setTimeout(() => setSlow(true), SLOW_MS);
    const first: InterviewAnswer[] =
      firstAnswer.trim() === "" ? [] : [{ question: FIRST_QUESTION, answer: firstAnswer.trim() }];
    const result = await requestNextQuestion("", first, current.signal);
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
      // 下書きの生成に失敗した時は、答えは端末に残っているので失敗の表示へ戻す。
      setCreateError(result.message);
      setState(
        answers.length > 0 && stored.current?.question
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
    const next = [...answers, { question: state.question.question, answer: answer.trim() }];
    setAnswers(next);
    const first: InterviewAnswer[] =
      firstAnswer.trim() === "" ? [] : [{ question: FIRST_QUESTION, answer: firstAnswer.trim() }];
    void createDraft([...first, ...next]);
  };

  const skipToCreate = () => {
    const first: InterviewAnswer[] =
      firstAnswer.trim() === "" ? [] : [{ question: FIRST_QUESTION, answer: firstAnswer.trim() }];
    void createDraft([...first, ...answers]);
  };

  const stopWaiting = () => {
    controller.current?.abort();
    setState({ step: "first" });
  };

  const errorNote = <ErrorNote message={createError} />;
  if (state.step === "creating") {
    return (
      <div className="v2-make-body">
        <output>つくっています</output>
        {errorNote}
      </div>
    );
  }
  if (state.step === "second") {
    return (
      <div className="v2-make-body">
        <ProgressNote second />
        <p className="v2-make-note">質問はこれで最後です</p>
        <SecondQuestionForm
          question={state.question}
          inputId={inputId}
          freeText={secondAnswer}
          onFreeTextChange={setSecondAnswer}
          onAnswer={answerSecond}
        />
        {errorNote}
        <SkipLink onSkip={skipToCreate} />
      </div>
    );
  }
  return (
    <div className="v2-make-body">
      <ProgressNote second={false} />
      <FirstAnswerForm
        inputId={inputId}
        value={firstAnswer}
        disabled={state.step !== "first"}
        onChange={setFirstAnswer}
      />
      {state.step === "loading" ? <LoadingNote slow={slow} onStop={stopWaiting} /> : null}
      {state.step === "failed" ? <RetryButton onRetry={() => setState({ step: "first" })} /> : null}
      {state.step === "first" ? (
        <button type="button" className="v2-make-primary" onClick={() => void askSecond()}>
          <span>つぎへ</span>
          <ArrowIcon />
        </button>
      ) : null}
      {errorNote}
      <SkipLink onSkip={skipToCreate} />
    </div>
  );
};

const FirstAnswerForm = ({
  inputId,
  value,
  disabled,
  onChange,
}: {
  inputId: string;
  value: string;
  disabled: boolean;
  onChange: (next: string) => void;
}) => (
  <>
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
      disabled={disabled}
      onChange={(event) => onChange(event.target.value)}
    />
    <p className="v2-make-note">
      <span className="v2-wizard-count">{value.length} / 500</span>
    </p>
  </>
);

const LoadingNote = ({ slow, onStop }: { slow: boolean; onStop: () => void }) => (
  <>
    <output>質問を用意しています</output>
    {slow && <p className="v2-make-note">少し時間がかかっています</p>}
    <button type="button" className="v2-make-quiet-link" onClick={onStop}>
      止める
    </button>
  </>
);

const RetryButton = ({ onRetry }: { onRetry: () => void }) => (
  <>
    <p className="v2-make-note" role="alert">
      次の質問を用意できませんでした。入れた内容は残っています。
    </p>
    <button type="button" className="v2-make-primary" onClick={onRetry}>
      <span>もう一度</span>
    </button>
  </>
);

const SecondQuestionForm = ({
  question,
  inputId,
  freeText,
  onFreeTextChange,
  onAnswer,
}: {
  question: InterviewQuestion;
  inputId: string;
  freeText: string;
  onFreeTextChange: (next: string) => void;
  onAnswer: (answer: string) => void;
}) => (
  <>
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
    <label className="v2-make-label" htmlFor={inputId}>
      自由に書く
    </label>
    <input
      id={inputId}
      className="v2-make-input"
      value={freeText}
      maxLength={ANSWER_MAX}
      onChange={(event) => onFreeTextChange(event.target.value)}
    />
    {freeText.trim() !== "" && (
      <button type="button" className="v2-make-primary" onClick={() => onAnswer(freeText)}>
        <span>この答えでつくる</span>
        <ArrowIcon />
      </button>
    )}
  </>
);

const ProgressNote = ({ second }: { second: boolean }) => (
  <p className="v2-wizard-steps" aria-label="質問の進み具合">
    {second ? "2 / 2" : "1 / 2"}
  </p>
);

const ErrorNote = ({ message }: { message: string | null }) => {
  if (message === null) return null;
  return (
    <p className="v2-make-note" role="alert">
      {message}
    </p>
  );
};

const SkipLink = ({ onSkip }: { onSkip: () => void }) => (
  <button type="button" className="v2-make-quiet-link" onClick={onSkip}>
    ここまででつくる
  </button>
);
