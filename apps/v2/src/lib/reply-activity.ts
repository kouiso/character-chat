// 返事を受け取っている最中かどうか。更新の帯が、受信中の読み直しで返事の表示を
// 切らないようにするために見る。
let inFlight = 0;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((listener) => listener());

export const beginReply = (): (() => void) => {
  inFlight += 1;
  emit();
  let ended = false;
  return () => {
    if (ended) return;
    ended = true;
    inFlight -= 1;
    emit();
  };
};

export const replyInFlight = (): boolean => inFlight > 0;

export const subscribeReplyActivity = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
