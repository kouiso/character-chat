// 下に出る知らせ（KIT 6.30）の置き場。画面を移っても残るように React の外で 1 件だけ持つ。
export type ToastInput = {
  text: string;
  action?: { label: string; run: () => void };
};

export type Toast = ToastInput & { key: number };

export const TOAST_MS = 4000;

const RELOAD_KEY = "v2-toast-after-reload";

let current: Toast | null = null;
let nextKey = 0;
let timer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();

const set = (toast: Toast | null) => {
  current = toast;
  for (const listener of listeners) listener();
};

export const dismissToast = () => {
  if (timer !== null) clearTimeout(timer);
  timer = null;
  set(null);
};

export const showToast = (input: ToastInput) => {
  dismissToast();
  nextKey += 1;
  set({ ...input, key: nextKey });
  timer = setTimeout(dismissToast, TOAST_MS);
};

// 全読み直しで移る時はメモリが消えるので、次の画面へ 1 回だけ渡す。
export const showToastAfterReload = (text: string) => {
  try {
    sessionStorage.setItem(RELOAD_KEY, text);
  } catch {
    // 保存できない端末では知らせを諦める。削除そのものは済んでいる。
  }
};

export const flushReloadToast = () => {
  try {
    const text = sessionStorage.getItem(RELOAD_KEY);
    if (text === null) return;
    sessionStorage.removeItem(RELOAD_KEY);
    showToast({ text });
  } catch {
    // 読めない時は何も出さない。
  }
};

export const subscribeToast = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const currentToast = () => current;
