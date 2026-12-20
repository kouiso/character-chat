export type FormatResult = { ok: boolean; reason?: string };

// tone は台詞の声の調子のしるし（RIT-212）。中身が 6 語に無くても形の検査では落とさん
// （読む側が normal に倒す）。落とすと作り直しが走り、声のしるしのために会話が遅れる。
const ALLOWED_TAGS = new Set(["response", "action", "dialogue", "inner", "tone"]);
const TAG_PATTERN = /<\/?([A-Za-z]+)>/g;

export const formatCheck = (text: string): FormatResult => {
  if (/```/.test(text)) return { ok: false, reason: "コードフェンスを含む" };
  if (/\*\*/.test(text)) return { ok: false, reason: "Markdown 強調を含む" };
  if (/^(User|Assistant):/m.test(text)) return { ok: false, reason: "話者ラベルを含む" };

  const stack: string[] = [];
  for (const match of text.matchAll(TAG_PATTERN)) {
    const isClosing = match[0].startsWith("</");
    const name = match[1];
    if (!ALLOWED_TAGS.has(name)) return { ok: false, reason: `未許可タグ: ${name}` };
    if (isClosing) {
      const top = stack.pop();
      if (top !== name) return { ok: false, reason: `タグの開閉が揃わん: ${name}` };
    } else {
      // しるしは 1 語だけを持つ。台詞を包むと塊分けも層分けも台詞を見失う。
      if (stack.at(-1) === "tone") return { ok: false, reason: `tone の中に札: ${name}` };
      stack.push(name);
    }
  }
  if (stack.length > 0)
    return { ok: false, reason: `閉じられてへんタグが残っとる: ${stack.join(",")}` };
  return { ok: true };
};
