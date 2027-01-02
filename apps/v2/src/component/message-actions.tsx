// RIT-204: メッセージ単位のアクション行（書き直す・戻る・コピー・しおり・ほかのアプリに送る・評価）。
import { stripToneTags } from "@v2/judge";
import { useState } from "react";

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
  // 「初回のひとこと」は保存前で番号が無いので、しおりと評価を出さない。
  messageId?: string;
  // 「再生成」の行に並ぶ時は、板の読み上げの語順が変わる。
  inRow?: boolean;
  role: "user" | "assistant";
  text: string;
  marks: MessageMark[];
  // 失敗した時は、会話の中の札が見えるようにシートを閉じる。
  onToggle: (
    kind: "bookmark" | "feedback",
    value: 1 | -1 | undefined,
    onFailed: () => void,
  ) => void;
  onCopyFailed?: (retry: () => void) => void;
  // 自分の発言だけ。今は使えない時は渡さない。
  onRewrite?: () => void;
  onRewind?: () => void;
};

const toggleLabel = (role: "user" | "assistant", inRow: boolean | undefined): string => {
  if (role === "user") return "自分の発言の操作（書き直す・ここから戻る）";
  return inRow ? "もっと（この返事の操作）" : "この返事の操作（もっと）";
};

const OwnRows = ({ onRewrite, onRewind }: { onRewrite?: () => void; onRewind?: () => void }) => (
  <>
    {(onRewrite || onRewind) && (
      <div className="v2-talk-action-list">
        {onRewrite && (
          <button type="button" onClick={onRewrite}>
            書き直す
          </button>
        )}
        {onRewind && (
          <button type="button" onClick={onRewind}>
            ここから戻る
          </button>
        )}
      </div>
    )}
    {onRewind && (
      <p className="v2-talk-action-note">ここから戻ると、この発言と先の会話を戻します。</p>
    )}
  </>
);

const FeedbackRow = ({
  value,
  onSelect,
}: {
  value: number | undefined;
  onSelect: (value: 1 | -1) => void;
}) => (
  <div className="v2-talk-feedback" role="group" aria-label="この返事の評価">
    <span>この返事は</span>
    <button type="button" aria-pressed={value === 1} onClick={() => onSelect(1)}>
      {value === 1 && <TalkIcon name="check" />}
      良い
    </button>
    <button type="button" aria-pressed={value === -1} onClick={() => onSelect(-1)}>
      良くない
    </button>
  </div>
);

// 押した直後と印が付いている時だけ、行の右に確かめの印を出す。
const RowLabel = ({ done, on, off }: { done: boolean; on: string; off: string }) => (
  <>
    {done ? on : off}
    {done && <TalkIcon name="check" />}
  </>
);

export const MessageActions = ({
  messageId,
  role,
  text,
  marks,
  onToggle,
  onCopyFailed,
  onRewrite,
  onRewind,
  inRow,
}: MessageActionsProps) => {
  const [copied, setCopied] = useState(false);
  const [open, setOpen] = useState(false);
  const feedback = marks.find((mark) => mark.messageId === messageId && mark.kind === "feedback");
  const bookmarked = marks.some((mark) => mark.messageId === messageId && mark.kind === "bookmark");
  const title = role === "assistant" ? "この返事" : "自分の発言";
  const close = () => setOpen(false);
  const choose = (action: () => void) => () => {
    close();
    action();
  };
  const reportCopy = (run: (value: string) => Promise<void>) => {
    void run(text).catch(() => {
      close();
      onCopyFailed?.(() => reportCopy(run));
    });
  };
  const copy = () =>
    reportCopy(async (value) => {
      await copyText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    });

  return (
    <div className="v2-message-actions">
      <button type="button" aria-label={toggleLabel(role, inRow)} onClick={() => setOpen(true)}>
        <TalkIcon name="more" />
      </button>
      <TalkSheet open={open} title={title} closeLabel={`${title}を閉じる`} onClose={close}>
        <div className="v2-message-sheet">
          <OwnRows
            onRewrite={onRewrite && choose(onRewrite)}
            onRewind={onRewind && choose(onRewind)}
          />
          <div className="v2-talk-action-list">
            {text && (
              <button type="button" onClick={copy}>
                <RowLabel done={copied} on="コピーしました" off="コピー" />
              </button>
            )}
            {messageId !== undefined && (
              <button
                type="button"
                aria-pressed={bookmarked}
                onClick={() => onToggle("bookmark", undefined, close)}
              >
                <RowLabel done={bookmarked} on="しおり済み" off="しおりを付ける" />
              </button>
            )}
            {text && (
              <button type="button" onClick={() => reportCopy(shareText)}>
                ほかのアプリに送る
              </button>
            )}
          </div>
          {messageId !== undefined && role === "assistant" && (
            <FeedbackRow
              value={feedback?.value}
              onSelect={(value) => onToggle("feedback", value, close)}
            />
          )}
        </div>
      </TalkSheet>
    </div>
  );
};
