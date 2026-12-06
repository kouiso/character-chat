// 公開カタログの上限と比較を画面とAPIで共有し、入力だけ判定が変わらないようにする。
export const CATALOG_TEXT_MAX = 100;

const segmenter = new Intl.Segmenter("und", { granularity: "grapheme" });

// 利用者が見る1文字を1と数える（絵文字やサロゲートペアを2字に数えて422にしない）。
export const visibleLength = (value: string): number => [...segmenter.segment(value)].length;

// ギリシャ語の語末シグマ（ς）は大文字 Σ から小文字化すると語中の σ と別になるため、σ へ揃える。
export const foldCatalogText = (value: string): string => value.toLowerCase().replaceAll("ς", "σ");
