// 頭文字の札の色（4 色のどれか）。並び順や画面に寄らず、子の id だけで決める（KIT 6.12）。
export const initialTone = (id: string): number => {
  let hash = 0;
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return (hash % 4) + 1;
};
