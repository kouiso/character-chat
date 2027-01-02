// メニューの「会話の名前」と「ふたりの関係」の入力（板 TalkMenu 2・4〜8）。
// 名前の保存中・失敗・保存後の文は板 History のまま。
import { useEffect, useRef, useState } from "react";

import {
  CONVERSATION_RELATION_MAX,
  CONVERSATION_TITLE_MAX,
  toSingleLine,
} from "../lib/conversation-meta";
import { saveConversationMeta, type ConversationPatch } from "../lib/conversation-meta-client";
import { showToast } from "../lib/toast";
import { CharCount } from "./char-count";
import { CheckIcon } from "./meet-icon";
import { AlertIcon } from "./screen-state";

type Target = { characterId: string; conversationId: string };

type Saving = {
  target: Target;
  next: ConversationPatch;
  previous: ConversationPatch;
  done: string;
  failed: string;
};

// 知らせの操作（元に戻す・もう一度）はシートを閉じた後に押されるので、画面の状態を持たずに送る。
const sendFromToast = (target: Target, patch: ConversationPatch, failed: string) => {
  void saveConversationMeta(target.characterId, target.conversationId, patch).catch(() =>
    showToast({
      text: failed,
      action: { label: "もう一度", run: () => sendFromToast(target, patch, failed) },
    }),
  );
};

const useMetaSave = (onSaved: () => void) => {
  const [status, setStatus] = useState<"idle" | "saving" | "failed">("idle");
  const running = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const save = async ({ target, next, previous, done, failed }: Saving) => {
    if (running.current) return;
    running.current = true;
    setStatus("saving");
    try {
      await saveConversationMeta(target.characterId, target.conversationId, next);
    } catch {
      running.current = false;
      if (mounted.current) setStatus("failed");
      // 保存中に閉じた時は、失敗が黙って消えないように知らせで伝える。
      else {
        showToast({
          text: failed,
          action: { label: "もう一度", run: () => sendFromToast(target, next, failed) },
        });
      }
      return;
    }
    running.current = false;
    showToast({
      text: done,
      action: { label: "元に戻す", run: () => sendFromToast(target, previous, failed) },
    });
    if (mounted.current) onSaved();
  };

  return { status, save };
};

const SaveFooter = ({
  status,
  over,
  failed,
}: {
  status: "idle" | "saving" | "failed";
  over: boolean;
  failed: string;
}) => (
  <>
    {status === "failed" && (
      <div className="v2-talk-form-failure" role="alert">
        <AlertIcon />
        <span>
          <span>{failed}</span>
          <span>入れた内容は残っています。</span>
        </span>
      </div>
    )}
    {over && <p className="v2-talk-form-block">まだ保存できません。印のある所を直してください。</p>}
    <button type="submit" className="v2-talk-form-save" disabled={status === "saving" || over}>
      {status === "saving" ? "保存しています" : status === "failed" ? "もう一度" : "保存"}
    </button>
  </>
);

export const ConversationNameForm = ({
  target,
  title,
  displayTitle,
  onDone,
}: {
  target: Target;
  // 保存されている名前（名付けていなければ ""）と、画面に出している名前。
  title: string;
  displayTitle: string;
  onDone: () => void;
}) => {
  const [value, setValue] = useState(displayTitle);
  const { status, save } = useMetaSave(onDone);
  const over = value.length > CONVERSATION_TITLE_MAX;

  return (
    <form
      className="v2-talk-form v2-talk-form--name"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        // 開いたまま保存しただけで、自動の名前が固定の名前にならないようにする。
        if (value === displayTitle) return onDone();
        void save({
          target,
          next: { title: value },
          previous: { title: title === "" ? null : title },
          done: "会話の名前を変えました",
          failed: "名前を保存できませんでした。",
        });
      }}
    >
      <label htmlFor="v2-talk-name">会話の名前</label>
      <input id="v2-talk-name" value={value} onChange={(event) => setValue(event.target.value)} />
      <CharCount label="会話の名前" count={value.length} max={CONVERSATION_TITLE_MAX} />
      {/* 保存できなかった時は、失敗の札に席を譲る（板 History） */}
      {status !== "failed" && (
        <p className="v2-talk-form-note v2-talk-form-note--name">
          空にして保存すると「無題の会話」になります。
        </p>
      )}
      <SaveFooter status={status} over={over} failed="名前を保存できませんでした。" />
    </form>
  );
};

const RELATION_CHOICES = ["決めない", "友だち", "恋人", "それ以外を書く"] as const;
type RelationChoice = (typeof RELATION_CHOICES)[number];

const choiceOf = (relation: string): RelationChoice => {
  if (relation === "") return "決めない";
  if (relation === "友だち" || relation === "恋人") return relation;
  return "それ以外を書く";
};

export const ConversationRelationForm = ({
  target,
  relation,
  onDone,
}: {
  target: Target;
  relation: string;
  onDone: () => void;
}) => {
  const [choice, setChoice] = useState<RelationChoice>(() => choiceOf(relation));
  const [text, setText] = useState(() => (choiceOf(relation) === "それ以外を書く" ? relation : ""));
  const [empty, setEmpty] = useState(false);
  const { status, save } = useMetaSave(onDone);
  const writing = choice === "それ以外を書く";
  const over = writing && text.length > CONVERSATION_RELATION_MAX;

  return (
    <form
      className="v2-talk-form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        const written = toSingleLine(text);
        if (writing && written === "") return setEmpty(true);
        const next = writing ? written : choice === "決めない" ? "" : choice;
        if (next === relation) return onDone();
        void save({
          target,
          next: { relation: next },
          previous: { relation },
          done: "ふたりの関係を変えました",
          failed: "関係を保存できませんでした。",
        });
      }}
    >
      <div className="v2-talk-menu-card" role="group" aria-label="ふたりの関係の選び方">
        {RELATION_CHOICES.map((item) => (
          <button
            key={item}
            type="button"
            className="v2-talk-menu-item"
            aria-pressed={choice === item}
            onClick={() => {
              setChoice(item);
              setEmpty(false);
            }}
          >
            <span className="v2-talk-menu-label">{item}</span>
            {choice === item && <CheckIcon />}
          </button>
        ))}
      </div>
      {writing && (
        <>
          <input
            aria-label="ふたりの関係を書く"
            placeholder="例: となりの部屋の住人"
            aria-invalid={empty || over}
            value={text}
            onChange={(event) => {
              setText(event.target.value);
              setEmpty(false);
            }}
          />
          <CharCount label="ふたりの関係" count={text.length} max={CONVERSATION_RELATION_MAX} />
          {empty && (
            <p className="v2-talk-form-error" role="alert">
              <AlertIcon />
              関係を書くか、上から選んでください。
            </p>
          )}
        </>
      )}
      <p className="v2-talk-form-note">
        次の返事から、この関係で進みます。
        <br />
        話しているうちに、自然に変わることもあります。
      </p>
      <SaveFooter status={status} over={over} failed="関係を保存できませんでした。" />
    </form>
  );
};
