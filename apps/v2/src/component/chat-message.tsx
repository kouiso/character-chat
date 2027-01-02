import { Fragment, useMemo, useState, type ReactNode } from "react";

import { useSafeMode } from "../hook/use-safe-mode";
import { LAYER_LABELS, messageLayers } from "../lib/message-layers";
import { TalkIcon } from "./talk-icon";

import "./chat-message.css";

export type ChatMessageProps = {
  role: "user" | "assistant";
  text: string;
  characterName: string;
  streaming?: boolean;
  // 返事の操作。板は最後の台詞の吹き出しの右隣に置く。
  trailing?: ReactNode;
};

const MAX_UNBROKEN_EMOJI_CODE_POINTS = 16;

export type ChatMessageTextProps = { text: string };

export const ChatMessageText = ({ text }: ChatMessageTextProps) =>
  useMemo(() => {
    if (text.length <= MAX_UNBROKEN_EMOJI_CODE_POINTS) return text;
    const segments = new Intl.Segmenter("ja", { granularity: "grapheme" }).segment(text);
    const result: ReactNode[] = [];
    let plain = "";
    for (const { segment, index } of segments) {
      const points = [...segment];
      if (points.length <= MAX_UNBROKEN_EMOJI_CODE_POINTS) {
        plain += segment;
        continue;
      }
      if (plain) {
        result.push(plain);
        plain = "";
      }
      // 単一graphemeはCSSで折れないため、過長な結合列だけ本文を変えずに改行機会を置く。
      result.push(
        ...points.map((part, partIndex, parts) => (
          <Fragment key={`${index}-${partIndex}`}>
            {part}
            {partIndex < parts.length - 1 ? <wbr /> : null}
          </Fragment>
        )),
      );
    }
    if (result.length === 0) return text;
    if (plain) result.push(plain);
    return result;
  }, [text]);

// 心の声は返事ごとにたたんで開ける。全体の入切（data-hide-inner）がオフなら層ごと出ない。
// 開閉は画面の中だけの状態で、保存はしない。たたむ時も層は残して、ボタンから開き直せる。
const InnerLayer = ({ text }: { text: string }) => {
  const [open, setOpen] = useState(true);
  // セーフモードでは心の声を出さん。モデルの切替だけでは inner の中身は安全にならん
  // （docs/investigation/2026-12-18-inner-voice-verification.md）ので、表示層で塞ぐ。
  const safeMode = useSafeMode();
  // セーフと分かるまで出さん: true はもちろん、未取得・読み取り失敗（undefined）でも隠す。
  // 応答を待つ間に本文が DOM へ残ると、塞ぐ意味がない（CodeRabbit Major）。
  if (safeMode !== false) return null;
  return (
    <div
      className="v2-message-layer v2-message-layer--inner"
      role="group"
      aria-label={LAYER_LABELS.inner}
      data-open={open}
    >
      <button
        type="button"
        className="v2-inner-toggle"
        aria-expanded={open}
        aria-label={open ? "心の声をたたむ" : "心の声を開く"}
        onClick={() => setOpen((previous) => !previous)}
      />
      <span className="v2-inner-label">
        <TalkIcon name="heart" />
      </span>
      {open ? (
        <p className="v2-message-text">
          <ChatMessageText text={text} />
        </p>
      ) : null}
    </div>
  );
};

export const ChatMessage = ({
  role,
  text,
  characterName,
  streaming = false,
  trailing,
}: ChatMessageProps) => {
  if (role === "user") {
    return (
      <div className="v2-message v2-message--user" role="group" aria-label="あなたのメッセージ">
        <p className="v2-message-text">
          <ChatMessageText text={text} />
        </p>
      </div>
    );
  }

  const layers = messageLayers(text, streaming);
  const lastDialogue = layers.findLastIndex((layer) => layer.kind === "dialogue");

  return (
    <div
      className="v2-message v2-message--assistant"
      role="group"
      aria-label={`${characterName}のメッセージ`}
    >
      <p className="v2-message-name">
        <ChatMessageText text={characterName} />
      </p>
      {layers.map((layer, index) =>
        layer.kind === "inner" ? (
          <InnerLayer key={index} text={layer.text} />
        ) : (
          <div
            key={index}
            className={`v2-message-layer v2-message-layer--${layer.kind}`}
            role="group"
            aria-label={LAYER_LABELS[layer.kind]}
          >
            <p className="v2-message-text">
              <ChatMessageText text={layer.text} />
            </p>
            {index === lastDialogue && trailing}
          </div>
        ),
      )}
    </div>
  );
};
