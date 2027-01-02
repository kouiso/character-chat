// まだ使えない物は画面に出さない。出すと、押しても何も起きないか行き止まりになる。

// 画像の設定は保存できるが返事に使われていない。扱いは #535 で決める。
export const IMAGE_SETTINGS_READY: boolean = false;

// 画面ができたプロフィールの行き先だけをここに足す。
export const READY_LIFE_PATHS: ReadonlySet<string> = new Set();
