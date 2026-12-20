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
