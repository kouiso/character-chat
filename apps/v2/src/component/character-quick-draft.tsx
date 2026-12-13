import { useEffect, useId, useRef, useState } from "react";

import { characterDraftKey, writeGeneratedCharacterDraft } from "../lib/character-draft";
import { requestCharacterDraft } from "../lib/character-draft-request";
import { CONVERSATION_TEMPLATES, type ConversationTemplateId } from "../lib/conversation-template";

import { ArrowIcon } from "./make-screen";

const KEYWORD_MAX = 200;

const readStoredDraft = (key: string): string | null => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};

// 生成が失敗しても入力は消さない。成功したら端末の下書きへ書き、確認画面（新しい子の入力欄）で直して保存する。
export const CharacterQuickDraft = ({
  ownerUserId,
  hasDraft,
  onGenerated,
}: {
  ownerUserId: string;
  hasDraft: boolean;
  onGenerated: () => void | Promise<void>;
}) => {
  const inputId = useId();
  const [keywords, setKeywords] = useState("");
  const [template, setTemplate] = useState<ConversationTemplateId | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const empty = keywords.trim() === "";
  const controller = useRef<AbortController | null>(null);
  const draftKey = characterDraftKey(ownerUserId);
  // 置き換えを案内した時点の下書き。別タブや生成中に変わっていたら、書く前にもう一度確かめる。
  const warnedDraft = useRef<string | null | undefined>(undefined);
  if (warnedDraft.current === undefined) warnedDraft.current = readStoredDraft(draftKey);

  // 生成中に「こだわってつくる」へ移ると手入力の下書きができるので、離れた後の応答では何も書かない。
  useEffect(
    () => () => {
      controller.current?.abort();
    },
    [],
  );

  const generate = async () => {
    if (busy || empty) return;
    setBusy(true);
    setError(null);
    const current = new AbortController();
    controller.current = current;
    const result = await requestCharacterDraft(
      keywords.trim(),
      current.signal,
      template ?? undefined,
    );
    if (current.signal.aborted) return;
    if (!result.ok) {
      setError(result.message);
      setBusy(false);
      return;
    }
    const stored = readStoredDraft(draftKey);
    if (stored !== null && stored !== warnedDraft.current) {
      warnedDraft.current = stored;
      setError(
        "別のところでつくりかけができています。もう一度押すと、その下書きをこの子で置き換えます。",
      );
      setBusy(false);
      return;
    }
    try {
      writeGeneratedCharacterDraft(draftKey, result.draft);
    } catch {
      setError("下書きを端末へ残せませんでした。キーワードはそのままです。");
      setBusy(false);
      return;
    }
    // 自分が書いた下書きを、次の押下で別タブのものと誤判定しないよう、比較の基準へ入れる。
    warnedDraft.current = readStoredDraft(draftKey);
    try {
      await onGenerated();
    } catch {
      setError("確認画面へ移れませんでした。下書きは端末に残っています。もう一度試してください。");
      setBusy(false);
    }
  };

  return (
    <form
      className="v2-make-field"
      onSubmit={(event) => {
        event.preventDefault();
        void generate();
      }}
    >
      <label className="v2-make-label" htmlFor={inputId}>
        どんな子？
      </label>
      <input
        id={inputId}
        className="v2-make-input"
        value={keywords}
        maxLength={KEYWORD_MAX}
        placeholder="例: 幼なじみ、強気、猫好き"
        disabled={busy}
        onChange={(event) => setKeywords(event.target.value)}
      />
      <span className="v2-make-label" id={`${inputId}-template`}>
        会話の型（なくてもよい）
      </span>
      <div role="group" aria-labelledby={`${inputId}-template`} className="v2-make-template">
        {CONVERSATION_TEMPLATES.map((candidate) => (
          <button
            key={candidate.id}
            type="button"
            className="v2-make-chip"
            aria-pressed={template === candidate.id}
            disabled={busy}
            onClick={() => setTemplate((prev) => (prev === candidate.id ? null : candidate.id))}
          >
            <span>{candidate.label}</span>
          </button>
        ))}
      </div>
      {template !== null && (
        <p className="v2-make-note">
          {CONVERSATION_TEMPLATES.find((candidate) => candidate.id === template)?.description}
        </p>
      )}
      {hasDraft && <p className="v2-make-note">つくりかけの下書きは、この子で置き換わります。</p>}
      {error !== null && (
        <p className="v2-make-note" role="alert">
          {error}
        </p>
      )}
      <button type="submit" className="v2-make-primary" disabled={busy || empty}>
        <span>{busy ? "考え中…" : "おまかせでつくる"}</span>
        <ArrowIcon />
      </button>
    </form>
  );
};
