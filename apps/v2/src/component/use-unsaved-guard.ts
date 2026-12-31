// 保存していない変更がある間だけ、移る前に確かめる。
import { useEffect, useRef } from "react";

import { useBlocker } from "@tanstack/react-router";

// saving を渡さない画面は、保存の間も今までどおりその場で確かめる
export const useUnsavedGuard = (dirty: boolean, saving = false) => {
  const skipped = useRef(false);
  const latestDirty = useRef(dirty);
  const release = useRef<(() => void) | null>(null);

  // 保存の結果が画面に入ってから、待たせていた移動を決める
  useEffect(() => {
    latestDirty.current = dirty;
    if (saving) return;
    release.current?.();
    release.current = null;
  }, [dirty, saving]);

  const blocker = useBlocker({
    shouldBlockFn: async () => {
      if (skipped.current) return false;
      // 送っている内容はまだ消えると決まっていない。続けて押された時は最後の移動だけを残す
      if (saving) {
        await new Promise<void>((resolve) => {
          release.current = resolve;
        });
      }
      return latestDirty.current;
    },
    enableBeforeUnload: () => dirty && !skipped.current,
    withResolver: true,
  });
  // 消したあとなど、聞かずに移る時
  const skip = () => {
    skipped.current = true;
  };
  return { blocker, skip };
};
