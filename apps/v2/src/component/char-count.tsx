// 字数の数えと、長すぎる時の文（WORDING「文字数の上限」）。
// 1 行の欄は上限の 8 割を超えた時だけ、複数行の欄はいつも出す。
import { AlertIcon } from "./make-screen";

import "./char-count.css";

const format = (value: number) => value.toLocaleString("ja-JP");

const countClass = (over: boolean, stacked: boolean) =>
  ["v2-char-count", over && "over", stacked && "stacked"].filter(Boolean).join(" ");

export const CharCount = ({
  label,
  count,
  max,
  multiline = false,
  stacked = false,
}: {
  // 長すぎる時の文の主語（例「こだわり」）
  label: string;
  count: number;
  max: number;
  multiline?: boolean;
  // 文の下の右端に数えを置く（板 TalkError・CreateWizard・CreateCharacter）。章とストーリーの編集は横並び
  stacked?: boolean;
}) => {
  const over = count > max;
  if (!multiline && !over && count <= max * 0.8) return null;
  return (
    <div
      className={["v2-char-count", over && "over", stacked && "stacked"].filter(Boolean).join(" ")}
    >
      <span className="v2-char-count-text">
        {over && (
          <>
            <AlertIcon />
            <span>
              {label}は {format(max)} 文字までです。
              <br />
              いま {format(count)} 文字です。
            </span>
          </>
        )}
      </span>
      {/* 「M / N」だけでは読み上げで何の数か分からないので、板の名前を付ける */}
      <span
        className="v2-char-count-num"
        role="img"
        aria-label={`${format(count)} 文字。上限は ${format(max)} 文字${over ? "。超えています" : ""}`}
      >
        {over && <AlertIcon />}
        <span aria-hidden="true">
          {format(count)} / {format(max)}
        </span>
      </span>
    </div>
  );
};
