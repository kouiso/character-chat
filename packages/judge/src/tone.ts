// 台詞の声の調子（RIT-212）。返事の <tone> の札の中身はこの 6 語のどれか。一覧の正はここ 1 か所。
// 読み上げの入口（/api/tts）が先に受け口を持つ（RIT-210）。札の扱い・声色の差分は RIT-212 が足す。
export const TONES = ["normal", "joy", "anger", "sorrow", "fun", "whisper"] as const;
export type Tone = (typeof TONES)[number];
