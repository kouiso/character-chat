// 板 CreateCharacter「物語からつくる」。物語や設定を貼り付けると、サーバが読み取って
// キャラの下書きを作る。入力は端末に残し、失敗しても消えないようにする。
import { useEffect, useId, useRef, useState } from "react";

import { useNavigate } from "@tanstack/react-router";

import { characterDraftKey, writeGeneratedCharacterDraft } from "../lib/character-draft";
import { requestCharacterDraft } from "../lib/character-draft-request";

import { ArrowIcon } from "./make-screen";

const STORY_MAX = 1000;
const SLOW_MS = 8000;

type StoryState = "input" | "reading" | "failed" | "creating";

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
  const [state, setState] = useState<StoryState>("input");
  const [slow, setSlow] = useState(false);
  const [emptyError, setEmptyError] = useState(false);
  const [failMessage, setFailMessage] = useState<string | null>(null);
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

  const submit = async () => {
    if (state !== "input" && state !== "failed") return;
    if (story.trim() === "") {
      setEmptyError(true);
      return;
    }
    setEmptyError(false);
    const current = new AbortController();
    controller.current = current;
    setState("reading");
    setSlow(false);
    const timer = setTimeout(() => setSlow(true), SLOW_MS);
    const result = await requestCharacterDraft("", current.signal, undefined, undefined, story);
    clearTimeout(timer);
    if (current.signal.aborted) return;
    if (!result.ok) {
      setFailMessage("物語を読み取れませんでした。入れた内容は残っています。");
      setState("failed");
      return;
    }
    setState("creating");
    try {
      writeGeneratedCharacterDraft(characterDraftKey(ownerUserId), result.draft);
    } catch {
      setFailMessage("下書きを端末へ残せませんでした。物語は残っています。");
      setState("failed");
      return;
    }
    try {
      localStorage.removeItem(storyStoreKey(ownerUserId));
    } catch {
      // 消せなくても次回上書きされるので進める。
    }
    await navigate({ to: "/characters/new" });
  };

  const stopReading = () => {
    controller.current?.abort();
    setState("input");
  };

  return (
    <div className="v2-make-body">
      <label className="v2-make-label" htmlFor={inputId}>
        物語や設定を貼り付け
      </label>
      <p className="v2-make-note">物語・設定メモ・関係の書いた文。そのまま貼ってください。</p>
      <textarea
        id={inputId}
        className="v2-make-input"
        rows={8}
        value={story}
        maxLength={STORY_MAX}
        disabled={state === "reading" || state === "creating"}
        onChange={(event) => setStory(event.target.value)}
      />
      <p className="v2-make-note">
        <span className="v2-wizard-count">{story.length} / 1,000</span>
      </p>
      {emptyError && (
        <p className="v2-make-note" role="alert">
          物語が空です。貼り付けてから「つくる」を押してください。
        </p>
      )}
      {state === "reading" && (
        <>
          <output>読み取っています</output>
          {slow && <p className="v2-make-note">少し時間がかかっています</p>}
          <button type="button" className="v2-make-quiet-link" onClick={stopReading}>
            止める
          </button>
        </>
      )}
      {state === "creating" && <output>つくっています</output>}
      {state === "failed" && failMessage !== null && (
        <p className="v2-make-note" role="alert">
          {failMessage}
        </p>
      )}
      {state !== "reading" && state !== "creating" && (
        <button type="button" className="v2-make-primary" onClick={() => void submit()}>
          <span>つくる</span>
          <ArrowIcon />
        </button>
      )}
    </div>
  );
};
