// 字数の数えと、長すぎる時の文（WORDING「文字数の上限」）。
// 1 行の欄は上限の 8 割を超えた時だけ、複数行の欄はいつも出す。
import { AlertIcon } from "./make-screen";

import "./char-count.css";

const format = (value: number) => value.toLocaleString("ja-JP");

// 1 行の欄は、上限の 8 割までは数えを出さない。超えた時はここに当たらない。
const isShort = (count: number, max: number) => count <= max * 0.8;

// 左側の失敗の文。長さ以外の文を先に出し、無ければ超過の文。
const Problem = ({
  error,
  over,
  label,
  count,
  max,
}: {
  error?: string;
  over: boolean;
  label: string;
  count: number;
  max: number;
}) => {
  if (!error && !over) return null;
  return (
    <>
      <AlertIcon />
      {error ? (
        <span>{error}</span>
      ) : (
        <span>
          {label}は {format(max)} 文字までです。
          <br />
          いま {format(count)} 文字です。
        </span>
      )}
    </>
  );
};

export const CharCount = ({
  label,
  count,
  max,
  multiline = false,
  error,
}: {
  // 長すぎる時の文の主語（例「こだわり」）
  label: string;
  count: number;
  max: number;
  multiline?: boolean;
  // 長さ以外の失敗の文。数えと同じ行の左に出す。
  error?: string;
}) => {
  const over = count > max;
  if (!multiline && !error && isShort(count, max)) return null;
  return (
    <div className={over || error ? "v2-char-count over" : "v2-char-count"}>
      <span className="v2-char-count-text" role={error ? "alert" : undefined}>
        <Problem error={error} over={over} label={label} count={count} max={max} />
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
