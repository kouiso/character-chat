// 下書きを少しずつ返す時の関所。画面は生の JSON を復号して出すので、復号した文を確かめてから送る。
import { assertAdultOnly, MinorContentError } from "./minor-guard";

// 語検査の判定は後ろの字で変わる（「小1」→「小1時間」、「どろり」→「どろり体型」）。
// 書きかけの文は、いちばん長い先読み（years old single malt など）より長く手元に残す。
const HOLD = 24;

const ESCAPED: Record<string, string> = { b: "\b", f: "\f", n: "\n", r: "\r", t: "\t" };

type Decoded = {
  text: string;
  // text の i 文字目までを出すのに必要な生の字数
  ends: number[];
  // ここより前は文字列が閉じていて、後ろの字で判定が変わらない
  settled: number;
};

// at から 1 字読む。書きかけのエスケープは、何の字になるか分かるまで読まない（null）
const readChar = (raw: string, at: number): { char: string; next: number } | null => {
  const head = raw.charAt(at);
  if (head !== "\\") return { char: head, next: at + 1 };
  if (at + 1 >= raw.length || /^u[0-9a-fA-F]{0,3}$/.test(raw.slice(at + 1))) return null;
  const hex = /^u([0-9a-fA-F]{4})/.exec(raw.slice(at + 1, at + 6))?.[1];
  if (hex) return { char: String.fromCharCode(Number.parseInt(hex, 16)), next: at + 6 };
  const mark = raw.charAt(at + 1);
  return { char: ESCAPED[mark] ?? mark, next: at + 2 };
};

const decode = (raw: string): Decoded => {
  const chars: string[] = [];
  const ends: number[] = [];
  let settled = 0;
  let started = false;
  let inString = false;
  // 画面に出る字を 1 つ足し、そこで判定が固まるかを見る
  const take = (char: string, escaped: boolean) => {
    // 最初の { より前は前置きで、引用符の対を数えない
    started ||= char === "{";
    const bare = started && !escaped;
    const quote = bare && char === '"';
    // 欄の区切りの引用符は画面に出ない。返った下書きの確認（欄を改行でつなぐ）と同じに見る
    chars.push(quote ? "\n" : char);
    if (quote) inString = !inString;
    if (quote || (bare && !inString && "{}[],:".includes(char))) settled = chars.length;
  };
  for (let at = 0; at < raw.length;) {
    const read = readChar(raw, at);
    if (!read) break;
    take(read.char, raw.charAt(at) === "\\");
    ends.push(read.next);
    at = read.next;
  }
  return { text: chars.join(""), ends, settled };
};

const violationOf = (text: string): MinorContentError | null => {
  try {
    assertAdultOnly([text]);
    return null;
  } catch (error) {
    if (error instanceof MinorContentError) return error;
    throw error;
  }
};

// 後ろに字が届いても判定が変わらんか。閉じた文の中か、後ろに十分な字がある時だけ。
const isFinal = ({ text, settled }: Decoded, matched: string): boolean => {
  if (settled === text.length) return true;
  const whole = text.normalize("NFKC").toLowerCase();
  const at = whole.lastIndexOf(matched.toLowerCase());
  if (at < 0) return false;
  const end = at + matched.length;
  return end <= text.slice(0, settled).normalize("NFKC").length || whole.length - end >= HOLD;
};

export const createDraftGate = () => {
  let raw = "";
  let released = 0;
  return {
    // 届いた分を足し、画面へ出してよい続きを返す。18 歳未満と決まったら投げる。
    push(part: string): string {
      raw += part;
      const decoded = decode(raw);
      const violation = violationOf(decoded.text);
      if (violation) {
        if (isFinal(decoded, violation.matched)) throw violation;
        return "";
      }
      const count = Math.max(decoded.settled, decoded.text.length - HOLD);
      const until = count > 0 ? (decoded.ends[count - 1] ?? 0) : 0;
      if (until <= released) return "";
      const out = raw.slice(released, until);
      released = until;
      return out;
    },
    // 流れが終わった所で、残りを含めた全部を確かめる。手元の残りは出さない
    // （完了の印が下書きの全部を持つ。途中で切れた文の尻は出さん）。
    finish(): string {
      const violation = violationOf(decode(raw).text);
      if (violation) throw violation;
      return raw;
    },
  };
};
