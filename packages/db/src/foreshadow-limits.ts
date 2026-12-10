// 画面とサーバーで同じ上限を使う。片方だけ変わると案内と検査がずれるため。
export const FORESHADOW_HINT_MAX = 100;
export const FORESHADOW_CONDITION_MAX = 200;
export const FORESHADOW_REVEAL_MAX = 500;
// 1ストーリーの伏線の上限。未解放の分を毎ターン指示文へ渡すので、青天井にはせん。
export const FORESHADOW_LIMIT = 20;
// 1ターンの指示文へ入れる未解放・解放済みそれぞれの件数。DB の取り出しと
// 指示文の組み立てで同じ数へ揃え、渡した候補と有効な印がずれんようにする。
export const FORESHADOW_PROMPT_LIMIT = 5;
