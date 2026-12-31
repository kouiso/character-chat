// キャラの呼び名。板は呼びかけや短い札（通話・声の帯）で下の名前だけを使う。
// 決め方はアプリで 1 つにする（RIT-95・RIT-211 FR-13）。
// 空白が在れば最後の語（「霜月 鈴」→「鈴」）。無くて「・」が在れば最初の語
//（「クラウディア・フォン・ローゼンベルク」→「クラウディア」）。どちらも無ければそのまま。
export const shortCharacterName = (name: string): string => {
  const trimmed = name.trim();
  const words = trimmed.split(/[\s\u3000]+/);
  if (words.length > 1) return words.at(-1) ?? trimmed;
  const parts = trimmed.split("・").filter(Boolean);
  return parts.length > 1 ? parts[0] : trimmed;
};

// 絵が無い子の丸と札の頭文字。板は「氷室 玲」に「玲」を出すので呼び名の 1 文字目にする。
// 絵文字や異体字の前半だけが出ないように、コードポイントで切る。
export const characterInitial = (name: string): string =>
  Array.from(shortCharacterName(name))[0] ?? "";

// グループの題は人の名前ではないので、呼び名を取らずに先頭の字を出す。
export const titleInitial = (title: string): string => Array.from(title.trim())[0] ?? "";
