import { useEffect, useId, useRef, useState } from "react";

import { characterDraftKey, writeGeneratedCharacterDraft } from "../lib/character-draft";
import { requestCharacterDraft } from "../lib/character-draft-request";

import { ArrowIcon } from "./make-screen";

const KEYWORD_MAX = 200;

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
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const empty = keywords.trim() === "";
  const controller = useRef<AbortController | null>(null);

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
    const result = await requestCharacterDraft(keywords.trim(), current.signal);
    if (current.signal.aborted) return;
    if (!result.ok) {
      setError(result.message);
      setBusy(false);
      return;
    }
    try {
      writeGeneratedCharacterDraft(characterDraftKey(ownerUserId), result.draft);
    } catch {
      setError("下書きを端末へ残せませんでした。キーワードはそのままです。");
      setBusy(false);
      return;
    }
    await onGenerated();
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
