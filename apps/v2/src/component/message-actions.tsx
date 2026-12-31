// RIT-204: メッセージ単位のアクション行（コピー・声で聞く・共有・ブックマーク・いいね）。
import { stripToneTags } from "@v2/judge";
import { useState, type ReactNode } from "react";

import type { MessageMark } from "../lib/marks";
import { TalkIcon } from "./talk-icon";
import { TalkSheet } from "./talk-sheet";

// 声の調子のしるし（RIT-212）は声のためだけの札。外へ出す文に「whisper」等を残さん。
const copyText = async (text: string): Promise<void> => {
  await navigator.clipboard.writeText(stripToneTags(text));
};

const shareText = async (text: string): Promise<void> => {
  // Web Share API が使える端末では共有シート、無い環境はコピー保存で代用する
  // （Linear の「共有（コピー保存）」の括弧書きどおり）。
  if (typeof navigator.share === "function") {
    try {
      await navigator.share({ text: stripToneTags(text) });
      return;
    } catch {
      // キャンセルもコピーへ倒す（コピーされてさえいれば目的は果たせる）。
    }
  }
  await copyText(text);
};

type MessageActionsProps = {
  children?: ReactNode;
  // 「初回のひとこと」は保存前で番号が無いので、しおりと評価を出さない。
  messageId?: string;
  // 「再生成」の行に並ぶ時は、板の読み上げの語順が変わる。
  inRow?: boolean;
  role: "user" | "assistant";
  text: string;
  marks: MessageMark[];
  onToggle: (kind: "bookmark" | "feedback", value?: 1 | -1) => void;
  // キャラの返事の台詞を声で鳴らす（板 TalkMore「声で聞く」、RIT-211）。台詞が無ければ渡さない。
  onListen?: () => void;
};

const toggleLabel = (role: "user" | "assistant", inRow: boolean | undefined): string => {
  if (role === "user") return "自分の発言の操作（書き直す・ここから戻る）";
  return inRow ? "もっと（この返事の操作）" : "この返事の操作（もっと）";
};

export const MessageActions = ({
  messageId,
  role,
  text,
  marks,
  onToggle,
  onListen,
  inRow,
  children,
}: MessageActionsProps) => {
  const [copied, setCopied] = useState(false);
  const [open, setOpen] = useState(false);
  const feedback = marks.find((mark) => mark.messageId === messageId && mark.kind === "feedback");
  const bookmarked = marks.some((mark) => mark.messageId === messageId && mark.kind === "bookmark");
  const flashCopied = () => {
    setCopied(true);
    setTimeout(() => setCopied(false), 1200);
  };

  return (
    <div className="v2-message-actions">
      <button type="button" aria-label={toggleLabel(role, inRow)} onClick={() => setOpen(true)}>
        <TalkIcon name="more" />
      </button>
      <TalkSheet
        open={open}
        title={role === "assistant" ? "この返事" : "この発言"}
        onClose={() => setOpen(false)}
      >
        <div className="v2-talk-action-list">
          {children}
          <button
            type="button"
            aria-label="メッセージをコピー"
            onClick={() => {
              void copyText(text).then(flashCopied);
            }}
          >
            {copied ? "コピーしました" : "コピー"}
          </button>
          {onListen && (
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                onListen();
              }}
            >
              <TalkIcon name="speaker" />
              声で聞く
            </button>
          )}
          <button type="button" aria-label="メッセージを共有" onClick={() => void shareText(text)}>
            共有
          </button>
          {messageId !== undefined && (
            <>
              <button
                type="button"
                aria-label="ブックマーク"
                aria-pressed={bookmarked}
                onClick={() => onToggle("bookmark")}
              >
                <TalkIcon name="bookmark" />
                {bookmarked ? "しおり済み" : "しおりを付ける"}
              </button>
              {role === "assistant" && (
                <>
                  <button
                    type="button"
                    aria-label="いいね"
                    aria-pressed={feedback?.value === 1}
                    onClick={() => onToggle("feedback", 1)}
                  >
                    <TalkIcon name="thumb" />
                    この返事は良い
                  </button>
                  <button
                    type="button"
                    aria-label="良くない"
                    aria-pressed={feedback?.value === -1}
                    onClick={() => onToggle("feedback", -1)}
                  >
                    良くない
                  </button>
                </>
              )}
            </>
          )}
        </div>
      </TalkSheet>
    </div>
  );
};
