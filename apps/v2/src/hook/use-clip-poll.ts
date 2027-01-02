// つくっている最中のクリップを問い合わせ続ける。生成を進めるのはこの問い合わせなので、
// 作成画面を閉じた後は一覧が引き継ぐ。
import { useEffect, useRef } from "react";

import { pollClip } from "../lib/clip-request";

export const CLIP_POLL_INTERVAL_MS = 5000;

export const useClipPoll = (
  ids: string[],
  onSettled: (clipId: string, result: { status?: string; videoUrl?: string }) => void,
) => {
  const handler = useRef(onSettled);
  handler.current = onSettled;
  const key = ids.join(",");
  useEffect(() => {
    if (!key) return;
    let alive = true;
    const running = new Set<string>();
    const timer = window.setInterval(() => {
      for (const id of key.split(",")) {
        if (running.has(id)) continue;
        running.add(id);
        void pollClip(id)
          .then((result) => {
            if (alive && result.status !== "processing" && result.status !== "queued") {
              handler.current(id, result);
            }
          })
          // つながらない間は、次の回でもう一度尋ねる
          .catch(() => {})
          .finally(() => running.delete(id));
      }
    }, CLIP_POLL_INTERVAL_MS);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [key]);
};
