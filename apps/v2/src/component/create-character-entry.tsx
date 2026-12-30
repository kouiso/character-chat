// 板 CreateCharacter の入口（ひとこと か おまかせ）。500 字まで、空ならぜんぶおまかせで生成する。
// 会話の型の札は板には無いが、型を選ぶ機能（#360 系）を消さないよう入力の下に残す。
import { useEffect, useId, useRef, useState } from "react";

import { Link, useNavigate } from "@tanstack/react-router";

import { characterDraftKey, writeGeneratedCharacterDraft } from "../lib/character-draft";
import { requestCharacterDraft } from "../lib/character-draft-request";
import { CONVERSATION_TEMPLATES, type ConversationTemplateId } from "../lib/conversation-template";

import { ArrowIcon, ChevronIcon } from "./make-screen";

const KEYWORDS_MAX = 500;

const readStoredDraft = (key: string): string | null => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};

const OTHER_WAYS = [
  {
    to: "/characters/interview",
    name: "話しながら決める",
    note: "聞かれた事に答えるだけです。",
  },
  {
    to: "/characters/story",
    name: "物語からつくる",
    note: "好きな物語や設定を貼るだけです。",
  },
  {
    to: "/characters/wizard",
    name: "こだわってつくる",
    note: "態度・性格・体型を選びます。",
  },
] as const;

export const CreateCharacterEntry = ({
  ownerUserId,
  initial,
  onGenerate,
}: {
  ownerUserId: string;
  // できあがりの画面から戻った時に、入れた内容を残す
  initial?: { keywords: string; template?: ConversationTemplateId };
  // ある時は、つくる所をできあがりの画面に任せる
  onGenerate?: (keywords: string, template?: ConversationTemplateId) => void;
}) => {
  const navigate = useNavigate();
  const inputId = useId();
  const [keywords, setKeywords] = useState(initial?.keywords ?? "");
  const [template, setTemplate] = useState<ConversationTemplateId | null>(
    initial?.template ?? null,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const controller = useRef<AbortController | null>(null);
  const draftKey = characterDraftKey(ownerUserId);
  const length = keywords.length;
  // 置き換えを案内した時点の下書き。別タブや生成中に変わっていたら、書く前にもう一度確かめる。
  const warnedDraft = useRef<string | null | undefined>(undefined);
  if (warnedDraft.current === undefined) warnedDraft.current = readStoredDraft(draftKey);

  useEffect(
    () => () => {
      controller.current?.abort();
    },
    [],
  );

  const replacesOtherDraft = (): boolean => {
    const stored = readStoredDraft(draftKey);
    if (stored === null || stored === warnedDraft.current) return false;
    warnedDraft.current = stored;
    setError(
      "別のところでつくりかけができています。もう一度押すと、その下書きをこの子で置き換えます。",
    );
    return true;
  };

  const handOff = (to: NonNullable<typeof onGenerate>) => {
    if (!replacesOtherDraft()) to(keywords.trim(), template ?? undefined);
  };

  const generate = async () => {
    if (busy) return;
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
    if (replacesOtherDraft()) {
      setBusy(false);
      return;
    }
    try {
      writeGeneratedCharacterDraft(draftKey, result.draft);
    } catch {
      setError("下書きを端末へ残せませんでした。入力はそのままです。");
      setBusy(false);
      return;
    }
    // 自分が書いた下書きを、次の押下で別タブのものと誤判定しないよう、比較の基準へ入れる。
    warnedDraft.current = readStoredDraft(draftKey);
    try {
      await navigate({ to: "/characters/new" });
    } catch {
      setError("確認画面へ移れませんでした。下書きは端末に残っています。もう一度試してください。");
      setBusy(false);
    }
  };

  return (
    <div className="v2-make-body">
      <form
        className="v2-make-field"
        onSubmit={(event) => {
          event.preventDefault();
          if (onGenerate) handOff(onGenerate);
          else void generate();
        }}
      >
        <label className="v2-make-label" htmlFor={inputId}>
          どんな子に会いたい？
        </label>
        <textarea
          id={inputId}
          className="v2-make-input"
          rows={3}
          value={keywords}
          maxLength={KEYWORDS_MAX}
          placeholder="カフェで働いてる、花が好きな子。"
          disabled={busy}
          onChange={(event) => setKeywords(event.target.value)}
        />
        <p className="v2-make-note">
          <span className="v2-wizard-count">{length} / 500</span>
        </p>
        <p className="v2-make-note">空のままなら、ぜんぶおまかせで決めます。</p>
        <p className="v2-make-note">できあがってから、何でも直せます。</p>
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
        {error !== null && (
          <p className="v2-make-note" role="alert">
            {error}
          </p>
        )}
        <button type="submit" className="v2-make-primary" disabled={busy}>
          <span>{busy ? "考え中…" : "つくる"}</span>
          <ArrowIcon />
        </button>
      </form>
      <div className="v2-make-gap-24" aria-hidden="true" />
      <span className="v2-make-label">ほかのつくり方</span>
      <ul className="v2-make-list">
        {OTHER_WAYS.map((way) => (
          <li key={way.to} className="v2-make-row">
            <Link to={way.to} className="v2-make-row-link">
              <span className="v2-make-row-text">
                <span className="v2-make-row-name">{way.name}</span>
                <span className="v2-make-row-note">{way.note}</span>
              </span>
              <ChevronIcon />
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
};
