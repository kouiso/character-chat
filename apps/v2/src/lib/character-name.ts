// キャラの呼び名。「霜月 鈴」なら「鈴」。板は呼びかけや短い札で下の名前だけを使う。
export const shortName = (name: string): string => name.trim().split(/\s+/).at(-1) ?? name;
