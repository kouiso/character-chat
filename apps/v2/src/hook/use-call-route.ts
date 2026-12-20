// 通話の画面の開閉を URL の印（search の call）と合わせる（RIT-213 FR-1）。
// 押して開いた時だけ重ね、押さずに開いた URL（再読み込み・共有・進む操作）では重ねず印を消す。
// 押してから URL が変わるまでの間（router の読み込みの一拍）に押した記録を消さんよう、
// 「開いている途中」を別に持つ。
import { useEffect, useState } from "react";

type CallRouteState = "idle" | "opening" | "open";

export const useCallRoute = ({
  call,
  push,
  strip,
  back,
}: {
  // URL の印。
  call: boolean;
  // 印を積む（履歴に 1 つ足す）。
  push: () => void;
  // 押さずに付いていた印を、履歴を足さずに消す。
  strip: () => void;
  // 開いた時に積んだ履歴を戻す。
  back: () => void;
}) => {
  const [state, setState] = useState<CallRouteState>("idle");
  // 描画中に揃える: 押した後に印が付いたら開いた、開いた後に印が外れたら（戻る操作）閉じた。
  if (call && state === "opening") setState("open");
  if (!call && state === "open") setState("idle");

  useEffect(() => {
    if (call && state === "idle") strip();
  }, [call, state, strip]);

  return {
    open: call && state !== "idle",
    openCall: () => {
      setState("opening");
      push();
    },
    // 積んだ履歴を戻して閉じる。開く前の画面へ戻るので、戻る操作と同じ結果になる。
    closeCall: back,
  };
};
