// 始まり方の API と端末がやり取りする印。本文の形は変えず header で渡す。
export const OPENINGS_KEY_HEADER = "x-openings-key";
export const OPENINGS_KNOWN_HEADER = "x-openings-known";
// 前の結果が分からない時に送る。鍵だけ返し、model は呼ばない
export const OPENINGS_HOLD = "*";
