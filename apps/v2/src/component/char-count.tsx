// 字数の数えと、長すぎる時の文（WORDING「文字数の上限」）。
// 1 行の欄は上限の 8 割を超えた時だけ、複数行の欄はいつも出す。
import "./char-count.css";

const format = (value: number) => value.toLocaleString("ja-JP");

const spokenProps = (count: number, max: number) => ({
  role: "img",
  "aria-label": `${format(count)} 文字。上限は ${format(max)} 文字${count > max ? "。超えています" : ""}`,
});

export const CharCount = ({
  label,
  count,
  max,
  multiline = false,
  spoken = false,
}: {
  // 長すぎる時の文の主語（例「こだわり」）
  label: string;
  count: number;
  max: number;
  multiline?: boolean;
  // 数字の読み上げを「N 文字。上限は M 文字」にする（板 Groups の場面）
  spoken?: boolean;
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
            {/* 板と WORDING はここで折る */}
            <br />
            いま {format(count)} 文字です。
          </>
        )}
      </span>
      <span className="v2-char-count-num" {...(spoken && spokenProps(count, max))}>
        {format(count)} / {format(max)}
      </span>
    </div>
  );
};
