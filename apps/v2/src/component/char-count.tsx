// 字数の数えと、長すぎる時の文（WORDING「文字数の上限」）。
// 1 行の欄は上限の 8 割を超えた時だけ、複数行の欄はいつも出す。
import "./char-count.css";

const format = (value: number) => value.toLocaleString("ja-JP");

export const CharCount = ({
  label,
  count,
  max,
  multiline = false,
}: {
  // 長すぎる時の文の主語（例「こだわり」）
  label: string;
  count: number;
  max: number;
  multiline?: boolean;
}) => {
  const over = count > max;
  if (!multiline && !over && count <= max * 0.8) return null;
  return (
    <div className={over ? "v2-char-count over" : "v2-char-count"}>
      <span className="v2-char-count-text">
        {over && (
          <>
            <span aria-hidden="true">! </span>
            {label}は {format(max)} 文字までです。
            <br />
            いま {format(count)} 文字です。
          </>
        )}
      </span>
      {/* 「47 / 2,000」は読み上げで分数に聞こえるので、板の文を名前にする（KIT 6.23） */}
      <span
        role="img"
        aria-label={`${format(count)} 文字。上限は ${format(max)} 文字${over ? "。超えています" : ""}`}
        className="v2-char-count-num"
      >
        <span aria-hidden="true">
          {format(count)} / {format(max)}
        </span>
      </span>
    </div>
  );
};
