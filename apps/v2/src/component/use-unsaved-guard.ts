// 保存していない変更がある間だけ、移る前に確かめる。
import { useRef } from "react";

import { useBlocker } from "@tanstack/react-router";

export const useUnsavedGuard = (dirty: boolean) => {
  const skipped = useRef(false);
  const unsaved = () => dirty && !skipped.current;
  const blocker = useBlocker({
    shouldBlockFn: unsaved,
    enableBeforeUnload: unsaved,
    withResolver: true,
  });
  // 消したあとなど、聞かずに移る時
  const skip = () => {
    skipped.current = true;
  };
  return { blocker, skip };
};
