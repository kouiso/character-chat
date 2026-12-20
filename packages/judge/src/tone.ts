// 台詞の声の調子（RIT-212）。返事の <tone> の札の中身はこの 6 語のどれか。一覧の正はここ 1 か所。
// 読み上げの入口（/api/tts）が先に受け口を持つ（RIT-210）。札の扱い・声色の差分は RIT-212 が足す。
export const TONES = ["normal", "joy", "anger", "sorrow", "fun", "whisper"] as const;
export type Tone = (typeof TONES)[number];

// 中身は 6 語に限らず札の中の文を全部拾う。6 語に無いしるし（「甘え」等）も札ごと剥がさんと、
// コピーや要約へ日本語のしるしが漏れるため。どの調子に当たるかは toTone が決める。
export const TONE_BLOCK = /<tone>([^<]*)<\/tone>/g;

// 札は声の調子のしるしで本文やない。コピー・要約・画像の指示など文を外へ出す所で剥がす。
// 閉じていない札（途中で切れた返事）も、中身ごと次の札か文末まで剥がす。
const UNCLOSED_TONE = /<tone>[^<]*(?=<|$)|<\/tone>/g;
// 生成が札の名前の途中で切れた時（「…<ton」）の書きかけの札も、文末だけ剥がす。
const TRUNCATED_TONE_TAG = /<\/?t(?:o(?:n(?:e)?)?)?$/;
export const stripToneTags = (text: string): string =>
  text.replace(TONE_BLOCK, "").replace(UNCLOSED_TONE, "").replace(TRUNCATED_TONE_TAG, "");

const isTone = (value: string): value is Tone => TONES.some((tone) => tone === value);

// 6 語に無いしるしは声を決められんので、キャラのふだんの声（normal）で読む（RIT-212 UR-2）。
export const toTone = (raw: string): Tone => {
  const word = raw.trim().toLowerCase();
  return isTone(word) ? word : "normal";
};
